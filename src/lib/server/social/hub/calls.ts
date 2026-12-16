/**
 * The 13 client calls of `@dogpark/index` contract.ts (`ClientReducers`): what a signed-in
 * person does directly, without the API: mark notifications and channels read, and everything in
 * end-to-end encrypted chats. Each call is one transaction through `withChanges`, acts as `me`,
 * and refuses with a `Refused` carrying the readable message the earlier implementation used
 * (the chat engine shows some of them and matches on "already exists").
 *
 * Chats hold ciphertext and sealed keys only. The rules kept here: who is in a chat, which key
 * epoch is current, and that every change of membership or key moves the chat to exactly the next
 * epoch with a key sealed to exactly the new membership (so two concurrent changes cannot fork
 * the key: the second is refused as stale). Someone leaving supplies no key: the chat moves to an
 * epoch without one (`keyedEpoch` stays behind) until a member who remains calls `rekey_chat`.
 * None of this is what keeps the server honest; clients check every key they are handed.
 *
 * Every call that checks a chat's epoch, membership or roles takes `lockChat` first, so the check
 * and the change it guards see the same chat.
 */

import type postgres from 'postgres';
import { DM_CHAT_PREFIX } from '@dogpark/crypto';
import { LIMITS } from '@dogpark/shared';
import type {
	ChatMemberRow,
	ChatMessageRow,
	ChatRow,
	ClientReducerName,
	ClientReducers,
	NotificationRow,
	WrappedKeyInput
} from '@dogpark/index';
import {
	CHAT_ID_RE,
	addNotification,
	checkChatId,
	conflictPause,
	dmPairKey,
	insertInto,
	isConflict,
	lockChat,
	nextChatSeq,
	removeChat,
	removeChatMember,
	select,
	toChatMemberRow,
	toChatMessageRow,
	withChanges,
	type Change,
	type ChangeCollector
} from '../db/index.ts';

/** A call the rules refuse. `message` is for the person; `code` the API error it travels as. */
export class Refused extends Error {
	override name = 'Refused';
	constructor(
		message: string,
		readonly code: 'Forbidden' | 'Conflict' | 'RateLimited' = 'Forbidden'
	) {
		super(message);
	}
}

// Sizes of opaque values. A sealed chat key is 226 characters of base64url; an encrypted title of
// `LIMITS.chatTitleMax` characters about 480; a message payload of `LIMITS.messageTextMax`
// characters plus attachment references stays well under 64k.
const WRAPPED_KEY_MAX = 512;
const TITLE_MAX = 1_024;
const NONCE_MAX = 64;
const CIPHERTEXT_MAX = 65_536;
const CLIENT_ID_MAX = 64;
// Starting a chat or adding to one puts a row and a notification in front of each person named,
// who did not ask for it. Far more than anyone does by hand, and a ceiling on what a script can.
export const QUOTA_WINDOW_MS = 60 * 60 * 1000;
export const CHATS_PER_WINDOW = 30;
export const PEOPLE_PER_WINDOW = 500;

/** Largest value of an `integer` column. */
const INT_MAX = 2_147_483_647;

const STALE_CHANGE = 'StaleEpoch: someone else changed this chat first. Try again.';
const NOT_IN_CHAT = 'You are not in this chat.';

/** What a committed call hands on: its changes, and what the push feed should hear of. */
export interface CallOutcome {
	changes: readonly Change[];
	notifications: NotificationRow[];
	chatMessages: ChatMessageRow[];
}

interface Ctx {
	tx: postgres.TransactionSql;
	changes: ChangeCollector;
	me: string;
	now: number;
	/** On a community's own domain, the groups it may touch (own-domain.ts in the API); null elsewhere. */
	within: readonly string[] | null;
	out: { notifications: NotificationRow[]; chatMessages: ChatMessageRow[] };
}

type Impl<R extends ClientReducerName> = (ctx: Ctx, args: ClientReducers[R]) => Promise<void>;

// ---- Helpers ------------------------------------------------------------------------------------

function maxLen(value: string, max: number, what: string): void {
	if (value.length > max) throw new Refused(`${what} is too long.`);
}

/** The newest epoch that has a key. 0 reads as `keyEpoch`. */
function keyedEpochOf(chat: Pick<ChatRow, 'keyEpoch' | 'keyedEpoch'>): number {
	return chat.keyedEpoch || chat.keyEpoch;
}

/** Every change to a chat's membership or key moves it on by exactly one epoch. */
function requireNextEpoch(current: number, next: number): void {
	if (next !== current + 1) throw new Refused(STALE_CHANGE, 'Conflict');
}

function requireExactly(dids: string[], members: string[], message: string): void {
	if (dids.length !== members.length || !members.every((d) => dids.includes(d))) throw new Refused(message);
}

function requireGroupChat(chat: ChatRow): ChatRow {
	if (chat.kind !== 'group') throw new Refused('Only group chats can do this.');
	return chat;
}

/**
 * Locks a chat I am in and answers it with my membership. Anyone else hears `NOT_IN_CHAT`, the
 * same whether the chat exists or not: a direct message's ID is worked out from two public DIDs,
 * so any other answer tells a stranger whether those two people talk.
 */
async function lockMyChat(ctx: Ctx, chatId: string): Promise<{ chat: ChatRow; mine: ChatMemberRow }> {
	const chat = await lockChat(ctx.tx, chatId);
	const mine = chat ? await memberOf(ctx, chatId, ctx.me) : undefined;
	if (!chat || !mine) throw new Refused(NOT_IN_CHAT);
	return { chat, mine };
}

async function memberOf(ctx: Ctx, chatId: string, did: string): Promise<ChatMemberRow | undefined> {
	const [row] = await ctx.tx`SELECT ${select(ctx.tx, 'chat_member')} FROM social_chat_members WHERE chat_id = ${chatId} AND member_did = ${did}`;
	return row ? toChatMemberRow(row) : undefined;
}

async function membersOf(ctx: Ctx, chatId: string): Promise<ChatMemberRow[]> {
	const rows = await ctx.tx`
		SELECT ${select(ctx.tx, 'chat_member')} FROM social_chat_members WHERE chat_id = ${chatId} ORDER BY joined_at, member_did`;
	return rows.map(toChatMemberRow);
}

const isManager = (m: ChatMemberRow): boolean => m.role === 'owner' || m.role === 'admin';

function requireManager(mine: ChatMemberRow): void {
	if (!isManager(mine)) throw new Refused('Only the owner or an admin can do this.');
}

/** Checks sealed keys and answers their DIDs: distinct, within limits, each a person with a public key. */
async function checkKeys(ctx: Ctx, keys: WrappedKeyInput[]): Promise<string[]> {
	if (keys.length > LIMITS.chatMembersMax) throw new Refused(`A chat has at most ${LIMITS.chatMembersMax} people.`);
	const ready = new Set(
		(
			await ctx.tx<{ did: string }[]>`
				SELECT did FROM social_users WHERE did = ANY (${keys.map((k) => k.did)}::text[]) AND e2ee_public_key <> ''`
		).map((r) => r.did)
	);
	const dids: string[] = [];
	for (const k of keys) {
		if (dids.includes(k.did)) throw new Refused('Each person appears once.');
		if (!k.wrappedKey) throw new Refused('Every person needs a sealed key.');
		maxLen(k.wrappedKey, WRAPPED_KEY_MAX, 'A sealed key');
		if (!ready.has(k.did)) throw new Refused('Someone in this chat has not set up encrypted chat yet.');
		dids.push(k.did);
	}
	return dids;
}

async function insertKeys(ctx: Ctx, chatId: string, epoch: number, keys: WrappedKeyInput[]): Promise<void> {
	if (keys.length === 0) return;
	await ctx.tx`${insertInto(
		ctx.tx,
		'chat_key',
		keys.map((k) => ({ chatId, recipientDid: k.did, epoch, wrappedKey: k.wrappedKey, wrappedBy: ctx.me }))
	)}`;
	for (const k of keys) ctx.changes.touch({ table: 'chat_key', chatId, did: k.did });
}

async function insertMembers(ctx: Ctx, chatId: string, dids: string[], role: (did: string) => string, joinedSeq: number): Promise<void> {
	if (dids.length === 0) return;
	await ctx.tx`${insertInto(
		ctx.tx,
		'chat_member',
		dids.map((did) => ({ chatId, memberDid: did, role: role(did), addedBy: ctx.me, joinedAt: ctx.now, joinedSeq, lastReadSeq: joinedSeq, muted: false }))
	)}`;
	for (const did of dids) ctx.changes.touch({ table: 'chat_member', chatId, did });
}

/**
 * Moves a chat to a new epoch. With `title`, the title is the one given, under the new key
 * (`title_epoch` 0); without, the title stays as it is, under the key it was written with.
 */
async function setChatKey(ctx: Ctx, chat: ChatRow, keyEpoch: number, keyedEpoch: number, title?: string): Promise<void> {
	if (title !== undefined) {
		await ctx.tx`UPDATE social_chats SET key_epoch = ${keyEpoch}, keyed_epoch = ${keyedEpoch}, title = ${title}, title_epoch = 0 WHERE id = ${chat.id}`;
	} else {
		// 0 meant "the keyed epoch", which is about to move; pin it to the one the title is under now.
		const titleEpoch = chat.titleEpoch || keyedEpochOf(chat);
		await ctx.tx`UPDATE social_chats SET key_epoch = ${keyEpoch}, keyed_epoch = ${keyedEpoch}, title_epoch = ${titleEpoch} WHERE id = ${chat.id}`;
	}
	ctx.changes.touch({ table: 'chat', chatId: chat.id });
}

/** Counts `chats` started and `people` named against the caller's hour, and refuses past the limit. */
async function spendQuota(ctx: Ctx, chats: number, people: number): Promise<void> {
	// One statement, so two calls at once by the same person each count the other.
	const [row] = await ctx.tx<{ chats: number; people: number }[]>`
		INSERT INTO social_chat_quota AS q (did, window_start, chats, people)
		VALUES (${ctx.me}, ${ctx.now}::double precision, ${chats}, ${people})
		ON CONFLICT (did) DO UPDATE SET
			window_start = CASE WHEN ${ctx.now}::double precision - q.window_start >= ${QUOTA_WINDOW_MS} THEN excluded.window_start ELSE q.window_start END,
			chats = CASE WHEN ${ctx.now}::double precision - q.window_start >= ${QUOTA_WINDOW_MS} THEN excluded.chats ELSE q.chats + excluded.chats END,
			people = CASE WHEN ${ctx.now}::double precision - q.window_start >= ${QUOTA_WINDOW_MS} THEN excluded.people ELSE q.people + excluded.people END
		RETURNING chats, people
	`;
	if (row!.chats > CHATS_PER_WINDOW || row!.people > PEOPLE_PER_WINDOW) {
		throw new Refused('You have started a lot of chats in the last hour. Try again later.', 'RateLimited');
	}
}

async function notifyAdded(ctx: Ctx, chatId: string, dids: string[]): Promise<void> {
	for (const did of dids) {
		const stored = await addNotification(ctx.tx, ctx.changes, {
			recipientDid: did,
			kind: 'chatAdded',
			actorDid: ctx.me,
			groupDid: '',
			subjectUri: chatId,
			preview: '',
			createdAt: ctx.now
		});
		if (stored?.push) ctx.out.notifications.push(stored.row);
	}
}

// ---- The calls ----------------------------------------------------------------------------------

const CALLS: { readonly [R in ClientReducerName]: Impl<R> } = {
	mark_notifications_read: async (ctx, { upToId }) => {
		const marked = await ctx.tx`
			UPDATE social_notifications SET read_at = ${ctx.now}::double precision
			 WHERE recipient_did = ${ctx.me} AND id <= ${upToId} AND read_at = 0
			   AND (${ctx.within === null} OR group_did = ANY(${(ctx.within ?? []) as string[]}::text[]))
			RETURNING id`;
		if (marked.length > 0) ctx.changes.touch({ table: 'notification', did: ctx.me });
	},

	mark_channel_read: async (ctx, { channelId, seq }) => {
		// My membership is locked before the check and held until the marker is written, so a
		// removal from the group (which deletes my markers after my membership) cannot commit in
		// between and be followed by a marker it never saw. Membership first, then the channel: the
		// order removing a member or a group takes them in.
		const [m] = await ctx.tx<{ groupDid: string; roleIds: string[] }[]>`
			SELECT m.group_did, m.role_ids FROM social_memberships m
			 WHERE m.member_did = ${ctx.me} AND m.group_did = (SELECT c.group_did FROM social_channels c WHERE c.id = ${channelId})
			   FOR SHARE`;
		const [ch] = m
			? await ctx.tx<{ groupDid: string; messageSeq: number; readRoleIds: string[] }[]>`
				SELECT group_did, message_seq, read_role_ids FROM social_channels WHERE id = ${channelId} FOR KEY SHARE`
			: [];
		// The rule of `canReadChannelSql`, on the rows now held.
		if (!m || !ch || ch.groupDid !== m.groupDid || (ch.readRoleIds.length > 0 && !ch.readRoleIds.some((r) => m.roleIds.includes(r)))) {
			throw new Refused('You cannot read this channel.');
		}
		const upTo = Math.min(seq, ch.messageSeq);
		// A marker only ever moves forward.
		const moved = await ctx.tx`
			INSERT INTO social_channel_reads AS r (channel_id, member_did, last_read_seq) VALUES (${channelId}, ${ctx.me}, ${upTo})
			ON CONFLICT (channel_id, member_did) DO UPDATE SET last_read_seq = excluded.last_read_seq
			 WHERE excluded.last_read_seq > r.last_read_seq
			RETURNING last_read_seq`;
		if (moved.length > 0) ctx.changes.touch({ table: 'channel_read', channelId, did: ctx.me });
	},

	create_chat: async (ctx, { chatId, kind, title, keys }) => {
		const { me } = ctx;
		if (!CHAT_ID_RE.test(chatId)) throw new Refused('Invalid chat ID.');
		if (kind !== 'dm' && kind !== 'group') throw new Refused('A chat is a dm or a group.');
		if (chatId.startsWith(DM_CHAT_PREFIX) !== (kind === 'dm')) throw new Refused('Invalid chat ID.');
		maxLen(title, TITLE_MAX, 'The title');
		const dids = await checkKeys(ctx, keys);
		if (!dids.includes(me)) throw new Refused('Include yourself in the chat.');
		if (kind === 'dm') {
			if (dids.length !== 2) throw new Refused('A direct message has exactly two people.');
			if (title) throw new Refused('A direct message has no title.');
			// A direct message's ID names its two members, which is how a client knows who the chat
			// is between without taking anyone's word for it.
			const wrong = checkChatId(chatId, kind, dids);
			if (wrong) throw new Refused(wrong);
		} else if (dids.length < 2) {
			throw new Refused('A group chat needs at least one other person.');
		}
		// Only now, with the caller one of the chat's own people: a direct message's ID is worked out
		// from two public DIDs, so "already exists" said to anyone else tells them those two talk.
		const [existing] = await ctx.tx`SELECT 1 FROM social_chats WHERE id = ${chatId}`;
		if (existing) throw new Refused('A chat with that ID already exists.', 'Conflict');
		await spendQuota(ctx, 1, dids.length - 1);

		await ctx.tx`${insertInto(ctx.tx, 'chat', {
			id: chatId,
			kind,
			title,
			createdBy: me,
			createdAt: ctx.now,
			keyEpoch: 1,
			messageSeq: 0,
			lastMessageAt: ctx.now,
			keyedEpoch: 1
		})}`;
		ctx.changes.touch({ table: 'chat', chatId });
		// The ID is the pair's, so the pair cannot already have a chat under another.
		if (kind === 'dm') await ctx.tx`INSERT INTO social_dm_index (pair_key, chat_id) VALUES (${dmPairKey(dids[0]!, dids[1]!)}, ${chatId})`;
		await insertMembers(ctx, chatId, dids, (did) => (did === me ? 'owner' : 'member'), 0);
		await insertKeys(ctx, chatId, 1, keys);
		await notifyAdded(
			ctx,
			chatId,
			dids.filter((d) => d !== me)
		);
	},

	// The order of checks is the earlier implementation's: a stale epoch is refused even for a retry
	// of a send that already landed, then a retry is answered as done, then the message gets its seq.
	send_chat_message: async (ctx, a) => {
		const chat = await lockChat(ctx.tx, a.chatId);
		const member = chat ? await memberOf(ctx, a.chatId, ctx.me) : undefined;
		if (!chat || !member) throw new Refused(NOT_IN_CHAT);
		if (a.epoch !== chat.keyEpoch) throw new Refused('StaleEpoch: the chat key changed. Try again.', 'Conflict');
		if (keyedEpochOf(chat) !== chat.keyEpoch) throw new Refused('StaleEpoch: this chat is waiting for a new key. Try again.', 'Conflict');
		if (!a.nonce || !a.ciphertext) throw new Refused('The message is empty.');
		maxLen(a.nonce, NONCE_MAX, 'The nonce');
		maxLen(a.ciphertext, CIPHERTEXT_MAX, 'The message');
		maxLen(a.clientId, CLIENT_ID_MAX, 'The client ID');

		if (a.clientId) {
			const [sent] = await ctx.tx`
				SELECT seq FROM social_chat_sends WHERE chat_id = ${a.chatId} AND sender_did = ${ctx.me} AND client_id = ${a.clientId}`;
			if (sent) return; // A retry of a send that already landed.
		}

		const seq = (await nextChatSeq(ctx.tx, ctx.changes, a.chatId, ctx.now))!;
		const [stored] = await ctx.tx`
			${insertInto(ctx.tx, 'chat_message', {
				chatId: a.chatId,
				seq,
				senderDid: ctx.me,
				epoch: a.epoch,
				nonce: a.nonce,
				ciphertext: a.ciphertext,
				createdAt: ctx.now,
				deleted: false
			})}
			RETURNING ${select(ctx.tx, 'chat_message')}`;
		ctx.changes.touch({ table: 'chat_message', chatId: a.chatId });
		// What I send, I have read.
		await ctx.tx`UPDATE social_chat_members SET last_read_seq = ${seq} WHERE chat_id = ${a.chatId} AND member_did = ${ctx.me}`;
		ctx.changes.touch({ table: 'chat_member', chatId: a.chatId, did: ctx.me });
		if (a.clientId) {
			await ctx.tx`
				INSERT INTO social_chat_sends (chat_id, sender_did, client_id, seq, at)
				VALUES (${a.chatId}, ${ctx.me}, ${a.clientId}, ${seq}, ${ctx.now}::double precision)`;
		}
		ctx.out.chatMessages.push(toChatMessageRow(stored!));
	},

	delete_chat_message: async (ctx, { chatId, seq }) => {
		await lockMyChat(ctx, chatId);
		// The contract's seq is a u32 and the column an integer: a seq past it names no message, and
		// Postgres would refuse the value rather than find nothing.
		if (seq > INT_MAX) throw new Refused('You can delete only your own messages.');
		const [msg] = await ctx.tx<{ senderDid: string }[]>`SELECT sender_did FROM social_chat_messages WHERE chat_id = ${chatId} AND seq = ${seq}`;
		if (!msg || msg.senderDid !== ctx.me) throw new Refused('You can delete only your own messages.');
		await ctx.tx`UPDATE social_chat_messages SET nonce = '', ciphertext = '', deleted = true WHERE chat_id = ${chatId} AND seq = ${seq}`;
		ctx.changes.touch({ table: 'chat_message', chatId });
	},

	add_chat_members: async (ctx, { chatId, newEpoch, title, keys }) => {
		const { chat, mine } = await lockMyChat(ctx, chatId);
		requireGroupChat(chat);
		requireManager(mine);
		requireNextEpoch(chat.keyEpoch, newEpoch);
		maxLen(title, TITLE_MAX, 'The title');
		const dids = await checkKeys(ctx, keys);
		const current = (await membersOf(ctx, chatId)).map((m) => m.memberDid);
		if (current.some((d) => !dids.includes(d))) throw new Refused('Seal the new key to everyone already in the chat.');
		const added = dids.filter((d) => !current.includes(d));
		if (added.length === 0) throw new Refused('Name at least one person to add.');
		await spendQuota(ctx, 0, added.length);
		// Older messages were sealed under keys the new members never receive; the views also stop
		// them at this point so they never even see the ciphertext.
		await insertMembers(ctx, chatId, added, () => 'member', chat.messageSeq);
		await setChatKey(ctx, chat, newEpoch, newEpoch, title);
		await insertKeys(ctx, chatId, newEpoch, keys);
		await notifyAdded(ctx, chatId, added);
	},

	remove_chat_member: async (ctx, { chatId, memberDid, newEpoch, title, keys }) => {
		const { chat, mine } = await lockMyChat(ctx, chatId);
		requireGroupChat(chat);
		// Leaving is `leave_chat`: whoever goes must not be the one who makes the key they leave behind.
		if (memberDid === ctx.me) throw new Refused('To leave a chat, leave it; you cannot remove yourself.');
		requireManager(mine);
		const target = await memberOf(ctx, chatId, memberDid);
		if (!target) throw new Refused('That person is not in this chat.');
		if (target.role === 'owner') throw new Refused('The owner cannot be removed.');
		requireNextEpoch(chat.keyEpoch, newEpoch);
		maxLen(title, TITLE_MAX, 'The title');
		const remaining = (await membersOf(ctx, chatId)).filter((m) => m.memberDid !== memberDid).map((m) => m.memberDid);
		requireExactly(await checkKeys(ctx, keys), remaining, 'Seal the new key to exactly the people who remain.');
		await removeChatMember(ctx.tx, ctx.changes, chatId, memberDid);
		await setChatKey(ctx, chat, newEpoch, newEpoch, title);
		await insertKeys(ctx, chatId, newEpoch, keys);
	},

	// The leaver's key was theirs to read, so it has to change, and it is not for them to choose:
	// the chat moves to an epoch with no key. The epoch moves even if it had no key already, so a
	// change someone else worked out a moment earlier, with the leaver still in it, is refused.
	leave_chat: async (ctx, { chatId }) => {
		const { chat, mine } = await lockMyChat(ctx, chatId);
		requireGroupChat(chat);
		await removeChatMember(ctx.tx, ctx.changes, chatId, ctx.me);
		const remaining = await membersOf(ctx, chatId);
		if (remaining.length === 0) {
			await removeChat(ctx.tx, ctx.changes, chatId);
			return;
		}
		if (mine.role === 'owner') {
			// The owner left: the longest-standing admin takes over, else the longest-standing member.
			const heir = remaining.find((m) => m.role === 'admin') ?? remaining[0]!;
			await ctx.tx`UPDATE social_chat_members SET role = 'owner' WHERE chat_id = ${chatId} AND member_did = ${heir.memberDid}`;
			ctx.changes.touch({ table: 'chat_member', chatId, did: heir.memberDid });
		}
		await setChatKey(ctx, chat, chat.keyEpoch + 1, keyedEpochOf(chat));
	},

	// A new key for the people already in the chat, by any member: how a chat someone left gets its
	// key back, and how a chat is re-sealed for a member who replaced their own key. DMs too.
	// Naming a chat is for its owner and admins, so from anyone else the title is not taken: it
	// stays as it was, under the key it was written with (`title_epoch`), which everyone who
	// remains holds.
	rekey_chat: async (ctx, { chatId, newEpoch, title, keys }) => {
		const { chat, mine } = await lockMyChat(ctx, chatId);
		requireNextEpoch(chat.keyEpoch, newEpoch);
		maxLen(title, TITLE_MAX, 'The title');
		if (chat.kind !== 'group' && title) throw new Refused('A direct message has no title.');
		const members = (await membersOf(ctx, chatId)).map((m) => m.memberDid);
		requireExactly(await checkKeys(ctx, keys), members, 'Seal the new key to exactly the people in the chat.');
		await setChatKey(ctx, chat, newEpoch, newEpoch, chat.kind === 'group' && isManager(mine) ? title : undefined);
		await insertKeys(ctx, chatId, newEpoch, keys);
	},

	rename_chat: async (ctx, { chatId, title }) => {
		const { chat, mine } = await lockMyChat(ctx, chatId);
		requireGroupChat(chat);
		requireManager(mine);
		maxLen(title, TITLE_MAX, 'The title');
		// Encrypted under the current key, which is the keyed epoch (`title_epoch` 0).
		await ctx.tx`UPDATE social_chats SET title = ${title}, title_epoch = 0 WHERE id = ${chatId}`;
		ctx.changes.touch({ table: 'chat', chatId });
	},

	// The owner makes someone an admin or a member, or hands over ownership by naming them `owner`
	// (the previous owner becomes an admin).
	set_chat_member_role: async (ctx, { chatId, memberDid, role }) => {
		const { chat, mine } = await lockMyChat(ctx, chatId);
		requireGroupChat(chat);
		if (mine.role !== 'owner') throw new Refused('Only the owner can change roles.');
		if (role !== 'owner' && role !== 'admin' && role !== 'member') throw new Refused('Unknown chat role.');
		const target = await memberOf(ctx, chatId, memberDid);
		if (!target) throw new Refused('That person is not in this chat.');
		if (memberDid === ctx.me) {
			if (role !== 'owner') throw new Refused('Hand ownership to someone else first.');
			return;
		}
		await ctx.tx`UPDATE social_chat_members SET role = ${role} WHERE chat_id = ${chatId} AND member_did = ${memberDid}`;
		ctx.changes.touch({ table: 'chat_member', chatId, did: memberDid });
		if (role === 'owner') {
			await ctx.tx`UPDATE social_chat_members SET role = 'admin' WHERE chat_id = ${chatId} AND member_did = ${ctx.me}`;
			ctx.changes.touch({ table: 'chat_member', chatId, did: ctx.me });
		}
	},

	mark_chat_read: async (ctx, { chatId, seq }) => {
		const chat = await lockChat(ctx.tx, chatId);
		const m = chat ? await memberOf(ctx, chatId, ctx.me) : undefined;
		if (!chat || !m) throw new Refused(NOT_IN_CHAT);
		const upTo = Math.min(seq, chat.messageSeq);
		if (upTo <= m.lastReadSeq) return;
		await ctx.tx`UPDATE social_chat_members SET last_read_seq = ${upTo} WHERE chat_id = ${chatId} AND member_did = ${ctx.me}`;
		ctx.changes.touch({ table: 'chat_member', chatId, did: ctx.me });
	},

	set_chat_muted: async (ctx, { chatId, muted }) => {
		await lockChat(ctx.tx, chatId);
		const m = await memberOf(ctx, chatId, ctx.me);
		if (!m) throw new Refused(NOT_IN_CHAT);
		if (m.muted === muted) return;
		await ctx.tx`UPDATE social_chat_members SET muted = ${muted} WHERE chat_id = ${chatId} AND member_did = ${ctx.me}`;
		ctx.changes.touch({ table: 'chat_member', chatId, did: ctx.me });
	}
};

const UNIQUE_VIOLATION = '23505';
/** How many times a call Postgres rolled back to break a deadlock is run again. */
const CONFLICT_RETRIES = 5;

/**
 * Runs one client call as `me` in its own transaction and answers what it committed.
 * `beforeCommit` runs as the transaction's last step, just before it commits (the hub uses it to
 * know a commit may be landing); it runs again if Postgres rolls the call back to break a
 * deadlock and the call is run again. Throws `Refused` when the rules say no; the transaction then
 * rolls back with nothing changed. Throws `CommitUncertain` when the connection failed during the
 * COMMIT, carrying the changes the call would have published.
 */
export async function runCall<R extends ClientReducerName>(
	db: postgres.Sql,
	options: { me: string; now: number; within?: readonly string[] | null; beforeCommit?: () => void },
	reducer: R,
	args: ClientReducers[R]
): Promise<CallOutcome> {
	let published: readonly Change[] = [];
	for (let attempt = 0; ; attempt++) {
		// Fresh for each run: a run that was rolled back leaves nothing behind for the next.
		const out = { notifications: [] as NotificationRow[], chatMessages: [] as ChatMessageRow[] };
		try {
			await withChanges(db, { publish: (changes) => (published = changes) }, async (tx, changes) => {
				await (CALLS[reducer] as Impl<R>)({ tx, changes, me: options.me, now: options.now, within: options.within ?? null, out }, args);
				options.beforeCommit?.();
			});
			return { changes: published, ...out };
		} catch (error) {
			// Rolled back by Postgres to break a deadlock or a serialization conflict: nothing was
			// saved, so it runs again (the calls lock in one order, so this is for the orders they
			// meet with the index's writes).
			if (isConflict(error) && attempt < CONFLICT_RETRIES) {
				await conflictPause(attempt);
				continue;
			}
			// Two people starting the same direct message at once: the second insert meets the first.
			if (reducer === 'create_chat' && (error as { code?: string }).code === UNIQUE_VIOLATION) {
				throw new Refused('A chat with that ID already exists.', 'Conflict');
			}
			// A `CommitUncertain` goes up as it is: the hub reads back and announces its changes.
			throw error;
		}
	}
}

/** Bookkeeping that has done its job: send records and chat quotas older than a day. */
export async function sweepChatBookkeeping(db: postgres.Sql, now: number): Promise<{ sends: number; quotas: number }> {
	const dayAgo = now - 24 * 60 * 60 * 1000;
	const sends = await db`DELETE FROM social_chat_sends WHERE at < ${dayAgo}::double precision`;
	const quotas = await db`DELETE FROM social_chat_quota WHERE window_start < ${dayAgo}::double precision`;
	return { sends: sends.count, quotas: quotas.count };
}
