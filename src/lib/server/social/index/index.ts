/**
 * `PgServiceIndex`: the social API's `ServiceIndex` over the site's Postgres.
 *
 * Reads of the small tables are synchronous and answer from an in-memory copy (`copy.ts`), loaded
 * by `createPgServiceIndex` and brought in line after every write of this index commits, before
 * the write resolves: the rows the write touched are read back from the database (one snapshot,
 * one batch for every write that committed meanwhile, one batch at a time). Posts, comments and
 * channel messages are not held; they are queried.
 *
 * Every write is one transaction through `withChanges` (`writes.ts` holds the rules). What it
 * changed goes to the `changes` sink after the copy shows it, then the notifications it stored for
 * push go to the `onNotification` listeners. A write that rolls back publishes nothing, changes
 * nothing in the copy and tells no listener. When a write committed but its read-back failed, it is
 * still published (and its pushes told), the write rejects, and the read-back is tried again on a
 * short timer until it lands. When the connection failed while the COMMIT was on its way
 * (`CommitUncertain`), what it touched is read back and published all the same, and it rejects.
 * Deadlocks and serialization failures are run again.
 *
 * One process writes, so the copy cannot be changed under it except by the realtime hub's client
 * calls, which hand what they changed to `refresh`.
 */

import type postgres from 'postgres';
import { viewLimit, type ChatMessageRow, type MemberPage, type MembershipRow, type NotificationRow, type ServiceIndex, type SyncMarkRow } from '@dogpark/index';
import type { Logger } from '@dogpark/api';
import type { Db } from '../../db/client.ts';
import {
	CommitUncertain,
	SOCIAL_TABLES,
	conflictPause,
	isConflict,
	select,
	toMembershipRow,
	withChanges,
	type Change,
	type ChangeCollector,
	type ChangeSink,
	type SocialRows
} from '../db/index.ts';
import { applySlices, coalesce, emptyTables, readSlices, slicesOf, withHeldKeys, CACHED_TABLES, type CachedName, type Slice, type Table, type Tables } from './copy.ts';
import { createWrites, Raced, type Outcome, type WriteContext } from './writes.ts';

export interface PgServiceIndex extends ServiceIndex {
	/**
	 * Rows that another writer (the hub's client calls) changed in tables this index holds in
	 * memory, e.g. chat members. Resolves once the in-memory copy matches the database again.
	 */
	refresh(changes: readonly Change[]): Promise<void>;
	/** Hands a stored notification or a sent chat message to the `onNotification` / `onChatMessage` listeners (the push service). Call after commit. */
	feed: { notification(row: NotificationRow): void; chatMessage(row: ChatMessageRow): void };
}

export interface PgServiceIndexOptions {
	/** The root client (never a transaction): each write opens its own. */
	db: Db;
	/** Where committed changes go: the realtime hub. */
	changes: ChangeSink;
	now: () => number;
	log: Logger;
	/** How often the database is pinged when nothing else has reached it. Default 15 s. */
	pingMs?: number;
}

/** How many times a write is run again when another writer inserted the same new row first. */
const RACE_RETRIES = 3;
/**
 * How many times a write is run again when Postgres aborted it to break a deadlock (40P01) or a
 * serialization failure (40001). The writes take their locks parent first (`writes.ts`), so
 * neither should happen between two of this index's writes; this covers the orders no rule fixes
 * (another writer's, the reconciler's mix of keys). The transaction was rolled back, so running
 * it again is safe.
 */
const CONFLICT_RETRIES = 5;
/** A failed read-back is tried again this soon, then twice as long each time it fails, up to the cap. */
const RETRY_MIN_MS = 100;
const RETRY_MAX_MS = 10_000;
/** How long `close` waits for writes on their way. */
const CLOSE_WAIT_MS = 5_000;

/** `text` for a LIKE pattern that matches it literally. */
const likeLiteral = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

const copyOf = <T extends object>(row: T | undefined): T | undefined => (row ? { ...row } : undefined);
const copies = <T extends object>(rows: Iterable<T>): T[] => Array.from(rows, (r) => ({ ...r }));
const by =
	<T>(...keys: ((r: T) => string | number)[]) =>
	(a: T, b: T): number => {
		for (const key of keys) {
			const x = key(a);
			const y = key(b);
			if (x < y) return -1;
			if (x > y) return 1;
		}
		return 0;
	};

/** Whether an error came from Postgres itself (so the server answered), rather than from the connection. */
function answeredByServer(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'PostgresError';
}
/** The copy behind an index, for the tests that hold it to the database (`testing.ts`). */
const copies_ = new WeakMap<object, Tables>();
export function heldCopy(index: PgServiceIndex): Tables {
	const tables = copies_.get(index);
	if (!tables) throw new Error('Not a PgServiceIndex.');
	return tables;
}

export async function createPgServiceIndex(options: PgServiceIndexOptions): Promise<PgServiceIndex> {
	const { log, now } = options;
	const db = options.db as postgres.Sql;
	const tables = emptyTables();

	// ---- Reachability -----------------------------------------------------------------------------

	let connected = false;
	let lastReached = 0;
	/** Notes what a database call came to; returns the error to rethrow. */
	const reached = () => {
		connected = true;
		lastReached = Date.now();
	};
	const failed = (error: unknown): unknown => {
		if (answeredByServer(error)) reached();
		else connected = false;
		return error;
	};
	const query = async <T>(run: () => Promise<T>): Promise<T> => {
		try {
			const out = await run();
			reached();
			return out;
		} catch (error) {
			throw failed(error);
		}
	};

	// ---- Bringing the copy in line ----------------------------------------------------------------

	/** Slices whose read-back failed: read again with the next batch, or by the retry below. */
	let dirty: Slice[] = [];
	let queue: { slices: readonly Slice[]; done: (error?: unknown) => void }[] = [];
	let draining = false;
	let closed = false;

	// A failed read-back is tried again on its own, soon, rather than waiting for the next write or
	// the ping: until then the copy answers the API's synchronous reads (who is a member, who is in
	// a chat) from before a committed change.
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let retryMs = RETRY_MIN_MS;
	const scheduleRetry = () => {
		if (closed || retryTimer !== undefined) return;
		retryTimer = setTimeout(() => {
			retryTimer = undefined;
			if (!closed && dirty.length > 0) void resync([]).catch(() => undefined);
		}, retryMs);
		(retryTimer as { unref?: () => void }).unref?.();
		retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
	};

	const drain = async () => {
		draining = true;
		try {
			while (queue.length > 0) {
				const batch = queue;
				queue = [];
				const slices = withHeldKeys(tables, [...dirty, ...batch.flatMap((b) => b.slices)]);
				try {
					const read = await query(() => readSlices(db, coalesce(slices)));
					applySlices(tables, read);
					dirty = [];
					retryMs = RETRY_MIN_MS;
					for (const b of batch) b.done();
				} catch (error) {
					dirty = slices;
					scheduleRetry();
					const failure = new Error('The change was saved, but the index could not read it back.', { cause: error });
					for (const b of batch) b.done(failure);
				}
			}
		} finally {
			draining = false;
		}
	};

	/** Reads `slices` back into the copy, after every read-back asked for before. */
	const resync = (slices: readonly Slice[]): Promise<void> =>
		new Promise<void>((resolve, reject) => {
			queue.push({ slices, done: (error) => (error === undefined ? resolve() : reject(error)) });
			if (!draining) void drain();
		});

	// ---- Writes in flight, and whenSettled --------------------------------------------------------

	let inFlight = 0;
	const waiters: (() => void)[] = [];
	const begin = () => {
		inFlight++;
	};
	const end = () => {
		inFlight--;
		// Each waiter looks again for itself: the one before it may have sent a write.
		if (inFlight === 0) for (const waiter of waiters.splice(0)) waiter();
	};

	const whenSettled = <T>(step: () => T | Promise<T>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const attempt = () => {
				if (inFlight > 0) {
					waiters.push(attempt);
					return;
				}
				try {
					resolve(step());
				} catch (error) {
					reject(error);
				}
			};
			attempt();
		});

	// ---- Listeners ----------------------------------------------------------------------------------

	const notificationListeners = new Set<(row: NotificationRow) => void>();
	const chatListeners = new Set<(row: ChatMessageRow) => void>();
	const tell = <R>(listeners: Set<(row: R) => void>, row: R, what: string) => {
		for (const listener of [...listeners]) {
			try {
				listener({ ...row });
			} catch (error) {
				log.error(`social index: a ${what} listener failed`, { error });
			}
		}
	};

	const publish = (changes: readonly Change[]) => {
		if (changes.length === 0) return;
		try {
			options.changes.publish(changes);
		} catch (error) {
			// The write has committed and the copy shows it; only the live views missed it.
			log.error('social index: publishing changes failed', { error });
		}
	};

	// ---- One write ------------------------------------------------------------------------------------

	const ctx: WriteContext = { now };

	/**
	 * Brings the copy in line with what a write touched, then publishes. A failed read-back still
	 * publishes (the hub reads the database, not the copy, and must hear of every committed change)
	 * and leaves the slices dirty for the retry; its error is returned for the caller to throw.
	 */
	const settle = async (changes: readonly Change[], extra: readonly Slice[]): Promise<unknown> => {
		const slices = [...changes.flatMap(slicesOf), ...extra];
		let readBack: unknown;
		try {
			if (slices.length > 0) await resync(slices);
		} catch (error) {
			readBack = error;
		}
		publish(changes);
		return readBack;
	};

	/**
	 * Runs `fn` as one transaction, then brings the copy in line with what it touched, then
	 * publishes and tells the listeners. Counted as on its way from the moment it is called.
	 */
	const write = async (fn: (tx: postgres.TransactionSql, changes: ChangeCollector) => Promise<Outcome | void>): Promise<void> => {
		begin();
		try {
			if (closed) throw new Error('The index is closed.');
			let captured: readonly Change[] = [];
			// Held back until the copy shows the write, so nothing that hears of it reads an older copy.
			const sink: ChangeSink = { publish: (changes) => (captured = changes) };
			let outcome: Outcome | void;
			for (let attempt = 0, raced = 0, conflicts = 0; ; attempt++) {
				try {
					outcome = await withChanges(db, sink, fn);
					reached();
					break;
				} catch (error) {
					if (error instanceof Raced && raced++ < RACE_RETRIES) continue;
					if (isConflict(error) && conflicts++ < CONFLICT_RETRIES) {
						reached();
						log.warn('social index: a write was rolled back to break a lock conflict; running it again', { code: (error as { code?: string }).code });
						await conflictPause(attempt);
						continue;
					}
					if (error instanceof CommitUncertain) {
						// It may have been saved: read back what it touched (the database decides) and
						// announce it, then still fail, since the caller cannot know either.
						failed(error.cause);
						await settle(error.changes, (error.result as Outcome | void | undefined)?.slices ?? []);
						throw error;
					}
					throw failed(error instanceof Raced ? new Error('Another write to the same row kept getting there first. Try again.') : error);
				}
			}
			const readBack = await settle(captured, outcome?.slices ?? []);
			// Stored and committed: its pushes go out whether or not the copy has caught up.
			for (const row of outcome?.pushes ?? []) tell(notificationListeners, row, 'notification');
			if (readBack !== undefined) throw readBack;
		} finally {
			end();
		}
	};

	const writes = createWrites(ctx);

	// ---- Loading ------------------------------------------------------------------------------------

	await resync(CACHED_TABLES.map((table) => ({ table, where: {} })));

	// ---- Keeping an eye on the database ------------------------------------------------------------

	const pingMs = options.pingMs ?? 15_000;
	const ping = setInterval(() => {
		if (closed) return;
		if (dirty.length > 0) {
			void resync([]).catch(() => undefined);
			return;
		}
		if (connected && Date.now() - lastReached < pingMs) return;
		void query(() => db`SELECT 1`).catch(() => undefined);
	}, pingMs);
	ping.unref?.();

	// ---- Reads ----------------------------------------------------------------------------------------

	const t = tables as { [K in CachedName]: Table<SocialRows[K]> };
	const one = async <K extends 'post' | 'comment' | 'channel_message'>(name: K, uri: string): Promise<SocialRows[K] | undefined> => {
		const [row] = await query(() => db`SELECT ${select(db, name)} FROM ${db(SOCIAL_TABLES[name].table)} WHERE uri = ${uri}`);
		return row ? (SOCIAL_TABLES[name].toRow(row) as SocialRows[K]) : undefined;
	};
	const many = async <K extends 'post' | 'comment' | 'channel_message'>(name: K, where: postgres.Fragment, order: postgres.Fragment): Promise<SocialRows[K][]> => {
		const rows = await query(() => db`SELECT ${select(db, name)} FROM ${db(SOCIAL_TABLES[name].table)} WHERE ${where} ORDER BY ${order}`);
		return rows.map((r) => SOCIAL_TABLES[name].toRow(r) as SocialRows[K]);
	};

	const index: PgServiceIndex = {
		ready: async () => undefined,
		isConnected: () => connected && !closed,
		whenSettled,
		async close() {
			if (closed) return;
			closed = true;
			clearInterval(ping);
			clearTimeout(retryTimer);
			// Let the writes already on their way finish, so a shutdown does not cut one off halfway.
			await Promise.race([whenSettled(() => undefined), new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref?.())]);
		},

		getUser: (did) => copyOf(t.user.get(did)),
		getUserByHandle: (handle) => {
			// A handle is only ever stored once it resolves both ways, so two rows share one only after
			// it moved from one DID to another: the newer holds it. The older may never come back.
			let found: SocialRows['user'] | undefined;
			for (const user of t.user.find(['handle'], handle)) if (!found || user.updatedAt > found.updatedAt) found = user;
			return copyOf(found);
		},
		getUserPrivate: (did) => copyOf(t.user_private.get(did)),
		allUsers: () => copies(t.user.values()),
		listPushDevices: (did) => copies(t.push_device.find(['did'], did)).sort(by((d) => d.createdAt, (d) => d.id)),

		getGroup: (did) => copyOf(t.group.get(did)),
		allGroups: () => copies(t.group.values()),
		getRole: (groupDid, roleId) => copyOf(t.role.get(groupDid, roleId)),
		listRoles: (groupDid) => copies(t.role.find(['groupDid'], groupDid)).sort(by((r) => r.position, (r) => r.roleId)),
		getMembership: (groupDid, memberDid) => copyOf(t.membership.get(groupDid, memberDid)),
		listMembers: (groupDid) => copies(t.membership.find(['groupDid'], groupDid)).sort(by((m) => m.joinedAt, (m) => m.memberDid)),
		listMembershipsOf: (memberDid) => copies(t.membership.find(['memberDid'], memberDid)).sort(by((m) => m.joinedAt, (m) => m.groupDid)),
		getInvite: (groupDid, memberDid) => copyOf(t.group_invite.get(groupDid, memberDid)),
		getJoinRequest: (groupDid, memberDid) => copyOf(t.join_request.get(groupDid, memberDid)),
		listJoinRequests: (groupDid) => copies(t.join_request.find(['groupDid'], groupDid)).sort(by((r) => r.createdAt, (r) => r.memberDid)),

		getChannel: (id) => copyOf(t.channel.get(id)),
		listChannels: (groupDid) => copies(t.channel.find(['groupDid'], groupDid)).sort(by((c) => c.createdAt, (c) => c.id)),

		getEvent: (uri) => copyOf(t.event.get(uri)),
		getEventByShareToken: (token) => {
			if (!token) return undefined;
			for (const event of t.event.find(['shareToken'], token)) return { ...event };
			return undefined;
		},
		listEvents: (groupDid) => copies(t.event.find(['groupDid'], groupDid)).sort(by((e) => e.createdAt, (e) => e.uri)),
		getRsvp: (eventUri, did) => copyOf(t.rsvp.get(eventUri, did)),
		listRsvps: (eventUri) => copies(t.rsvp.find(['eventUri'], eventUri)).sort(by((r) => r.updatedAt, (r) => r.attendeeDid)),
		getTicket: (eventUri, did) => copyOf(t.ticket.get(eventUri, did)),

		getMedia: (id) => copyOf(t.media.get(id)),
		listMediaIn: (scopeKind, scopeId) => copies(t.media.find(['scopeKind', 'scopeId'], scopeKind, scopeId)).sort(by((m) => m.createdAt, (m) => m.id)),
		listMediaOf: (ownerDid) => copies(t.media.find(['ownerDid'], ownerDid)).sort(by((m) => m.createdAt, (m) => m.id)),

		getChatMember: (chatId, did) => copyOf(t.chat_member.get(chatId, did)),
		listChatMembers: (chatId) => copies(t.chat_member.find(['chatId'], chatId)).sort(by((m) => m.joinedAt, (m) => m.memberDid)),
		getNotifySetting: (did, scope, target) => copyOf(t.notify_setting.get(did, scope, target)),
		listNotifySettingsOn: (scope, target) => copies(t.notify_setting.find(['scope', 'target'], scope, target)).sort(by((s) => s.did)),

		// ---- Member lists: queried, in the order and with the names `0180_social_member_lists.sql` keeps.
		async pageMembers(groupDid, { query: text, after, limit }): Promise<MemberPage | null> {
			const n = Math.max(1, viewLimit(limit));
			let anchor: { rank: number; sortName: string } | undefined;
			if (after) {
				[anchor] = await query(
					() => db<{ rank: number; sortName: string }[]>`
						SELECT rank, sort_name FROM social_memberships WHERE group_did = ${groupDid} AND member_did = ${after} AND rank < 9`
				);
				if (!anchor) return null;
			}
			const q = (text ?? '').trim().toLowerCase();
			const rows = await query(
				() => db`
					SELECT ${select(db, 'membership')} FROM social_memberships
					 WHERE group_did = ${groupDid} AND rank < 9
					   ${q ? db`AND search_text LIKE ${`%${likeLiteral(q)}%`}` : db``}
					   ${anchor ? db`AND (rank, sort_name, member_did COLLATE "C") > (${anchor.rank}, ${anchor.sortName}, ${after!} COLLATE "C")` : db``}
					 ORDER BY rank, sort_name, member_did COLLATE "C" LIMIT ${n + 1}`
			);
			const members = rows.slice(0, n).map(toMembershipRow);
			return { members, next: rows.length > n ? members[members.length - 1]!.memberDid : null };
		},
		async listRoleHolders(groupDid, roleIds, limit): Promise<MembershipRow[]> {
			if (roleIds.length === 0 || limit <= 0) return [];
			const rows = await query(
				() => db`
					SELECT ${select(db, 'membership')} FROM social_memberships
					 WHERE group_did = ${groupDid} AND role_ids && ${roleIds as string[]}::text[]
					 ORDER BY rank, sort_name, member_did COLLATE "C" LIMIT ${Math.floor(limit)}`
			);
			return rows.map(toMembershipRow);
		},
		async searchPeople(groupDids, { query: text, limit, offset = 0, notMemberOf }): Promise<string[]> {
			const q = text.trim().toLowerCase();
			if (!q || groupDids?.length === 0 || limit <= 0) return [];
			const contains = `%${likeLiteral(q)}%`;
			const rows = await query(
				() => db<{ did: string }[]>`
					SELECT u.did,
					       CASE WHEN lower(u.handle) = ${q} THEN 100
					            WHEN lower(u.handle) LIKE ${`${likeLiteral(q)}%`} THEN 60
					            WHEN lower(u.display_name) LIKE ${`${likeLiteral(q)}%`} THEN 50
					            WHEN ' ' || lower(u.display_name) LIKE ${`% ${likeLiteral(q)}%`} THEN 40
					            ELSE 20 END AS score
					  FROM (${
							groupDids
								? db`SELECT DISTINCT member_did FROM social_memberships
								      WHERE group_did = ANY (${groupDids as string[]}::text[]) AND rank < 9 AND search_text LIKE ${contains}`
								: db`SELECT did AS member_did FROM social_users WHERE social_search_text(display_name, handle) LIKE ${contains}`
						}) m
					  JOIN social_users u ON u.did = m.member_did
					 WHERE ${notMemberOf ? db`NOT EXISTS (SELECT 1 FROM social_memberships x WHERE x.group_did = ${notMemberOf} AND x.member_did = u.did)` : db`TRUE`}
					 ORDER BY score DESC, u.did COLLATE "C" LIMIT ${Math.floor(limit)} OFFSET ${Math.max(0, Math.floor(offset))}`
			);
			return rows.map((r) => r.did);
		},

		listSyncMarks: async () =>
			(await query(() => db<SyncMarkRow[]>`SELECT key, group_did, rev, at FROM social_sync_marks ORDER BY key`)).map((r) => ({ ...r })),

		getPost: (uri) => one('post', uri),
		getComment: (uri) => one('comment', uri),
		getChannelMessage: (uri) => one('channel_message', uri),
		findMediaCarrier: async (groupDid, authorDid, mediaId) => {
			const needle = `"id":"${mediaId}"`;
			const [row] = await query(
				() => db<{ kind: 'post' | 'comment' | 'channel_message'; uri: string }[]>`
					SELECT kind, uri FROM (
						(SELECT 1 AS n, 'post' AS kind, uri FROM social_posts WHERE author_did = ${authorDid} AND group_did = ${groupDid} AND strpos(media, ${needle}) > 0 ORDER BY uri LIMIT 1)
						UNION ALL
						(SELECT 2, 'comment', uri FROM social_comments WHERE group_did = ${groupDid} AND author_did = ${authorDid} AND strpos(media, ${needle}) > 0 ORDER BY uri LIMIT 1)
						UNION ALL
						(SELECT 3, 'channel_message', uri FROM social_channel_messages WHERE group_did = ${groupDid} AND author_did = ${authorDid} AND strpos(media, ${needle}) > 0 ORDER BY uri LIMIT 1)
					) found ORDER BY n LIMIT 1`
			);
			return row ? { kind: row.kind, uri: row.uri } : undefined;
		},
		listPosts: (groupDid) => many('post', db`group_did = ${groupDid}`, db`seq`),
		listComments: (groupDid) => many('comment', db`group_did = ${groupDid}`, db`created_at, uri`),
		listChannelMessages: (channelId) => many('channel_message', db`channel_id = ${channelId}`, db`seq`),
		listPostsBy: (authorDid) => many('post', db`author_did = ${authorDid}`, db`created_at, uri`),
		listGroupDeletions: async (communityId, limit) => {
			const rows = await query(
				() => db<{ groupDid: string; name: string; communityId: string; deletedBy: string; deletedAs: string; reason: string; deletedAt: number }[]>`
					SELECT group_did, name, community_id, deleted_by, deleted_as, reason, deleted_at FROM social_group_deletions
					 WHERE community_id = ${communityId} ORDER BY deleted_at DESC, id DESC LIMIT ${limit}`
			);
			return rows.map((r) => ({ groupDid: r.groupDid, name: r.name, communityId: r.communityId, deletedBy: r.deletedBy, right: r.deletedAs, reason: r.reason, deletedAt: r.deletedAt }));
		},

		// ---- Writes -------------------------------------------------------------------------------------
		putUser: (row) => write((tx, c) => writes.putUser(tx, c, row)),
		putUserPrivate: (row) => write((tx, c) => writes.putUserPrivate(tx, c, row)),
		deleteUser: (did) => write((tx, c) => writes.deleteUser(tx, c, did)),
		putPushDevice: (row) => write((tx, c) => writes.putPushDevice(tx, c, row)),
		deletePushDevice: (id) => write((tx, c) => writes.deletePushDevice(tx, c, id)),
		putGroup: (row) => write((tx, c) => writes.putGroup(tx, c, row)),
		updateGroup: (did, changes) => write((tx, c) => writes.updateGroup(tx, c, did, changes)),
		deleteGroup: (did) => write((tx, c) => writes.deleteGroup(tx, c, did)),
		putRole: (row) => write((tx, c) => writes.putRole(tx, c, row)),
		deleteRole: (groupDid, roleId) => write((tx, c) => writes.deleteRole(tx, c, groupDid, roleId)),
		putMembership: (row) => write((tx, c) => writes.putMembership(tx, c, row)),
		updateMembership: (groupDid, memberDid, changes) => write((tx, c) => writes.updateMembership(tx, c, groupDid, memberDid, changes)),
		deleteMembership: (groupDid, memberDid) => write((tx, c) => writes.deleteMembership(tx, c, groupDid, memberDid)),
		putInvite: (row) => write((tx, c) => writes.putInvite(tx, c, row)),
		deleteInvite: (groupDid, memberDid) => write((tx, c) => writes.deleteInvite(tx, c, groupDid, memberDid)),
		putJoinRequest: (row) => write((tx, c) => writes.putJoinRequest(tx, c, row)),
		deleteJoinRequest: (groupDid, memberDid) => write((tx, c) => writes.deleteJoinRequest(tx, c, groupDid, memberDid)),
		putPost: (row) => write((tx, c) => writes.putPost(tx, c, row)),
		updatePost: (uri, changes) => write((tx, c) => writes.updatePost(tx, c, uri, changes)),
		setPollVote: (postUri, voterDid, option, at) => write((tx, c) => writes.setPollVote(tx, c, postUri, voterDid, option, at)),
		deletePost: (uri) => write((tx, c) => writes.deletePost(tx, c, uri)),
		putComment: (row) => write((tx, c) => writes.putComment(tx, c, row)),
		updateComment: (uri, changes) => write((tx, c) => writes.updateComment(tx, c, uri, changes)),
		deleteComment: (uri) => write((tx, c) => writes.deleteComment(tx, c, uri)),
		setHidden: (uri, hidden) => write((tx, c) => writes.setHidden(tx, c, uri, hidden)),
		putChannel: (row) => write((tx, c) => writes.putChannel(tx, c, row)),
		updateChannel: (id, changes) => write((tx, c) => writes.updateChannel(tx, c, id, changes)),
		deleteChannel: (channelId) => write((tx, c) => writes.deleteChannel(tx, c, channelId)),
		putChannelMessage: (row) => write((tx, c) => writes.putChannelMessage(tx, c, row)),
		deleteChannelMessage: (uri) => write((tx, c) => writes.deleteChannelMessage(tx, c, uri)),
		putEvent: (row) => write((tx, c) => writes.putEvent(tx, c, row)),
		updateEvent: (uri, changes) => write((tx, c) => writes.updateEvent(tx, c, uri, changes)),
		deleteEvent: (uri) => write((tx, c) => writes.deleteEvent(tx, c, uri)),
		setRsvp: (input) => write((tx, c) => writes.setRsvp(tx, c, input)),
		deleteRsvp: (eventUri, did) => write((tx, c) => writes.deleteRsvp(tx, c, eventUri, did)),
		checkIn: (eventUri, did, byDid, at) => write((tx, c) => writes.checkIn(tx, c, eventUri, did, byDid, at)),
		undoCheckIn: (eventUri, did) => write((tx, c) => writes.undoCheckIn(tx, c, eventUri, did)),
		putMedia: (row) => write((tx, c) => writes.putMedia(tx, c, row)),
		recordGroupDeletion: (row) =>
			write(async (tx) => {
				await tx`INSERT INTO social_group_deletions (group_did, name, community_id, deleted_by, deleted_as, reason, deleted_at)
				         VALUES (${row.groupDid}, ${row.name}, ${row.communityId}, ${row.deletedBy}, ${row.right}, ${row.reason}, ${row.deletedAt})`;
			}),
		deleteMedia: (id) => write((tx, c) => writes.deleteMedia(tx, c, id)),
		// Nothing to store is not a transaction.
		notify: (items) => (items.length === 0 ? Promise.resolve() : write((tx, c) => writes.notify(tx, c, items))),
		setNotifySetting: (did, scope, target, settings, at) => write((tx, c) => writes.setNotifySetting(tx, c, did, scope, target, settings, at)),
		// No live view and nothing held in memory: plain statements, counted as writes for `whenSettled`.
		putSyncMarks: (rows) =>
			rows.length === 0
				? Promise.resolve()
				: write(async (tx) => {
						await tx`
							INSERT INTO social_sync_marks (key, group_did, rev, at)
							SELECT * FROM unnest(${rows.map((r) => r.key)}::text[], ${rows.map((r) => r.groupDid)}::text[], ${rows.map((r) => r.rev)}::text[], ${rows.map((r) => r.at)}::float8[])
							ON CONFLICT (key) DO UPDATE SET group_did = EXCLUDED.group_did, rev = EXCLUDED.rev, at = EXCLUDED.at`;
					}),
		deleteSyncMarks: (groupDid) =>
			write(async (tx) => {
				await tx`DELETE FROM social_sync_marks WHERE group_did = ${groupDid}`;
			}),

		// ---- Events and the hub ------------------------------------------------------------------------
		onNotification(listener) {
			notificationListeners.add(listener);
			return () => notificationListeners.delete(listener);
		},
		onChatMessage(listener) {
			chatListeners.add(listener);
			return () => chatListeners.delete(listener);
		},
		feed: {
			notification: (row) => tell(notificationListeners, row, 'notification'),
			chatMessage: (row) => tell(chatListeners, row, 'chat message')
		},
		async refresh(changes) {
			const slices = changes.flatMap(slicesOf);
			if (slices.length === 0) return;
			begin();
			try {
				await resync(slices);
			} finally {
				end();
			}
		}
	};
	copies_.set(index, tables);
	return index;
}
