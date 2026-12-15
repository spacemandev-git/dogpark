/**
 * The shape and size checks on everything a client sends the hub: a view's arguments, a users
 * subscription's DIDs, a client call's arguments. Nothing reaches a query before passing here.
 * A failure is a `BadArgs` with a message a person (or the developer reading the console) can act
 * on; a view whose arguments are fine but name something the person cannot read is not an error
 * here: it answers an empty set.
 */

import type { ClientReducerName, ClientReducers, ViewArgs, ViewName, WrappedKeyInput } from '@dogpark/index';
import { USERS_PER_SUBSCRIPTION } from '@dogpark/index';

export class BadArgs extends Error {
	override name = 'BadArgs';
}

/** Longest ID, URI or DID the hub looks anything up by. Real ones are far shorter. */
export const KEY_MAX = 2_048;
/** Largest `u32`, which the contract's sequence numbers, epochs and limits are. */
const U32_MAX = 4_294_967_295;
/** `bigint` columns stop here; a larger "up to" means the same as this. */
const I64_MAX = 9_223_372_036_854_775_807n;

/** Text Postgres can store (no NUL) and not longer than `max`. */
function text(value: unknown, max: number, what: string): string {
	if (typeof value !== 'string') throw new BadArgs(`${what} must be text.`);
	if (value.length > max) throw new BadArgs(`${what} is too long.`);
	if (value.includes('\u0000')) throw new BadArgs(`${what} has a character that is not allowed.`);
	return value;
}

function u32(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > U32_MAX) throw new BadArgs(`${what} must be a whole number.`);
	return value;
}

/** A view's `limit`: any number; the view applies it with `viewLimit`. */
function limit(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) throw new BadArgs(`${what} must be a number.`);
	return value;
}

function bool(value: unknown, what: string): boolean {
	if (typeof value !== 'boolean') throw new BadArgs(`${what} must be true or false.`);
	return value;
}

function record(value: unknown, what: string): Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new BadArgs(`${what} must be an object.`);
	return value as Record<string, unknown>;
}

// ---- Views ------------------------------------------------------------------------------------

type ArgKind = 'key' | 'limit';

/** Each view's positional arguments, by kind. The keys of this object are the 28 views. */
export const VIEW_ARGS: { readonly [V in ViewName]: readonly ArgKind[] } = {
	my_profile: [],
	my_memberships: [],
	my_groups: [],
	my_invites: [],
	my_join_requests: [],
	group_by_did: ['key'],
	group_roles: ['key'],
	group_members: ['key', 'limit'],
	group_join_requests: ['key'],
	group_invites: ['key'],
	home_posts: ['limit'],
	group_posts: ['key', 'limit'],
	post_by_uri: ['key'],
	post_comments: ['key'],
	my_poll_votes: [],
	my_channels: [],
	channel_messages: ['key', 'limit'],
	my_channel_reads: [],
	my_events: [],
	event_rsvps: ['key'],
	my_rsvps: [],
	my_tickets: [],
	my_notifications: ['limit'],
	my_notify_settings: [],
	my_chats: [],
	my_chat_members: [],
	my_chat_keys: [],
	chat_messages: ['key', 'limit']
};

export function isViewName(name: unknown): name is ViewName {
	return typeof name === 'string' && Object.hasOwn(VIEW_ARGS, name);
}

/** A view's arguments, checked: the right count, each of the right kind and size. */
export function viewArgs<V extends ViewName>(view: V, args: unknown): ViewArgs<V> {
	const kinds = VIEW_ARGS[view];
	if (!Array.isArray(args) || args.length !== kinds.length) throw new BadArgs(`${view} takes ${kinds.length} argument${kinds.length === 1 ? '' : 's'}.`);
	return kinds.map((kind, i) => (kind === 'key' ? text(args[i], KEY_MAX, `Argument ${i + 1}`) : limit(args[i], `Argument ${i + 1}`))) as ViewArgs<V>;
}

/** The DIDs of a users subscription: text, each at most `KEY_MAX`, at most `USERS_PER_SUBSCRIPTION`. */
export function userDids(dids: unknown): string[] {
	if (!Array.isArray(dids)) throw new BadArgs('users must be a list of DIDs.');
	if (dids.length > USERS_PER_SUBSCRIPTION) throw new BadArgs(`At most ${USERS_PER_SUBSCRIPTION} people per subscription.`);
	return [...new Set(dids.map((d) => text(d, KEY_MAX, 'A DID')))].sort();
}

// ---- Client calls -----------------------------------------------------------------------------

function keys(value: unknown): WrappedKeyInput[] {
	if (!Array.isArray(value)) throw new BadArgs('keys must be a list.');
	// One more than a chat may hold, so the call itself says how many is too many.
	if (value.length > 1_000) throw new BadArgs('Too many keys.');
	return value.map((k) => {
		const r = record(k, 'A key');
		// The sealed key's own size is the call's to check, with the module's message.
		return { did: text(r.did, KEY_MAX, 'A DID'), wrappedKey: text(r.wrappedKey, 64 * 1024, 'A sealed key') };
	});
}

type Parsers = { readonly [R in ClientReducerName]: (a: Record<string, unknown>) => ClientReducers[R] };

// Sizes of opaque values (titles, ciphertext) are checked by the calls themselves, with the
// messages the module used; these bounds only keep absurd input out of memory and queries.
const BIG = 1024 * 1024;

const PARSERS: Parsers = {
	mark_notifications_read: (a) => {
		const v = a.upToId;
		if (typeof v !== 'bigint' || v < 0n) throw new BadArgs('upToId must be a notification ID.');
		return { upToId: v > I64_MAX ? I64_MAX : v };
	},
	mark_channel_read: (a) => ({ channelId: text(a.channelId, KEY_MAX, 'channelId'), seq: u32(a.seq, 'seq') }),
	create_chat: (a) => ({
		chatId: text(a.chatId, KEY_MAX, 'chatId'),
		kind: text(a.kind, 16, 'kind'),
		title: text(a.title, BIG, 'title'),
		keys: keys(a.keys)
	}),
	send_chat_message: (a) => ({
		chatId: text(a.chatId, KEY_MAX, 'chatId'),
		epoch: u32(a.epoch, 'epoch'),
		nonce: text(a.nonce, BIG, 'nonce'),
		ciphertext: text(a.ciphertext, 4 * BIG, 'ciphertext'),
		clientId: text(a.clientId, KEY_MAX, 'clientId')
	}),
	delete_chat_message: (a) => ({ chatId: text(a.chatId, KEY_MAX, 'chatId'), seq: u32(a.seq, 'seq') }),
	add_chat_members: (a) => ({
		chatId: text(a.chatId, KEY_MAX, 'chatId'),
		newEpoch: u32(a.newEpoch, 'newEpoch'),
		title: text(a.title, BIG, 'title'),
		keys: keys(a.keys)
	}),
	remove_chat_member: (a) => ({
		chatId: text(a.chatId, KEY_MAX, 'chatId'),
		memberDid: text(a.memberDid, KEY_MAX, 'memberDid'),
		newEpoch: u32(a.newEpoch, 'newEpoch'),
		title: text(a.title, BIG, 'title'),
		keys: keys(a.keys)
	}),
	leave_chat: (a) => ({ chatId: text(a.chatId, KEY_MAX, 'chatId') }),
	rekey_chat: (a) => ({
		chatId: text(a.chatId, KEY_MAX, 'chatId'),
		newEpoch: u32(a.newEpoch, 'newEpoch'),
		title: text(a.title, BIG, 'title'),
		keys: keys(a.keys)
	}),
	rename_chat: (a) => ({ chatId: text(a.chatId, KEY_MAX, 'chatId'), title: text(a.title, BIG, 'title') }),
	set_chat_member_role: (a) => ({
		chatId: text(a.chatId, KEY_MAX, 'chatId'),
		memberDid: text(a.memberDid, KEY_MAX, 'memberDid'),
		role: text(a.role, 64, 'role')
	}),
	mark_chat_read: (a) => ({ chatId: text(a.chatId, KEY_MAX, 'chatId'), seq: u32(a.seq, 'seq') }),
	set_chat_muted: (a) => ({ chatId: text(a.chatId, KEY_MAX, 'chatId'), muted: bool(a.muted, 'muted') })
};

export function isReducerName(name: unknown): name is ClientReducerName {
	return typeof name === 'string' && Object.hasOwn(PARSERS, name);
}

/** A client call's arguments, checked for shape and size. */
export function callArgs<R extends ClientReducerName>(reducer: R, args: unknown): ClientReducers[R] {
	return (PARSERS[reducer] as (a: Record<string, unknown>) => ClientReducers[R])(record(args, 'The arguments'));
}
