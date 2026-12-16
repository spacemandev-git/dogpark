/**
 * What a write to the social tables tells the realtime hub, so the hub can re-run only the live
 * views a write might have changed.
 *
 * A writer collects a `Change` for every row it inserts, updates or deletes while its transaction
 * runs (`ChangeCollector.touch`), and the changes are handed to a `ChangeSink` once, after the
 * transaction commits, never from inside it: a subscriber re-reading on a change must see the
 * change. `withChanges` is the one way to do that, so a writer cannot publish too early or publish
 * a write that rolled back.
 *
 * A `Change` names the table (its rows.ts name) and the keys people watch that table by. A key
 * that is present is the exact value of the row that changed; a key that is absent means "any":
 * a writer that removed many rows at once (a whole group, a chat) may leave out what it does not
 * know rather than read every row first. `VIEW_DEPENDENCIES` and `mightAffect` say which changes
 * can affect which view, from the change alone; the hub may narrow that further with what it knows
 * about the subscriber (their groups and chats).
 */

import type postgres from 'postgres';
import type { ViewArgs, ViewName } from '@dogpark/index';

/**
 * One changed row, or a set of rows when a key is left out. `did` is always the one person whose
 * "my …" views the row belongs to: the user, the member, the invitee or requester, the voter, the
 * reader, the attendee, the recipient, the setting's owner, the chat member, the key's recipient.
 */
export type Change =
	| { table: 'user'; did: string }
	| { table: 'user_private'; did: string }
	| { table: 'group'; groupDid: string }
	| { table: 'role'; groupDid: string }
	| { table: 'membership'; groupDid: string; did?: string }
	| { table: 'group_invite'; groupDid: string; did?: string }
	| { table: 'join_request'; groupDid: string; did?: string }
	| { table: 'post'; groupDid: string; postUri?: string }
	| { table: 'comment'; groupDid: string; postUri?: string }
	| { table: 'poll_vote'; groupDid: string; postUri?: string; did?: string }
	| { table: 'channel'; groupDid: string; channelId?: string }
	| { table: 'channel_message'; groupDid: string; channelId?: string }
	| { table: 'channel_read'; channelId?: string; did?: string }
	| { table: 'event'; groupDid: string; eventUri?: string }
	| { table: 'rsvp'; eventUri?: string; did?: string }
	| { table: 'ticket'; eventUri?: string; did?: string }
	| { table: 'notification'; did: string }
	| { table: 'notify_setting'; did: string }
	| { table: 'chat'; chatId: string }
	| { table: 'chat_member'; chatId: string; did?: string }
	| { table: 'chat_key'; chatId: string; did?: string }
	| { table: 'chat_message'; chatId: string }
	/**
	 * Not a row: which groups a community's app lists changed (a group joined or left it, or `did`
	 * added or removed an outside group there). Published by the runtime, never by a write.
	 */
	| { table: 'community'; communityId: string; did?: string };

export type ChangeTable = Change['table'];

/** Every key a change can carry. */
export type ChangeKey = 'did' | 'groupDid' | 'postUri' | 'channelId' | 'eventUri' | 'chatId';

/** Where changes go after commit. The hub's implementation re-runs the affected subscriptions. */
export interface ChangeSink {
	publish(changes: readonly Change[]): void;
}

// ---- Collecting inside a transaction --------------------------------------------------------------

function changeKey(c: Change): string {
	// Fixed key order, so the same change touched twice is kept once.
	const r = c as Partial<Record<ChangeKey, string>> & { table: string };
	return [r.table, r.did, r.groupDid, r.postUri, r.channelId, r.eventUri, r.chatId, (c as { communityId?: string }).communityId].map((v) => v ?? '').join('\u0000');
}

/**
 * The changes one transaction makes, and what to do once it has committed. Writers get one from
 * `withChanges` and call `touch` for every row they write; the helpers in this directory touch the
 * rows they write themselves.
 */
export class ChangeCollector {
	readonly #changes = new Map<string, Change>();
	readonly #after: (() => void)[] = [];
	#closed = false;

	/** Records changed rows. Repeats are kept once. */
	touch(...changes: Change[]): void {
		if (this.#closed) throw new Error('This transaction has finished; its changes were already published.');
		for (const c of changes) this.#changes.set(changeKey(c), c);
	}

	/**
	 * Runs `fn` after the transaction commits and its changes are published, and not at all if it
	 * rolls back. For handing a stored notification or chat message to the push feed.
	 */
	afterCommit(fn: () => void): void {
		if (this.#closed) throw new Error('This transaction has finished.');
		this.#after.push(fn);
	}

	/** The changes so far, in the order first touched. */
	list(): readonly Change[] {
		return [...this.#changes.values()];
	}

	/** @internal Called by `withChanges` once the transaction is over, committed or not. */
	close(): { changes: readonly Change[]; after: readonly (() => void)[] } {
		this.#closed = true;
		return { changes: this.list(), after: [...this.#after] };
	}
}

/**
 * Thrown by `withChanges` when the transaction's work was done and the COMMIT was sent, but the
 * connection failed before the server answered: the write may or may not have been saved, and
 * nobody can tell without reading. Nothing was published and no hook ran. It carries what would
 * have been published (and what `fn` returned), so the caller can read those rows back and
 * announce them anyway: announcing a write that did not happen only costs a re-read, while staying
 * silent about one that did leaves every copy and live view wrong.
 */
export class CommitUncertain extends Error {
	override name = 'CommitUncertain';
	constructor(
		readonly changes: readonly Change[],
		readonly result: unknown,
		cause: unknown
	) {
		super('The database stopped answering while the change was being saved, so it may or may not have been saved.', { cause });
	}
}

/** Whether Postgres itself answered with this error, so the transaction is known to have rolled back. */
function answeredByServer(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'PostgresError';
}

/**
 * Whether Postgres rolled the transaction back to break a deadlock (40P01) or a serialization
 * conflict (40001). Nothing of it was saved, so the whole transaction can simply run again.
 */
export function isConflict(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return answeredByServer(error) && (code === '40P01' || code === '40001');
}

/** A short pause before running a conflicted transaction again, so the two do not meet the same way. */
export function conflictPause(attempt: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20 * (attempt + 1)));
}

/**
 * Runs `fn` in a new transaction with a fresh collector. When the transaction commits, publishes
 * everything touched to `sink` in one call, then runs the `afterCommit` hooks, and resolves with
 * what `fn` returned. When `fn` throws or the commit fails, nothing is published, no hook runs, and
 * the error propagates; when the commit's outcome is unknown, that error is a `CommitUncertain`.
 *
 * Takes the root client, never a transaction: a transaction cannot know when an outer one commits.
 * Code that already runs inside one takes the collector it was given instead.
 *
 * If publishing or a hook throws, the write has still committed; every hook still runs, and the
 * first error is thrown afterwards with that said.
 */
export async function withChanges<T>(
	db: postgres.Sql,
	sink: ChangeSink,
	fn: (tx: postgres.TransactionSql, changes: ChangeCollector) => Promise<T>
): Promise<T> {
	// A transaction has `begin` too (it opens a savepoint, which commits nothing); it alone has `savepoint`.
	if (typeof (db as Partial<postgres.Sql>).begin !== 'function' || 'savepoint' in db) {
		throw new Error('withChanges needs the root client, not a transaction: pass the collector you were given instead.');
	}
	const collector = new ChangeCollector();
	let result: T;
	// Set once `fn` has finished: an error after that came from the COMMIT.
	let finished = false;
	let returned: T | undefined;
	try {
		result = (await db.begin(async (tx) => {
			const out = await fn(tx, collector);
			finished = true;
			returned = out;
			return out;
		})) as T;
	} catch (error) {
		const { changes } = collector.close();
		// Postgres refusing the COMMIT (a deferred constraint) is an answer: it rolled back.
		if (finished && !answeredByServer(error)) throw new CommitUncertain(changes, returned, error);
		throw error;
	}
	const { changes, after } = collector.close();
	let failure: unknown;
	try {
		if (changes.length > 0) sink.publish(changes);
	} catch (error) {
		failure ??= error;
	}
	for (const hook of after) {
		try {
			hook();
		} catch (error) {
			failure ??= error;
		}
	}
	if (failure !== undefined) throw new Error('The write was saved, but announcing it failed.', { cause: failure });
	return result;
}

// ---- Sinks for tests and for code that has no hub ------------------------------------------------

/** Drops every change. For scripts and for tests that do not look at changes. */
export const noopSink: ChangeSink = { publish() {} };

export interface RecordingSink extends ChangeSink {
	/** Each `publish` call's changes, in order. */
	readonly published: (readonly Change[])[];
	/** Every change published, flattened. */
	all(): Change[];
	clear(): void;
}

/** A sink that remembers what it was given, for tests. */
export function recordingSink(): RecordingSink {
	const published: (readonly Change[])[] = [];
	return {
		published,
		publish(changes) {
			published.push([...changes]);
		},
		all: () => published.flat(),
		clear() {
			published.length = 0;
		}
	};
}

// ---- Which views a change can affect -------------------------------------------------------------

/** How a dependency compares one key of a change: with the subscriber (`me`) or with a view argument. */
type KeyRule = 'me' | 0;

/** For one table a view reads: the change keys that must match (absent on the change = any). */
type Dependency = Partial<Record<ChangeKey, KeyRule>>;

/**
 * For each view, the tables it reads and how a change to one of them is matched to a subscription.
 * `{}` means any change to that table might affect every subscription of the view (the view reads
 * rows across groups or chats the change alone does not tie to the subscriber, such as `group` in
 * `my_groups`); the hub can narrow those with the subscriber's own groups and chats.
 *
 * Read with the access rules of `@dogpark/index` contract.ts: membership and roles decide
 * readability and powers, so `membership` (for me) and `role` (of the group) appear wherever a view
 * checks them. `group_by_did` also lists the subscriber's invite and join request, which the earlier
 * implementation let see an unlisted private group; a superset only costs a re-read.
 */
export const VIEW_DEPENDENCIES: { readonly [V in ViewName]: { readonly [T in ChangeTable]?: Dependency } } = {
	my_profile: { user_private: { did: 'me' } },
	my_memberships: { membership: { did: 'me' } },
	my_groups: { group: {}, membership: { did: 'me' } },
	my_invites: { group_invite: { did: 'me' } },
	my_join_requests: { join_request: { did: 'me' } },
	group_by_did: {
		group: { groupDid: 0 },
		membership: { groupDid: 0, did: 'me' },
		group_invite: { groupDid: 0, did: 'me' },
		join_request: { groupDid: 0, did: 'me' }
	},
	group_roles: { role: { groupDid: 0 }, group: { groupDid: 0 }, membership: { groupDid: 0, did: 'me' } },
	group_members: { membership: { groupDid: 0 }, group: { groupDid: 0 }, role: { groupDid: 0 } },
	group_join_requests: { join_request: { groupDid: 0 }, membership: { groupDid: 0, did: 'me' }, role: { groupDid: 0 } },
	group_invites: { group_invite: { groupDid: 0 }, membership: { groupDid: 0, did: 'me' }, role: { groupDid: 0 } },
	home_posts: { post: {}, group: {}, membership: { did: 'me' }, role: {} },
	group_posts: { post: { groupDid: 0 }, group: { groupDid: 0 }, membership: { groupDid: 0, did: 'me' }, role: { groupDid: 0 } },
	post_by_uri: { post: { postUri: 0 }, group: {}, membership: { did: 'me' }, role: {} },
	post_comments: { comment: { postUri: 0 }, post: { postUri: 0 }, group: {}, membership: { did: 'me' }, role: {} },
	my_poll_votes: { poll_vote: { did: 'me' }, group: {}, membership: { did: 'me' } },
	my_channels: { channel: {}, membership: { did: 'me' } },
	channel_messages: { channel_message: { channelId: 0 }, channel: { channelId: 0 }, membership: { did: 'me' }, role: {} },
	my_channel_reads: { channel_read: { did: 'me' } },
	my_events: { event: {}, membership: { did: 'me' }, rsvp: { did: 'me' } },
	event_rsvps: { rsvp: { eventUri: 0 }, event: { eventUri: 0 }, membership: { did: 'me' }, role: {} },
	my_rsvps: { rsvp: { did: 'me' } },
	my_tickets: { ticket: { did: 'me' } },
	// Shown only while the person may read what each is about (`mayReceiveSql`).
	my_notifications: { notification: { did: 'me' }, membership: { did: 'me' }, rsvp: { did: 'me' }, group: {}, channel: {} },
	my_notify_settings: { notify_setting: { did: 'me' } },
	my_chats: { chat: {}, chat_member: { did: 'me' } },
	my_chat_members: { chat_member: {} },
	my_chat_keys: { chat_key: { did: 'me' } },
	chat_messages: { chat_message: { chatId: 0 }, chat: { chatId: 0 }, chat_member: { chatId: 0, did: 'me' } }
};

/**
 * Whether `change` might change what `view(args)` returns to `me`. False means it cannot; true
 * means re-run the view and compare. Conservative wherever the change alone cannot tell.
 */
export function mightAffect<V extends ViewName>(change: Change, view: V, args: ViewArgs<V>, me: string): boolean {
	const dep = VIEW_DEPENDENCIES[view][change.table];
	if (!dep) return false;
	const values = change as Partial<Record<ChangeKey, string>>;
	for (const [key, rule] of Object.entries(dep) as [ChangeKey, KeyRule][]) {
		const actual = values[key];
		if (actual === undefined) continue;
		const wanted = rule === 'me' ? me : (args as readonly unknown[])[rule];
		if (actual !== wanted) return false;
	}
	return true;
}

/** Whether `change` might change a `subscribeUsers(dids)` subscription. */
export function mightAffectUsers(change: Change, dids: readonly string[]): boolean {
	return change.table === 'user' && dids.includes(change.did);
}
