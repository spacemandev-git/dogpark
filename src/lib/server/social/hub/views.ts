/**
 * The 28 live views of `@dogpark/index` contract.ts, as SQL: each a function of the viewer
 * and the view's (already checked) arguments, answering exactly the rows that person may see, in a
 * fixed order (so the hub can tell whether a set changed by comparing its encoding). Access is
 * composed from `../db/access.ts`; rows are mapped with `../db/rows.ts`. A thing the viewer cannot
 * read answers an empty set, never an error.
 *
 * Each run also answers a `scope`: the groups (or chats) whose changes can alter this result even
 * though the view's dependencies in `VIEW_DEPENDENCIES` say "any" (`group: {}` and the like). The
 * hub uses it to skip re-running a subscription for a change to a group the viewer has nothing to
 * do with (`affects` below). Each scope is sound: anything that could bring a new group into it
 * is itself a change the view always re-runs for (the viewer's own membership, RSVP or chat
 * membership), so the scope is renewed before it could be wrong.
 *
 * Listing views (`LISTING_VIEWS`) also take a lens: the groups listed in the community whose app
 * the stream was opened from (its own and the outside groups this person added there). The lens
 * only ever narrows, as one more `AND` after the access rules; it never decides who may read
 * anything, so a wrong lens can hide a row but never show one.
 *
 * Paged views (`home_posts`, `group_posts`, `channel_messages`, `chat_messages`) walk the
 * container's `(container, seq)` index from the newest down and keep the first `limit` rows the
 * viewer may see, however many hidden ones they pass, as the earlier implementation did.
 */

import type postgres from 'postgres';
import { viewLimit, VIEW_LIMIT_MAX, type UserRow, type ViewArgs, type ViewName } from '@dogpark/index';
import type { Db } from '../../db/client.ts';
import {
	canReadChannelSql,
	canReadGroupSql,
	hasPowerSql,
	isEventAdminSql,
	isMemberSql,
	mayReceiveSql,
	mightAffect,
	mightAffectUsers,
	openGroupSql,
	select,
	toChannelMessageRow,
	toChannelReadRow,
	toChannelRow,
	toChatKeyRow,
	toChatMemberRow,
	toChatMessageRow,
	toChatRow,
	toCommentRow,
	toEventRow,
	toGroupInviteRow,
	toGroupRow,
	toJoinRequestRow,
	toMembershipRow,
	toNotificationRow,
	toNotifySettingRow,
	toPollVoteRow,
	toPostRow,
	toRoleRow,
	toRsvpRow,
	toTicketRow,
	toUserPrivateRow,
	toUserRow,
	visibleToSql,
	type Change
} from '../db/index.ts';

export interface ViewResult {
	rows: unknown[];
	/** Group DIDs or chat IDs a "any group" change must name to affect this result; null for no narrowing. */
	scope: ReadonlySet<string> | null;
}

/** The groups a stream's community lists, or null where nothing narrows (a hub built without communities). */
export type Lens = readonly string[] | null;

type Impl<V extends ViewName> = (db: Db, me: string, args: ViewArgs<V>, lens: Lens) => Promise<ViewResult>;

/** Views that list across groups, and so list only what the stream's community shows. */
export const LISTING_VIEWS: ReadonlySet<ViewName> = new Set<ViewName>([
	'my_groups',
	'my_invites',
	'my_join_requests',
	'home_posts',
	'my_channels',
	'my_events',
	'my_notifications'
]);

/** `column` is a group the lens lists; always true without a lens. */
const inLens = (db: Db, column: postgres.Fragment, lens: Lens): postgres.Fragment =>
	lens === null ? db`TRUE` : db`${column} = ANY (${lens as string[]}::text[])`;

const plain = (rows: unknown[]): ViewResult => ({ rows, scope: null });
const scoped = (rows: unknown[], scope: Iterable<string>): ViewResult => ({ rows, scope: new Set(scope) });

async function memberGroups(db: Db, me: string): Promise<string[]> {
	const rows = await db<{ groupDid: string }[]>`SELECT group_did FROM social_memberships WHERE member_did = ${me}`;
	return rows.map((r) => r.groupDid);
}

/** Newest `n` posts of the group expression `groupDid` that `me` may see, walking past hidden ones. */
function newestPostsSql(db: Db, groupDid: postgres.Fragment, me: string, n: number): postgres.Fragment {
	return db`
		SELECT * FROM social_posts p0
		 WHERE p0.group_did = ${groupDid} AND ${visibleToSql(db, 'p0', me)}
		 ORDER BY p0.seq DESC LIMIT ${n}`;
}

/** A post's group, and whether `me` may see the post (its group is readable, and it is not hidden from them). */
async function postAccess(db: Db, postUri: string, me: string): Promise<{ groupDid: string; ok: boolean; row: postgres.Row } | null> {
	const [p] = await db`
		SELECT ${select(db, 'post', 'p')}, (${canReadGroupSql(db, db`p.group_did`, me)} AND ${visibleToSql(db, 'p', me)}) AS sx_ok
		  FROM social_posts p WHERE p.uri = ${postUri}`;
	return p ? { groupDid: p.groupDid as string, ok: p.sxOk === true, row: p } : null;
}

const VIEWS: { readonly [V in ViewName]: Impl<V> } = {
	// ---- Me -------------------------------------------------------------------------------------
	my_profile: async (db, me) => plain((await db`SELECT ${select(db, 'user_private')} FROM social_user_private WHERE did = ${me}`).map(toUserPrivateRow)),

	my_memberships: async (db, me) =>
		plain((await db`SELECT ${select(db, 'membership')} FROM social_memberships WHERE member_did = ${me} ORDER BY group_did`).map(toMembershipRow)),

	my_groups: async (db, me, _args, lens) => {
		const rows = (
			await db`
				SELECT ${select(db, 'group', 'g')} FROM social_memberships m JOIN social_groups g ON g.did = m.group_did
				 WHERE m.member_did = ${me} AND ${inLens(db, db`g.did`, lens)} ORDER BY g.did`
		).map(toGroupRow);
		// Scoped by the memberships, not by the groups found: a membership can be indexed before
		// its group, and that group's arrival must re-run this view.
		return scoped(rows, await memberGroups(db, me));
	},

	my_invites: async (db, me, _args, lens) =>
		plain(
			(
				await db`SELECT ${select(db, 'group_invite')} FROM social_group_invites
				 WHERE member_did = ${me} AND ${inLens(db, db`group_did`, lens)} ORDER BY group_did`
			).map(toGroupInviteRow)
		),

	my_join_requests: async (db, me, _args, lens) =>
		plain(
			(
				await db`SELECT ${select(db, 'join_request')} FROM social_join_requests
				 WHERE member_did = ${me} AND ${inLens(db, db`group_did`, lens)} ORDER BY group_did`
			).map(toJoinRequestRow)
		),

	// ---- One group ----------------------------------------------------------------------------
	// Also shown to someone invited or waiting to join, so an unlisted private group can still
	// render its invite or pending request.
	group_by_did: async (db, me, [groupDid]) =>
		plain(
			(
				await db`
					SELECT ${select(db, 'group', 'g')} FROM social_groups g
					 WHERE g.did = ${groupDid} AND ${openGroupSql(db, groupDid)}
					   AND (g.listed OR ${canReadGroupSql(db, groupDid, me)}
					        OR EXISTS (SELECT 1 FROM social_group_invites i WHERE i.group_did = g.did AND i.member_did = ${me})
					        OR EXISTS (SELECT 1 FROM social_join_requests j WHERE j.group_did = g.did AND j.member_did = ${me}))`
			).map(toGroupRow)
		),

	group_roles: async (db, me, [groupDid]) =>
		plain(
			(
				await db`SELECT ${select(db, 'role')} FROM social_roles WHERE group_did = ${groupDid} AND ${canReadGroupSql(db, groupDid, me)} ORDER BY role_id`
			).map(toRoleRow)
		),

	// The head of the member list, in its order (`0180_social_member_lists.sql` keeps rank and
	// name, and an index walks them), so a run reads `limit` rows however large the group is.
	group_members: async (db, me, [groupDid, limit]) => {
		const n = viewLimit(limit);
		const rows = await db`
			SELECT ${select(db, 'membership', 'm')} FROM (
				(SELECT * FROM social_memberships WHERE group_did = ${groupDid} AND rank < 9 ORDER BY rank, sort_name, member_did COLLATE "C" LIMIT ${n})
				UNION
				SELECT * FROM social_memberships WHERE group_did = ${groupDid} AND member_did = ${me}
			) m
			 WHERE ${canReadGroupSql(db, groupDid, me)}
			 ORDER BY m.member_did`;
		return plain(rows.map(toMembershipRow));
	},

	group_join_requests: async (db, me, [groupDid]) =>
		plain(
			(
				await db`
					SELECT ${select(db, 'join_request')} FROM social_join_requests
					 WHERE group_did = ${groupDid} AND ${hasPowerSql(db, groupDid, me, 'manageMembers')} ORDER BY member_did`
			).map(toJoinRequestRow)
		),

	group_invites: async (db, me, [groupDid]) =>
		plain(
			(
				await db`
					SELECT ${select(db, 'group_invite')} FROM social_group_invites
					 WHERE group_did = ${groupDid} AND ${hasPowerSql(db, groupDid, me, 'manageMembers')} ORDER BY member_did`
			).map(toGroupInviteRow)
		),

	// ---- Posts and comments ---------------------------------------------------------------------
	home_posts: async (db, me, [perGroup], lens) => {
		const groups = await memberGroups(db, me);
		const n = viewLimit(perGroup);
		if (n === 0 || groups.length === 0) return scoped([], groups);
		const rows = await db`
			SELECT ${select(db, 'post', 'p')} FROM social_memberships m
			 CROSS JOIN LATERAL (${newestPostsSql(db, db`m.group_did`, me, n)}) p
			 WHERE m.member_did = ${me} AND ${inLens(db, db`m.group_did`, lens)} AND ${openGroupSql(db, db`m.group_did`)}
			 ORDER BY p.group_did, p.seq`;
		return scoped(rows.map(toPostRow), groups);
	},

	group_posts: async (db, me, [groupDid, limit]) => {
		const n = viewLimit(limit);
		if (n === 0) return plain([]);
		const rows = await db`
			SELECT ${select(db, 'post', 'p')} FROM (${newestPostsSql(db, db`${groupDid}`, me, n)}) p
			 WHERE ${canReadGroupSql(db, groupDid, me)}
			 ORDER BY p.seq`;
		return plain(rows.map(toPostRow));
	},

	post_by_uri: async (db, me, [postUri]) => {
		const post = await postAccess(db, postUri, me);
		if (!post) return scoped([], []);
		return scoped(post.ok ? [toPostRow(post.row)] : [], [post.groupDid]);
	},

	// The whole thread of a post the viewer may see; hidden comments by the post's group's rule.
	post_comments: async (db, me, [postUri]) => {
		const post = await postAccess(db, postUri, me);
		if (!post) return scoped([], []);
		if (!post.ok) return scoped([], [post.groupDid]);
		const rows = await db`
			SELECT ${select(db, 'comment', 'c')} FROM social_comments c
			 WHERE c.post_uri = ${postUri}
			   AND (NOT c.hidden OR c.author_did = ${me} OR ${hasPowerSql(db, post.groupDid, me, 'moderate')})
			 ORDER BY c.uri`;
		return scoped(rows.map(toCommentRow), [post.groupDid]);
	},

	// Newest first, in groups the viewer can still read.
	my_poll_votes: async (db, me) => {
		const groups = await db<{ groupDid: string }[]>`SELECT DISTINCT group_did FROM social_poll_votes WHERE voter_did = ${me}`;
		const rows = await db`
			SELECT ${select(db, 'poll_vote', 'v')} FROM social_poll_votes v
			 WHERE v.voter_did = ${me} AND ${canReadGroupSql(db, db`v.group_did`, me)}
			 ORDER BY v.voted_at DESC, v.post_uri LIMIT ${VIEW_LIMIT_MAX}`;
		return scoped(rows.map(toPollVoteRow), groups.map((g) => g.groupDid));
	},

	// ---- Channels -----------------------------------------------------------------------------
	my_channels: async (db, me, _args, lens) => {
		const groups = await memberGroups(db, me);
		const rows =
			groups.length === 0
				? []
				: await db`
					SELECT ${select(db, 'channel', 'c')} FROM social_channels c
					 WHERE c.group_did = ANY (${groups}::text[]) AND ${inLens(db, db`c.group_did`, lens)} AND ${canReadChannelSql(db, 'c', me)}
					 ORDER BY c.id`;
		return scoped(rows.map(toChannelRow), groups);
	},

	channel_messages: async (db, me, [channelId, limit]) => {
		const [ch] = await db<{ groupDid: string; ok: boolean }[]>`
			SELECT c.group_did, ${canReadChannelSql(db, 'c', me)} AS ok FROM social_channels c WHERE c.id = ${channelId}`;
		if (!ch) return scoped([], []);
		const n = viewLimit(limit);
		if (!ch.ok || n === 0) return scoped([], [ch.groupDid]);
		const rows = await db`
			SELECT ${select(db, 'channel_message', 'x')} FROM (
				SELECT * FROM social_channel_messages x0
				 WHERE x0.channel_id = ${channelId}
				   AND (NOT x0.hidden OR x0.author_did = ${me} OR ${hasPowerSql(db, ch.groupDid, me, 'moderate')})
				 ORDER BY x0.seq DESC LIMIT ${n}
			) x ORDER BY x.seq`;
		return scoped(rows.map(toChannelMessageRow), [ch.groupDid]);
	},

	my_channel_reads: async (db, me) =>
		plain((await db`SELECT ${select(db, 'channel_read')} FROM social_channel_reads WHERE member_did = ${me} ORDER BY channel_id`).map(toChannelReadRow)),

	// ---- Events -------------------------------------------------------------------------------
	// Events of my groups, and events I answered as a guest, whose share link I never get.
	my_events: async (db, me, _args, lens) => {
		const groups = await memberGroups(db, me);
		const raw = await db`
			SELECT ${select(db, 'event', 'e')}, (e.group_did = ANY (${groups}::text[])) AS sx_member FROM social_events e
			 WHERE (e.group_did = ANY (${groups}::text[])
			        OR e.uri IN (SELECT r.event_uri FROM social_rsvps r WHERE r.attendee_did = ${me}))
			   AND ${inLens(db, db`e.group_did`, lens)} AND ${openGroupSql(db, db`e.group_did`)}
			 ORDER BY e.uri`;
		const rows = raw.map((r) => {
			const row = toEventRow(r);
			return r.sxMember === true ? row : { ...row, shareToken: '' };
		});
		return scoped(rows, [...groups, ...rows.map((e) => e.groupDid)]);
	},

	// Event admins get every RSVP. Other members, and guests who are coming, get the `going` and
	// `interested` ones when the event shows attendees: a guest is coming when going, or interested
	// in an event that needs no approval (interest needs none), never while asking or once refused.
	// Who checked in, and when, is the admins' alone; everyone gets their own row whole.
	event_rsvps: async (db, me, [eventUri]) => {
		const [ev] = await db<{ groupDid: string; showAttendees: boolean; admin: boolean; member: boolean; answered: boolean; open: boolean }[]>`
			SELECT e.group_did, e.show_attendees, ${openGroupSql(db, db`e.group_did`)} AS open,
			       ${isEventAdminSql(db, 'e', me)} AS admin,
			       ${isMemberSql(db, db`e.group_did`, me)} AS member,
			       EXISTS (SELECT 1 FROM social_rsvps r WHERE r.event_uri = e.uri AND r.attendee_did = ${me}
			                  AND (r.status = 'going' OR (r.status = 'interested' AND NOT e.requires_approval))) AS answered
			  FROM social_events e WHERE e.uri = ${eventUri}`;
		if (!ev) return scoped([], []);
		// A closed group's events show nobody anything, guests included.
		if (!ev.open) return scoped([], [ev.groupDid]);
		const list = ev.showAttendees && (ev.member || ev.answered);
		const rows = await db`
			SELECT ${select(db, 'rsvp', 'r')} FROM social_rsvps r
			 WHERE r.event_uri = ${eventUri}
			   AND (${ev.admin} OR r.attendee_did = ${me} OR (${list} AND r.status IN ('going', 'interested')))
			 ORDER BY r.attendee_did`;
		const mapped = rows.map(toRsvpRow).map((r) => (ev.admin || r.attendeeDid === me ? r : { ...r, checkedInAt: 0, checkedInBy: '' }));
		return scoped(mapped, [ev.groupDid]);
	},

	my_rsvps: async (db, me) =>
		plain((await db`SELECT ${select(db, 'rsvp')} FROM social_rsvps WHERE attendee_did = ${me} ORDER BY event_uri`).map(toRsvpRow)),

	my_tickets: async (db, me) =>
		plain((await db`SELECT ${select(db, 'ticket')} FROM social_tickets WHERE attendee_did = ${me} ORDER BY event_uri`).map(toTicketRow)),

	// ---- Notifications ---------------------------------------------------------------------------
	// A notification about a group shows in the apps that list the group; one about a chat, everywhere.
	// Only while the person may still read what it is about (`mayReceiveSql`): someone removed from a
	// group no longer reads what they were told of it. Scoped by every group they hold notices of,
	// shown or not, since a group or channel opening again brings its notices back.
	my_notifications: async (db, me, [limit], lens) => {
		const n = viewLimit(limit);
		if (n === 0) return plain([]);
		const rows = await db`SELECT ${select(db, 'notification', 'nx')} FROM social_notifications nx
			 WHERE nx.recipient_did = ${me} AND (nx.group_did = '' OR ${inLens(db, db`nx.group_did`, lens)})
			   AND ${mayReceiveSql(db, { kind: db`nx.kind`, groupDid: db`nx.group_did`, subjectUri: db`nx.subject_uri` }, me)}
			 ORDER BY nx.id DESC LIMIT ${n}`;
		const groups = await db<{ groupDid: string }[]>`
			SELECT DISTINCT group_did FROM social_notifications WHERE recipient_did = ${me} AND group_did <> ''`;
		return scoped(rows.map(toNotificationRow), groups.map((g) => g.groupDid));
	},

	my_notify_settings: async (db, me) =>
		plain((await db`SELECT ${select(db, 'notify_setting')} FROM social_notify_settings WHERE did = ${me} ORDER BY scope, target`).map(toNotifySettingRow)),

	// ---- Chats --------------------------------------------------------------------------------
	my_chats: async (db, me) => {
		const rows = (
			await db`
				SELECT ${select(db, 'chat', 'c')} FROM social_chat_members m JOIN social_chats c ON c.id = m.chat_id
				 WHERE m.member_did = ${me} ORDER BY c.id`
		).map(toChatRow);
		return scoped(rows, rows.map((c) => c.id));
	},

	// How far someone else has read, and whether they muted the chat, are theirs alone.
	my_chat_members: async (db, me) => {
		const rows = (
			await db`
				SELECT ${select(db, 'chat_member', 'x')} FROM social_chat_members x
				 WHERE x.chat_id IN (SELECT m.chat_id FROM social_chat_members m WHERE m.member_did = ${me})
				 ORDER BY x.chat_id, x.member_did`
		)
			.map(toChatMemberRow)
			.map((m) => (m.memberDid === me ? m : { ...m, lastReadSeq: 0, muted: false }));
		return scoped(rows, rows.map((m) => m.chatId));
	},

	// Every key sealed to me; a key outlives nobody's membership (removing a member removes theirs).
	my_chat_keys: async (db, me) =>
		plain((await db`SELECT ${select(db, 'chat_key')} FROM social_chat_keys WHERE recipient_did = ${me} ORDER BY chat_id, epoch`).map(toChatKeyRow)),

	// Never at or below the member's `joinedSeq`: what came before they joined was never theirs.
	chat_messages: async (db, me, [chatId, limit]) => {
		const n = viewLimit(limit);
		if (n === 0) return plain([]);
		const rows = await db`
			SELECT ${select(db, 'chat_message', 'x')} FROM social_chat_members m
			 CROSS JOIN LATERAL (
				SELECT * FROM social_chat_messages x0
				 WHERE x0.chat_id = m.chat_id AND x0.seq > m.joined_seq
				 ORDER BY x0.seq DESC LIMIT ${n}
			 ) x
			 WHERE m.chat_id = ${chatId} AND m.member_did = ${me}
			 ORDER BY x.seq`;
		return plain(rows.map(toChatMessageRow));
	}
};

/**
 * Runs one view for one person. `args` must have passed `viewArgs`; `lens` is the groups the
 * stream's community lists to them (null: no narrowing), read by the views in `LISTING_VIEWS` alone.
 */
export function runView<V extends ViewName>(db: Db, view: V, args: ViewArgs<V>, me: string, lens: Lens = null): Promise<ViewResult> {
	return (VIEWS[view] as Impl<V>)(db, me, args, lens);
}

/** The public user rows of the given people (`subscribeUsers`). */
export async function runUsers(db: Db, dids: readonly string[]): Promise<ViewResult> {
	if (dids.length === 0) return plain([]);
	const rows = await db`SELECT ${select(db, 'user')} FROM social_users WHERE did = ANY (${dids as string[]}::text[]) ORDER BY did`;
	return plain(rows.map((r) => toUserRow(r) satisfies UserRow));
}

// ---- Which changes a subscription must re-run for -------------------------------------------

/** For each view, the tables whose "any group" changes are narrowed by the result's scope of groups. */
const GROUP_SCOPED: { readonly [V in ViewName]?: ReadonlySet<Change['table']> } = {
	my_groups: new Set(['group']),
	home_posts: new Set(['post', 'group', 'role']),
	post_by_uri: new Set(['group', 'role']),
	post_comments: new Set(['group', 'role']),
	my_poll_votes: new Set(['group']),
	my_channels: new Set(['channel']),
	channel_messages: new Set(['role']),
	my_events: new Set(['event']),
	event_rsvps: new Set(['role']),
	my_notifications: new Set(['group', 'channel'])
};

/**
 * Whether `change` might alter what a subscription of `view(args)` last answered `me`, given that
 * answer's scope: `mightAffect`, narrowed by the groups or chats the answer depends on.
 */
export function affects(
	change: Change,
	view: ViewName,
	args: readonly unknown[],
	me: string,
	scope: ReadonlySet<string> | null,
	community: string | null = null
): boolean {
	// The lens moved: what this community lists to everyone, or to this one person.
	if (change.table === 'community') {
		return LISTING_VIEWS.has(view) && change.communityId === community && (change.did === undefined || change.did === me);
	}
	if (!mightAffect(change, view, args as never, me)) return false;
	if (!scope) return true;
	const groupTables = GROUP_SCOPED[view];
	if (groupTables?.has(change.table) && 'groupDid' in change) return scope.has(change.groupDid);
	if (view === 'my_chats' && change.table === 'chat') return scope.has(change.chatId);
	if (view === 'my_chat_members' && change.table === 'chat_member') {
		// My own membership changing always counts: it is how a chat enters the scope.
		if (change.did === undefined || change.did === me) return true;
		return scope.has(change.chatId);
	}
	return true;
}

export { mightAffectUsers };
