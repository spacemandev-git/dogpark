/**
 * The index's writes: what each method of `ServiceIndexWrites` does inside its transaction. These
 * are the rules the earlier implementation's service reducers kept (it was the specification), on
 * the shared helpers in `../db/`: sequence numbers, counters counted afresh, cascades, and
 * notifications stored through `addNotification`. Each touches a `Change` for every row it writes,
 * which is also how the in-memory copy learns what to read back. Refusals are thrown as `Error`s
 * whose message is written for the person who caused them.
 */

import type postgres from 'postgres';
import { parsePoll, RSVP_STATUSES } from '@dogpark/shared';
import type {
	ChannelInput,
	ChannelMessageInput,
	CommentRow,
	ContentChanges,
	EventInput,
	GroupInput,
	GroupInviteInput,
	JoinRequestInput,
	MediaRow,
	MembershipInput,
	NotificationInput,
	NotificationRow,
	PostInput,
	PushDeviceRow,
	RoleInput,
	RsvpInput,
	UserPrivateRow,
	UserRow
} from '@dogpark/index';
import type { NotifyScope } from '@dogpark/shared';
import {
	addNotification,
	insertInto,
	nextChannelSeq,
	nextPostSeq,
	recountComments,
	recountGoing,
	recountMembers,
	recountPollTally,
	removeChannel,
	removeCommentTree,
	removeEvent,
	removeGroup,
	removePost,
	updateRow,
	upsertRow,
	type ChangeCollector
} from '../db/index.ts';
import type { Slice } from './copy.ts';

type Tx = postgres.TransactionSql;

/** The body columns of an edit, whatever else a caller passed: never `hidden`, a poll or a key. */
function contentOnly(columns: ContentChanges): ContentChanges {
	const out: ContentChanges = {};
	for (const key of ['text', 'facets', 'media', 'embed', 'editedAt'] as const) if (columns[key] !== undefined) (out as Record<string, unknown>)[key] = columns[key];
	return out;
}

/** What a write hands back to the index besides its changes. */
export interface Outcome {
	/** Rows of held tables that no `Change` names (push devices and media have no live view). */
	slices?: Slice[];
	/** Notifications stored that their recipients want pushed. */
	pushes?: NotificationRow[];
}

export interface WriteContext {
	now: () => number;
}

/** Thrown when another writer inserted the same new row first; the index runs the write again. */
export class Raced extends Error {
	constructor() {
		super('raced');
	}
}

/**
 * Locks the group's row, if it is indexed, before anything under it. Every write to a group's
 * roles or memberships recounts the group (which locks it) and removing a group locks it first, so
 * taking it first everywhere is the one order: otherwise a membership locked before its group
 * meets a group removal that holds the group and wants the membership, and Postgres aborts one.
 */
async function lockGroup(tx: Tx, groupDid: string): Promise<void> {
	await tx`SELECT 1 FROM social_groups WHERE did = ${groupDid} FOR UPDATE`;
}

/** Votes name options by position, so they mean nothing once the options change. */
function sameOptions(a: string, b: string): boolean {
	return (parsePoll(a)?.options ?? []).join('\n') === (parsePoll(b)?.options ?? []).join('\n');
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
	const e = error as { code?: unknown; constraint_name?: unknown };
	return e?.code === '23505' && e.constraint_name === constraint;
}

/** The columns of a post a writer supplies, for an update that keeps the maintained ones. */
const POST_COLUMNS = ['authorDid', 'text', 'facets', 'media', 'embed', 'createdAt', 'editedAt', 'hidden', 'poll'] as const;
const MESSAGE_COLUMNS = ['groupDid', 'authorDid', 'text', 'facets', 'media', 'embed', 'replyTo', 'createdAt', 'editedAt', 'hidden'] as const;

export function createWrites({ now }: WriteContext) {
	return {
		// ---- People and devices ----------------------------------------------------------------------

		async putUser(tx: Tx, changes: ChangeCollector, row: UserRow): Promise<void> {
			const [before] = await tx<{ displayName: string; handle: string }[]>`SELECT display_name, handle FROM social_users WHERE did = ${row.did} FOR UPDATE`;
			await upsertRow(tx, 'user', row);
			changes.touch({ table: 'user', did: row.did });
			// A new name moves them in every member list they are in (the trigger in 0180 moved the
			// rows), and those lists are live views of memberships.
			if (before && before.displayName === row.displayName && before.handle === row.handle) return;
			for (const m of await tx<{ groupDid: string }[]>`SELECT group_did FROM social_memberships WHERE member_did = ${row.did}`) {
				changes.touch({ table: 'membership', groupDid: m.groupDid, did: row.did });
			}
		},

		async putUserPrivate(tx: Tx, changes: ChangeCollector, row: UserPrivateRow): Promise<void> {
			await upsertRow(tx, 'user_private', row);
			changes.touch({ table: 'user_private', did: row.did });
		},

		async deleteUser(tx: Tx, changes: ChangeCollector, did: string): Promise<Outcome> {
			await tx`DELETE FROM social_users WHERE did = ${did}`;
			await tx`DELETE FROM social_user_private WHERE did = ${did}`;
			await tx`DELETE FROM social_notify_settings WHERE did = ${did}`;
			await tx`DELETE FROM social_notifications WHERE recipient_did = ${did}`;
			await tx`DELETE FROM social_push_devices WHERE did = ${did}`;
			changes.touch({ table: 'user', did }, { table: 'user_private', did }, { table: 'notify_setting', did }, { table: 'notification', did });
			// Each membership keeps a copy of the name it sorts and is searched by (0180), which its
			// triggers follow on a rename, not on a removal.
			const named = await tx<{ groupDid: string }[]>`
				UPDATE social_memberships SET sort_name = '', search_text = '' WHERE member_did = ${did} RETURNING group_did`;
			for (const { groupDid } of named) changes.touch({ table: 'membership', groupDid, did });
			return { slices: [{ table: 'push_device', where: { did } }] };
		},

		async putPushDevice(tx: Tx, _changes: ChangeCollector, row: PushDeviceRow): Promise<Outcome> {
			await upsertRow(tx, 'push_device', row);
			return { slices: [{ table: 'push_device', where: { id: row.id } }] };
		},

		async deletePushDevice(tx: Tx, _changes: ChangeCollector, id: string): Promise<Outcome> {
			await tx`DELETE FROM social_push_devices WHERE id = ${id}`;
			return { slices: [{ table: 'push_device', where: { id } }] };
		},

		// ---- Groups, roles, members ------------------------------------------------------------------

		/** Inserts with its counters worked out, or updates keeping `memberCount` and `postSeq`. */
		async putGroup(tx: Tx, changes: ChangeCollector, row: GroupInput): Promise<void> {
			const [held] = await tx`SELECT 1 FROM social_groups WHERE did = ${row.did} FOR UPDATE`;
			// A new group has no posts: they cannot outlive their group, so its `postSeq` starts at 0.
			await upsertRow(tx, 'group', { ...row, memberCount: 0, postSeq: 0 }, { keep: ['memberCount', 'postSeq'] });
			changes.touch({ table: 'group', groupDid: row.did });
			// Its roles and memberships may have arrived first.
			if (!held) await recountMembers(tx, changes, row.did);
		},

		/** Only the columns a request changed, of a group that is still there. */
		async updateGroup(tx: Tx, changes: ChangeCollector, did: string, columns: Partial<Omit<GroupInput, 'did'>>): Promise<void> {
			const { memberCount: _m, postSeq: _p, ...settable } = columns as Partial<GroupInput> & { memberCount?: number; postSeq?: number };
			if (await updateRow(tx, 'group', { did }, settable)) changes.touch({ table: 'group', groupDid: did });
		},

		async deleteGroup(tx: Tx, changes: ChangeCollector, did: string): Promise<void> {
			await removeGroup(tx, changes, did);
		},

		async putRole(tx: Tx, changes: ChangeCollector, row: RoleInput): Promise<void> {
			await lockGroup(tx, row.groupDid);
			await upsertRow(tx, 'role', row);
			changes.touch({ table: 'role', groupDid: row.groupDid });
			// Which role is the bot's decides who counts as a member.
			await recountMembers(tx, changes, row.groupDid);
		},

		async deleteRole(tx: Tx, changes: ChangeCollector, groupDid: string, roleId: string): Promise<void> {
			await lockGroup(tx, groupDid);
			const gone = await tx`DELETE FROM social_roles WHERE group_did = ${groupDid} AND role_id = ${roleId} RETURNING role_id`;
			if (gone.length === 0) return;
			changes.touch({ table: 'role', groupDid });
			await recountMembers(tx, changes, groupDid);
		},

		/** Inserts or updates, clears the person's invite and join request, and recounts. */
		async putMembership(tx: Tx, changes: ChangeCollector, row: MembershipInput): Promise<void> {
			const { groupDid, memberDid } = row;
			await lockGroup(tx, groupDid);
			await upsertRow(tx, 'membership', row);
			changes.touch({ table: 'membership', groupDid, did: memberDid });
			await recountMembers(tx, changes, groupDid);
			if ((await tx`DELETE FROM social_group_invites WHERE group_did = ${groupDid} AND member_did = ${memberDid} RETURNING 1`).length > 0) {
				changes.touch({ table: 'group_invite', groupDid, did: memberDid });
			}
			if ((await tx`DELETE FROM social_join_requests WHERE group_did = ${groupDid} AND member_did = ${memberDid} RETURNING 1`).length > 0) {
				changes.touch({ table: 'join_request', groupDid, did: memberDid });
			}
		},

		/** Only the columns a request changed, of a membership that still exists; never one that is gone. */
		async updateMembership(
			tx: Tx,
			changes: ChangeCollector,
			groupDid: string,
			memberDid: string,
			columns: Partial<Pick<MembershipInput, 'roles' | 'confirmed'>>
		): Promise<void> {
			await lockGroup(tx, groupDid);
			if (!(await updateRow(tx, 'membership', { groupDid, memberDid }, columns))) return;
			changes.touch({ table: 'membership', groupDid, did: memberDid });
			// Which roles are the bot's decides who counts as a member.
			await recountMembers(tx, changes, groupDid);
		},

		/**
		 * Removes the membership and recounts; removes the member's RSVPs (and with them their
		 * tickets) to the group's events, except those they made as a guest through a share link,
		 * which never depended on being a member; and their read markers in the group's channels.
		 */
		async deleteMembership(tx: Tx, changes: ChangeCollector, groupDid: string, memberDid: string): Promise<void> {
			await lockGroup(tx, groupDid);
			const gone = await tx`DELETE FROM social_memberships WHERE group_did = ${groupDid} AND member_did = ${memberDid} RETURNING 1`;
			if (gone.length > 0) {
				changes.touch({ table: 'membership', groupDid, did: memberDid });
				await recountMembers(tx, changes, groupDid);
			}
			// Each event before its RSVPs, in one order, as `setRsvp` takes them: the RSVPs' own
			// locks first and the events' later (in `recountGoing`) would deadlock with it.
			await tx`
				SELECT 1 FROM social_events e
				 WHERE e.group_did = ${groupDid}
				   AND EXISTS (SELECT 1 FROM social_rsvps r WHERE r.event_uri = e.uri AND r.attendee_did = ${memberDid} AND NOT r.is_guest)
				 ORDER BY e.uri
				   FOR UPDATE OF e
			`;
			const rsvps = await tx<{ eventUri: string }[]>`
				DELETE FROM social_rsvps r USING social_events e
				 WHERE e.uri = r.event_uri AND e.group_did = ${groupDid} AND r.attendee_did = ${memberDid} AND NOT r.is_guest
				RETURNING r.event_uri
			`;
			for (const { eventUri } of rsvps) {
				changes.touch({ table: 'rsvp', eventUri, did: memberDid }, { table: 'ticket', eventUri, did: memberDid });
				await recountGoing(tx, changes, eventUri);
			}
			const reads = await tx<{ channelId: string }[]>`
				DELETE FROM social_channel_reads r USING social_channels c
				 WHERE c.id = r.channel_id AND c.group_did = ${groupDid} AND r.member_did = ${memberDid}
				RETURNING r.channel_id
			`;
			for (const { channelId } of reads) changes.touch({ table: 'channel_read', channelId, did: memberDid });
		},

		async putInvite(tx: Tx, changes: ChangeCollector, row: GroupInviteInput): Promise<void> {
			await upsertRow(tx, 'group_invite', row);
			changes.touch({ table: 'group_invite', groupDid: row.groupDid, did: row.memberDid });
		},

		async deleteInvite(tx: Tx, changes: ChangeCollector, groupDid: string, memberDid: string): Promise<void> {
			const gone = await tx`DELETE FROM social_group_invites WHERE group_did = ${groupDid} AND member_did = ${memberDid} RETURNING 1`;
			if (gone.length > 0) changes.touch({ table: 'group_invite', groupDid, did: memberDid });
		},

		async putJoinRequest(tx: Tx, changes: ChangeCollector, row: JoinRequestInput): Promise<void> {
			await upsertRow(tx, 'join_request', row);
			changes.touch({ table: 'join_request', groupDid: row.groupDid, did: row.memberDid });
		},

		async deleteJoinRequest(tx: Tx, changes: ChangeCollector, groupDid: string, memberDid: string): Promise<void> {
			const gone = await tx`DELETE FROM social_join_requests WHERE group_did = ${groupDid} AND member_did = ${memberDid} RETURNING 1`;
			if (gone.length > 0) changes.touch({ table: 'join_request', groupDid, did: memberDid });
		},

		// ---- Posts, polls, comments -------------------------------------------------------------------

		/**
		 * Inserts with the group's next `seq`, or updates in place keeping `seq`, `commentCount` and
		 * the poll's votes; votes go when the options change. A post never moves to another group.
		 */
		async putPost(tx: Tx, changes: ChangeCollector, row: PostInput): Promise<void> {
			const [held] = await tx<{ groupDid: string; poll: string }[]>`SELECT group_did, poll FROM social_posts WHERE uri = ${row.uri} FOR UPDATE`;
			if (held) {
				if (held.groupDid !== row.groupDid) throw new Error('A post cannot move to another group.');
				const samePoll = sameOptions(held.poll, row.poll);
				if (!samePoll && (await tx`DELETE FROM social_poll_votes WHERE post_uri = ${row.uri} RETURNING 1`).length > 0) {
					changes.touch({ table: 'poll_vote', groupDid: row.groupDid, postUri: row.uri });
				}
				await tx`UPDATE social_posts SET ${tx(row as never, POST_COLUMNS)} WHERE uri = ${row.uri}`;
				if (!samePoll) await recountPollTally(tx, changes, row.uri);
			} else {
				const seq = await nextPostSeq(tx, changes, row.groupDid);
				if (seq === null) throw new Error('Unknown group.');
				const inserted = await tx`${insertInto(tx, 'post', { ...row, seq, commentCount: 0, pollTally: '' })} ON CONFLICT (uri) DO NOTHING RETURNING uri`;
				// Indexed by another writer since the look above: run again, as an update.
				if (inserted.length === 0) throw new Raced();
				// Its comments may have arrived first.
				await recountComments(tx, changes, row.uri);
				await recountPollTally(tx, changes, row.uri);
			}
			changes.touch({ table: 'post', groupDid: row.groupDid, postUri: row.uri });
		},

		/** An author's edit: the body only, of a post that is still there. `hidden` and the poll stay. */
		async updatePost(tx: Tx, changes: ChangeCollector, uri: string, columns: ContentChanges): Promise<void> {
			const [held] = await tx<{ groupDid: string }[]>`SELECT group_did FROM social_posts WHERE uri = ${uri} FOR UPDATE`;
			if (!held) return;
			await updateRow(tx, 'post', { uri }, contentOnly(columns));
			changes.touch({ table: 'post', groupDid: held.groupDid, postUri: uri });
		},

		/**
		 * Sets, changes or (with `option` null) takes back one person's vote, and recounts the tally.
		 * Refused, in this order: no such post or no poll on it, the post hidden, the poll closed
		 * (by `at` or by the clock), an option the poll does not have.
		 */
		async setPollVote(tx: Tx, changes: ChangeCollector, postUri: string, voterDid: string, option: number | null, at: number): Promise<void> {
			const [post] = await tx<{ groupDid: string; poll: string; hidden: boolean }[]>`
				SELECT group_did, poll, hidden FROM social_posts WHERE uri = ${postUri} FOR UPDATE
			`;
			const poll = post ? parsePoll(post.poll) : null;
			if (!post || !poll) throw new Error('That post has no poll.');
			if (post.hidden) throw new Error('This post has been hidden by the moderators.');
			if (at >= poll.endsAt || now() >= poll.endsAt) throw new Error('This poll has closed.');
			if (option === null) {
				await tx`DELETE FROM social_poll_votes WHERE post_uri = ${postUri} AND voter_did = ${voterDid}`;
			} else {
				if (!Number.isInteger(option) || option < 0 || option >= poll.options.length) throw new Error('That poll has no such option.');
				await upsertRow(tx, 'poll_vote', { postUri, voterDid, groupDid: post.groupDid, option, votedAt: at });
			}
			changes.touch({ table: 'poll_vote', groupDid: post.groupDid, postUri, did: voterDid });
			await recountPollTally(tx, changes, postUri);
		},

		async deletePost(tx: Tx, changes: ChangeCollector, uri: string): Promise<void> {
			await removePost(tx, changes, uri);
		},

		/** Inserts (recounting the post's comments) or updates in place. */
		async putComment(tx: Tx, changes: ChangeCollector, row: CommentRow): Promise<void> {
			const [held] = await tx<{ postUri: string; groupDid: string }[]>`SELECT post_uri, group_did FROM social_comments WHERE uri = ${row.uri} FOR UPDATE`;
			await upsertRow(tx, 'comment', row);
			changes.touch({ table: 'comment', groupDid: row.groupDid, postUri: row.postUri });
			if (!held) {
				await recountComments(tx, changes, row.postUri);
			} else if (held.postUri !== row.postUri) {
				// A malformed record moved it: both posts' counts change.
				changes.touch({ table: 'comment', groupDid: held.groupDid, postUri: held.postUri });
				await recountComments(tx, changes, held.postUri);
				await recountComments(tx, changes, row.postUri);
			}
		},

		/** As `updatePost`, for a comment. */
		async updateComment(tx: Tx, changes: ChangeCollector, uri: string, columns: ContentChanges): Promise<void> {
			const [held] = await tx<{ groupDid: string; postUri: string }[]>`SELECT group_did, post_uri FROM social_comments WHERE uri = ${uri} FOR UPDATE`;
			if (!held) return;
			await updateRow(tx, 'comment', { uri }, contentOnly(columns));
			changes.touch({ table: 'comment', groupDid: held.groupDid, postUri: held.postUri });
		},

		async deleteComment(tx: Tx, changes: ChangeCollector, uri: string): Promise<void> {
			await removeCommentTree(tx, changes, uri);
		},

		/** Hides or restores whichever of a post, a comment or a channel message has this URI. */
		async setHidden(tx: Tx, changes: ChangeCollector, uri: string, hidden: boolean): Promise<void> {
			const [post] = await tx<{ groupDid: string }[]>`UPDATE social_posts SET hidden = ${hidden} WHERE uri = ${uri} RETURNING group_did`;
			if (post) {
				changes.touch({ table: 'post', groupDid: post.groupDid, postUri: uri });
				return;
			}
			const [comment] = await tx<{ groupDid: string; postUri: string }[]>`
				UPDATE social_comments SET hidden = ${hidden} WHERE uri = ${uri} RETURNING group_did, post_uri
			`;
			if (comment) {
				changes.touch({ table: 'comment', groupDid: comment.groupDid, postUri: comment.postUri });
				return;
			}
			const [message] = await tx<{ groupDid: string; channelId: string }[]>`
				UPDATE social_channel_messages SET hidden = ${hidden} WHERE uri = ${uri} RETURNING group_did, channel_id
			`;
			if (message) {
				changes.touch({ table: 'channel_message', groupDid: message.groupDid, channelId: message.channelId });
				return;
			}
			throw new Error('Nothing with that URI is indexed.');
		},

		// ---- Channels ----------------------------------------------------------------------------------

		/** Inserts, or updates keeping `messageSeq` and `lastMessageAt`. */
		async putChannel(tx: Tx, changes: ChangeCollector, row: ChannelInput): Promise<void> {
			const [held] = await tx<{ groupDid: string }[]>`SELECT group_did FROM social_channels WHERE id = ${row.id} FOR UPDATE`;
			await upsertRow(tx, 'channel', { ...row, messageSeq: 0, lastMessageAt: 0 }, { keep: ['messageSeq', 'lastMessageAt'] });
			changes.touch({ table: 'channel', groupDid: row.groupDid, channelId: row.id });
			if (held && held.groupDid !== row.groupDid) changes.touch({ table: 'channel', groupDid: held.groupDid, channelId: row.id });
		},

		/** Only the columns a request changed, of a channel that is still there. */
		async updateChannel(
			tx: Tx,
			changes: ChangeCollector,
			id: string,
			columns: Partial<Pick<ChannelInput, 'name' | 'description' | 'readRoles'>>
		): Promise<void> {
			const [held] = await tx<{ groupDid: string }[]>`SELECT group_did FROM social_channels WHERE id = ${id} FOR UPDATE`;
			if (!held) return;
			const { name, description, readRoles } = columns;
			await updateRow(tx, 'channel', { id }, { ...(name !== undefined ? { name } : {}), ...(description !== undefined ? { description } : {}), ...(readRoles !== undefined ? { readRoles } : {}) });
			changes.touch({ table: 'channel', groupDid: held.groupDid, channelId: id });
		},

		async deleteChannel(tx: Tx, changes: ChangeCollector, channelId: string): Promise<void> {
			await removeChannel(tx, changes, channelId);
		},

		/**
		 * Inserts with the channel's next `seq` (and the channel's group), or updates in place keeping
		 * `seq`. A message never moves to another channel.
		 */
		async putChannelMessage(tx: Tx, changes: ChangeCollector, row: ChannelMessageInput): Promise<void> {
			const [held] = await tx<{ channelId: string }[]>`SELECT channel_id FROM social_channel_messages WHERE uri = ${row.uri} FOR UPDATE`;
			let groupDid = row.groupDid;
			if (held) {
				if (held.channelId !== row.channelId) throw new Error('A message cannot move to another channel.');
				await tx`UPDATE social_channel_messages SET ${tx(row as never, MESSAGE_COLUMNS)} WHERE uri = ${row.uri}`;
			} else {
				const next = await nextChannelSeq(tx, changes, row.channelId, row.createdAt);
				if (!next) throw new Error('Unknown channel.');
				groupDid = next.groupDid;
				const inserted = await tx`
					${insertInto(tx, 'channel_message', { ...row, groupDid, seq: next.seq })} ON CONFLICT (uri) DO NOTHING RETURNING uri
				`;
				if (inserted.length === 0) throw new Raced();
			}
			changes.touch({ table: 'channel_message', groupDid, channelId: row.channelId });
		},

		async deleteChannelMessage(tx: Tx, changes: ChangeCollector, uri: string): Promise<void> {
			const [gone] = await tx<{ groupDid: string; channelId: string }[]>`
				DELETE FROM social_channel_messages WHERE uri = ${uri} RETURNING group_did, channel_id
			`;
			if (gone) changes.touch({ table: 'channel_message', groupDid: gone.groupDid, channelId: gone.channelId });
		},

		// ---- Events, RSVPs, tickets ----------------------------------------------------------------------

		/** Inserts or updates keeping `goingCount`. A share token opens one event only. */
		async putEvent(tx: Tx, changes: ChangeCollector, row: EventInput): Promise<void> {
			const inUse = new Error('That share token is already in use.');
			if (row.shareToken) {
				const [other] = await tx`SELECT 1 FROM social_events WHERE share_token = ${row.shareToken} AND uri <> ${row.uri} LIMIT 1`;
				if (other) throw inUse;
			}
			const [held] = await tx<{ groupDid: string }[]>`SELECT group_did FROM social_events WHERE uri = ${row.uri} FOR UPDATE`;
			try {
				await upsertRow(tx, 'event', { ...row, goingCount: 0 }, { keep: ['goingCount'] });
			} catch (error) {
				// Another event took the token between the look above and this write.
				throw isUniqueViolation(error, 'social_events_share_token_key') ? inUse : error;
			}
			changes.touch({ table: 'event', groupDid: row.groupDid, eventUri: row.uri });
			if (held && held.groupDid !== row.groupDid) changes.touch({ table: 'event', groupDid: held.groupDid, eventUri: row.uri });
			if (!held) await recountGoing(tx, changes, row.uri);
		},

		/** Only the columns a request changed, of an event that is still there, keeping `goingCount`. */
		async updateEvent(tx: Tx, changes: ChangeCollector, uri: string, columns: Partial<Omit<EventInput, 'uri' | 'groupDid'>>): Promise<void> {
			const { goingCount: _g, ...settable } = columns as Partial<EventInput> & { goingCount?: number };
			const inUse = new Error('That share token is already in use.');
			if (settable.shareToken) {
				const [other] = await tx`SELECT 1 FROM social_events WHERE share_token = ${settable.shareToken} AND uri <> ${uri} LIMIT 1`;
				if (other) throw inUse;
			}
			const [held] = await tx<{ groupDid: string }[]>`SELECT group_did FROM social_events WHERE uri = ${uri} FOR UPDATE`;
			if (!held) return;
			try {
				await updateRow(tx, 'event', { uri }, settable);
			} catch (error) {
				throw isUniqueViolation(error, 'social_events_share_token_key') ? inUse : error;
			}
			changes.touch({ table: 'event', groupDid: held.groupDid, eventUri: uri });
		},

		async deleteEvent(tx: Tx, changes: ChangeCollector, uri: string): Promise<void> {
			await removeEvent(tx, changes, uri);
		},

		/**
		 * Sets an RSVP. `going` keeps a ticket the attendee holds (and their check-in) or issues one
		 * with `ticketCode`, which is then required; anything else removes the ticket and the
		 * check-in. Recounts `goingCount`.
		 */
		async setRsvp(tx: Tx, changes: ChangeCollector, input: RsvpInput): Promise<void> {
			const { eventUri, attendeeDid, status } = input;
			if (!(RSVP_STATUSES as readonly string[]).includes(status)) throw new Error('Unknown RSVP status.');
			// Every RSVP to one event waits for the one before it.
			const [event] = await tx<{ capacity: number }[]>`SELECT capacity FROM social_events WHERE uri = ${eventUri} FOR UPDATE`;
			if (!event) throw new Error('Unknown event.');
			const going = status === 'going';
			// Counted here, under the event's lock: a check made before it lets ten at once past a capacity of two.
			if (going && event.capacity > 0) {
				const [n] = await tx<{ others: number }[]>`
					SELECT count(*)::int AS others FROM social_rsvps
					 WHERE event_uri = ${eventUri} AND status = 'going' AND attendee_did <> ${attendeeDid}`;
				const [mine] = await tx<{ status: string }[]>`SELECT status FROM social_rsvps WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid}`;
				if (mine?.status !== 'going' && n!.others >= event.capacity) throw new Error('This event is full.');
			}
			if (going) {
				const [ticket] = await tx`SELECT 1 FROM social_tickets WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid}`;
				if (!ticket) {
					if (!input.ticketCode) throw new Error('A ticket code is required for going.');
					await tx`
						INSERT INTO social_tickets (event_uri, attendee_did, code, issued_at)
						VALUES (${eventUri}, ${attendeeDid}, ${input.ticketCode}, ${now()}::double precision)
					`;
				}
			} else {
				await tx`DELETE FROM social_tickets WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid}`;
			}
			await tx`
				INSERT INTO social_rsvps (event_uri, attendee_did, status, is_guest, updated_at, checked_in_at, checked_in_by)
				VALUES (${eventUri}, ${attendeeDid}, ${status}, ${input.isGuest}, ${input.updatedAt}::double precision, 0, '')
				ON CONFLICT (event_uri, attendee_did) DO UPDATE SET
					status = EXCLUDED.status,
					is_guest = EXCLUDED.is_guest,
					updated_at = EXCLUDED.updated_at,
					checked_in_at = CASE WHEN EXCLUDED.status = 'going' THEN social_rsvps.checked_in_at ELSE 0 END,
					checked_in_by = CASE WHEN EXCLUDED.status = 'going' THEN social_rsvps.checked_in_by ELSE '' END
			`;
			changes.touch({ table: 'rsvp', eventUri, did: attendeeDid }, { table: 'ticket', eventUri, did: attendeeDid });
			await recountGoing(tx, changes, eventUri);
		},

		async deleteRsvp(tx: Tx, changes: ChangeCollector, eventUri: string, attendeeDid: string): Promise<void> {
			// The event first, as every RSVP write takes it (`setRsvp`, `recountGoing`).
			await tx`SELECT 1 FROM social_events WHERE uri = ${eventUri} FOR UPDATE`;
			// The ticket goes with it (foreign key).
			const gone = await tx`DELETE FROM social_rsvps WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid} RETURNING 1`;
			if (gone.length === 0) return;
			changes.touch({ table: 'rsvp', eventUri, did: attendeeDid }, { table: 'ticket', eventUri, did: attendeeDid });
			await recountGoing(tx, changes, eventUri);
		},

		/** Marks a `going` ticket holder checked in. A repeat keeps the first time. */
		async checkIn(tx: Tx, changes: ChangeCollector, eventUri: string, attendeeDid: string, byDid: string, at: number): Promise<void> {
			const [rsvp] = await tx<{ status: string; checkedInAt: number }[]>`
				SELECT status, checked_in_at FROM social_rsvps WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid} FOR UPDATE
			`;
			const [ticket] = await tx`SELECT 1 FROM social_tickets WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid}`;
			if (!rsvp || rsvp.status !== 'going' || !ticket) throw new Error('This person has no ticket for the event.');
			if (rsvp.checkedInAt > 0) return;
			await tx`
				UPDATE social_rsvps SET checked_in_at = ${at}::double precision, checked_in_by = ${byDid}
				 WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid}
			`;
			changes.touch({ table: 'rsvp', eventUri, did: attendeeDid });
		},

		async undoCheckIn(tx: Tx, changes: ChangeCollector, eventUri: string, attendeeDid: string): Promise<void> {
			const undone = await tx`
				UPDATE social_rsvps SET checked_in_at = 0, checked_in_by = ''
				 WHERE event_uri = ${eventUri} AND attendee_did = ${attendeeDid} AND checked_in_at > 0
				RETURNING 1
			`;
			if (undone.length > 0) changes.touch({ table: 'rsvp', eventUri, did: attendeeDid });
		},

		// ---- Media, notifications, settings -------------------------------------------------------------

		async putMedia(tx: Tx, _changes: ChangeCollector, row: MediaRow): Promise<Outcome> {
			await upsertRow(tx, 'media', row);
			return { slices: [{ table: 'media', where: { id: row.id } }] };
		},

		async deleteMedia(tx: Tx, _changes: ChangeCollector, id: string): Promise<Outcome> {
			await tx`DELETE FROM social_media WHERE id = ${id}`;
			return { slices: [{ table: 'media', where: { id } }] };
		},

		/** Stores each notification as its recipient's settings say (`addNotification`). */
		async notify(tx: Tx, changes: ChangeCollector, items: readonly NotificationInput[]): Promise<Outcome> {
			const pushes: NotificationRow[] = [];
			for (const item of items) {
				const stored = await addNotification(tx, changes, item);
				if (stored?.push) pushes.push(stored.row);
			}
			return { pushes };
		},

		/** Stores a setting, or deletes it when `settings` is empty (the defaults). */
		async setNotifySetting(tx: Tx, changes: ChangeCollector, did: string, scope: NotifyScope, target: string, settings: string, at: number): Promise<void> {
			if (!settings) {
				const gone = await tx`DELETE FROM social_notify_settings WHERE did = ${did} AND scope = ${scope} AND target = ${target} RETURNING 1`;
				if (gone.length > 0) changes.touch({ table: 'notify_setting', did });
				return;
			}
			await upsertRow(tx, 'notify_setting', { did, scope, target, settings, updatedAt: at });
			changes.touch({ table: 'notify_setting', did });
		}
	};
}

export type Writes = ReturnType<typeof createWrites>;
