/**
 * Removing a thing and everything indexed under it. Some of that the database does (foreign keys
 * with ON DELETE CASCADE, where no valid order of writes can leave a child without its parent) and
 * some must be done by hand (where the reconciler may index a child before its parent, so there is
 * no foreign key). Which is which is a property of the schema, so it is written here once:
 *
 * | Removing  | The database removes                         | Removed here by hand                                       |
 * | --------- | -------------------------------------------- | ---------------------------------------------------------- |
 * | a group   | its posts, and their poll votes              | roles, memberships, invites, join requests, comments,      |
 * |           |                                              | channels (with messages and read markers), events (with    |
 * |           |                                              | RSVPs and tickets)                                         |
 * | a post    | its poll votes                               | its comments                                               |
 * | a channel | its messages and read markers                | nothing                                                    |
 * | an event  | its RSVPs, and their tickets                 | nothing                                                    |
 * | an RSVP   | its ticket                                   | nothing                                                    |
 * | a chat    | its members, keys, messages, sends, DM index | nothing                                                    |
 * | a chat member | every key sealed to them in that chat    | nothing                                                    |
 *
 * Media rows are never removed here: files outlive index rows, and only the routes delete them.
 * Each function touches the changes a hub needs, including for rows the database removed.
 * Counters on rows that stay (a post's comment count, an event's going count, a group's member
 * count) are the caller's to recount, except where noted.
 */

import type { Db } from '../../db/client.ts';
import type { ChangeCollector } from './changes.ts';
import { recountComments } from './counters.ts';

/** Removes a group and everything indexed under it. Returns whether the group was indexed. */
export async function removeGroup(db: Db, changes: ChangeCollector, groupDid: string): Promise<boolean> {
	const gone = await db`DELETE FROM social_groups WHERE did = ${groupDid} RETURNING did`;
	changes.touch(
		{ table: 'group', groupDid },
		{ table: 'role', groupDid },
		// Posts went with the group, and their votes with them.
		{ table: 'post', groupDid },
		{ table: 'poll_vote', groupDid },
		{ table: 'comment', groupDid }
	);
	// Memberships before roles: removing a role re-ranks the members still holding it (0180).
	for (const r of await db<{ memberDid: string }[]>`DELETE FROM social_memberships WHERE group_did = ${groupDid} RETURNING member_did`) {
		changes.touch({ table: 'membership', groupDid, did: r.memberDid });
	}
	await db`DELETE FROM social_roles WHERE group_did = ${groupDid}`;
	for (const r of await db<{ memberDid: string }[]>`DELETE FROM social_group_invites WHERE group_did = ${groupDid} RETURNING member_did`) {
		changes.touch({ table: 'group_invite', groupDid, did: r.memberDid });
	}
	for (const r of await db<{ memberDid: string }[]>`DELETE FROM social_join_requests WHERE group_did = ${groupDid} RETURNING member_did`) {
		changes.touch({ table: 'join_request', groupDid, did: r.memberDid });
	}
	// Posts may be gone, but comments that arrived without their post are not.
	await db`DELETE FROM social_comments WHERE group_did = ${groupDid}`;
	for (const c of await db<{ id: string }[]>`DELETE FROM social_channels WHERE group_did = ${groupDid} RETURNING id`) {
		touchChannelRemoved(changes, groupDid, c.id);
	}
	for (const e of await db<{ uri: string }[]>`DELETE FROM social_events WHERE group_did = ${groupDid} RETURNING uri`) {
		touchEventRemoved(changes, groupDid, e.uri);
	}
	return gone.length > 0;
}

/**
 * Removes a post, its comments and its poll's votes. Returns the post's group, or null when the
 * post was not indexed (its comments, if any arrived alone, are removed all the same).
 */
export async function removePost(db: Db, changes: ChangeCollector, postUri: string): Promise<string | null> {
	const [post] = await db<{ groupDid: string }[]>`DELETE FROM social_posts WHERE uri = ${postUri} RETURNING group_did`;
	const comments = await db<{ groupDid: string }[]>`DELETE FROM social_comments WHERE post_uri = ${postUri} RETURNING group_did`;
	const groupDid = post?.groupDid ?? comments[0]?.groupDid;
	if (groupDid !== undefined) {
		changes.touch(
			{ table: 'post', groupDid, postUri },
			{ table: 'comment', groupDid, postUri },
			{ table: 'poll_vote', groupDid, postUri }
		);
	}
	return post?.groupDid ?? null;
}

/**
 * Removes a comment and every reply under it, however deep, then recounts the post's
 * `commentCount`. Returns how many comments went. A reply chain that loops back on itself (a
 * malformed record) is walked once.
 */
export async function removeCommentTree(db: Db, changes: ChangeCollector, commentUri: string): Promise<number> {
	const removed = await db<{ postUri: string; groupDid: string }[]>`
		WITH RECURSIVE tree (uri) AS (
			SELECT uri FROM social_comments WHERE uri = ${commentUri}
			UNION
			SELECT c.uri FROM social_comments c JOIN tree t ON c.parent_uri = t.uri
		)
		DELETE FROM social_comments WHERE uri IN (SELECT uri FROM tree)
		RETURNING post_uri, group_did
	`;
	const posts = new Map<string, string>();
	for (const r of removed) posts.set(r.postUri, r.groupDid);
	for (const [postUri, groupDid] of posts) {
		changes.touch({ table: 'comment', groupDid, postUri });
		await recountComments(db, changes, postUri);
	}
	return removed.length;
}

function touchChannelRemoved(changes: ChangeCollector, groupDid: string, channelId: string): void {
	changes.touch(
		{ table: 'channel', groupDid, channelId },
		{ table: 'channel_message', groupDid, channelId },
		{ table: 'channel_read', channelId }
	);
}

/** Removes a channel, its messages and its read markers. Returns whether it was indexed. */
export async function removeChannel(db: Db, changes: ChangeCollector, channelId: string): Promise<boolean> {
	const [gone] = await db<{ groupDid: string }[]>`DELETE FROM social_channels WHERE id = ${channelId} RETURNING group_did`;
	if (!gone) return false;
	touchChannelRemoved(changes, gone.groupDid, channelId);
	return true;
}

function touchEventRemoved(changes: ChangeCollector, groupDid: string, eventUri: string): void {
	changes.touch({ table: 'event', groupDid, eventUri }, { table: 'rsvp', eventUri }, { table: 'ticket', eventUri });
}

/** Removes an event, its RSVPs and its tickets. Returns whether it was indexed. */
export async function removeEvent(db: Db, changes: ChangeCollector, eventUri: string): Promise<boolean> {
	const [gone] = await db<{ groupDid: string }[]>`DELETE FROM social_events WHERE uri = ${eventUri} RETURNING group_did`;
	if (!gone) return false;
	touchEventRemoved(changes, gone.groupDid, eventUri);
	return true;
}

/**
 * Takes someone out of a chat: their member row, and with it (by foreign key) every key sealed to
 * them in that chat, so the views stop serving them both messages and keys. Moving the epoch on,
 * handing on ownership and removing an emptied chat are the caller's. Returns whether they were in it.
 */
export async function removeChatMember(db: Db, changes: ChangeCollector, chatId: string, memberDid: string): Promise<boolean> {
	const gone = await db`DELETE FROM social_chat_members WHERE chat_id = ${chatId} AND member_did = ${memberDid} RETURNING member_did`;
	if (gone.length === 0) return false;
	changes.touch({ table: 'chat_member', chatId, did: memberDid }, { table: 'chat_key', chatId, did: memberDid });
	return true;
}

/** Removes a chat and everything in it (members, keys, messages, send records, its DM index row). */
export async function removeChat(db: Db, changes: ChangeCollector, chatId: string): Promise<boolean> {
	// Members first, by name, so each one's views hear of it; their keys go with them.
	for (const m of await db<{ memberDid: string }[]>`DELETE FROM social_chat_members WHERE chat_id = ${chatId} RETURNING member_did`) {
		changes.touch({ table: 'chat_member', chatId, did: m.memberDid }, { table: 'chat_key', chatId, did: m.memberDid });
	}
	const gone = await db`DELETE FROM social_chats WHERE id = ${chatId} RETURNING id`;
	changes.touch({ table: 'chat', chatId }, { table: 'chat_message', chatId }, { table: 'chat_key', chatId });
	return gone.length > 0;
}
