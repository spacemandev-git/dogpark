/**
 * The views against a real Postgres, by audience: what a member, a non-member, a moderator, an
 * invited or waiting person, a guest, an event host and a person in another community's app get;
 * hidden rows; role-limited channels; paging that walks past hidden rows to the limit; argument
 * checks; and the narrowing of which changes re-run a view. Views that only hand a person their own
 * rows are left to `differential.test.ts`, which checks every view for every person.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { VIEW_LIMIT_MAX, type ViewArgs, type ViewName } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { BadArgs, userDids, viewArgs } from './args.ts';
import { affects, runUsers, runView } from './views.ts';

let t: TestDb;

const PRIV = 'did:plc:priv';
const PUB = 'did:plc:pub';
const UNL = 'did:plc:unlisted';
const MEM = 'did:plc:mem';
const MOD = 'did:plc:mod';
const ADM = 'did:plc:adm';
const VIP = 'did:plc:vip';
const OUT = 'did:plc:out';
const INV = 'did:plc:inv';
const WAIT = 'did:plc:wait';
const GUEST = 'did:plc:guest';
const HOST = 'did:plc:host';

const post = (g: string, n: number) => `at:space/${g}/space.dogpark.post/p${n}`;
const E1 = `at:space/${PRIV}/space.dogpark.event/e1`;
const E2 = `at:space/${PRIV}/space.dogpark.event/e2`;

beforeAll(async () => {
	t = await createTestDb('social_hub_views');
	const sql = t.sql;
	await sql`INSERT INTO social_users (did, handle, e2ee_public_key) VALUES (${MEM}, 'mem.test', 'pk'), (${OUT}, 'out.test', '')`;
	await sql`INSERT INTO social_user_private (did, onboarded) VALUES (${MEM}, true), (${OUT}, false)`;
	await sql`INSERT INTO social_groups (did, handle, visibility, listed, post_seq) VALUES
		(${PRIV}, 'priv', 'private', false, 6), (${PUB}, 'pub', 'public', true, 2), (${UNL}, 'unl', 'private', false, 0)`;
	await sql`INSERT INTO social_roles (group_did, role_id, powers) VALUES
		(${PRIV}, 'member', '[]'), (${PRIV}, 'mods', '["moderate"]'), (${PRIV}, 'admins', '["manageMembers","manageEvents"]'), (${PRIV}, 'vip', '[]'),
		(${PUB}, 'member', '[]')`;
	await sql`INSERT INTO social_memberships (group_did, member_did, roles, joined_at) VALUES
		(${PRIV}, ${MEM}, '["member"]', 1), (${PRIV}, ${MOD}, '["member","mods"]', 2), (${PRIV}, ${ADM}, '["admins"]', 3), (${PRIV}, ${VIP}, '["vip"]', 4),
		(${PUB}, ${MEM}, '["member"]', 5)`;
	await sql`INSERT INTO social_group_invites (group_did, member_did, invited_by) VALUES (${UNL}, ${INV}, ${ADM}), (${PRIV}, ${INV}, ${ADM})`;
	await sql`INSERT INTO social_join_requests (group_did, member_did) VALUES (${UNL}, ${WAIT}), (${PRIV}, ${WAIT})`;
	// Posts: 1, 3 and 6 shown; 2 hidden (by MEM), 4 and 5 hidden (by VIP).
	const posts: [number, string, boolean][] = [
		[1, MOD, false],
		[2, MEM, true],
		[3, MOD, false],
		[4, VIP, true],
		[5, VIP, true],
		[6, MOD, false]
	];
	for (const [n, author, hidden] of posts) {
		await sql`INSERT INTO social_posts (uri, group_did, seq, author_did, hidden, created_at) VALUES (${post(PRIV, n)}, ${PRIV}, ${n}, ${author}, ${hidden}, ${n})`;
	}
	await sql`INSERT INTO social_posts (uri, group_did, seq, author_did, hidden) VALUES (${post(PUB, 1)}, ${PUB}, 1, ${MEM}, false), (${post(PUB, 2)}, ${PUB}, 2, ${OUT}, true)`;
	await sql`INSERT INTO social_comments (uri, post_uri, group_did, author_did, hidden) VALUES
		('c1', ${post(PRIV, 1)}, ${PRIV}, ${MEM}, false), ('c2', ${post(PRIV, 1)}, ${PRIV}, ${VIP}, true), ('c3', ${post(PRIV, 1)}, ${PRIV}, ${MEM}, true),
		('c4', ${post(PRIV, 2)}, ${PRIV}, ${MOD}, false), ('c5', ${post(PUB, 1)}, ${PUB}, ${OUT}, false)`;
	await sql`INSERT INTO social_poll_votes (post_uri, voter_did, group_did, option, voted_at) VALUES
		(${post(PRIV, 1)}, ${MEM}, ${PRIV}, 0, 10), (${post(PUB, 1)}, ${MEM}, ${PUB}, 1, 20), (${post(PUB, 1)}, ${OUT}, ${PUB}, 0, 30), (${post(PRIV, 3)}, ${OUT}, ${PRIV}, 1, 40)`;
	await sql`INSERT INTO social_channels (id, group_did, read_roles, message_seq) VALUES ('ch-all', ${PRIV}, '[]', 4), ('ch-mods', ${PRIV}, '["mods"]', 1), ('ch-pub', ${PUB}, '[]', 0)`;
	for (const [n, hidden, author] of [
		[1, false, MOD],
		[2, false, MOD],
		[3, true, VIP],
		[4, false, MEM]
	] as [number, boolean, string][]) {
		await sql`INSERT INTO social_channel_messages (uri, channel_id, seq, group_did, author_did, hidden) VALUES (${`m${n}`}, 'ch-all', ${n}, ${PRIV}, ${author}, ${hidden})`;
	}
	await sql`INSERT INTO social_channel_messages (uri, channel_id, seq, group_did, author_did) VALUES ('mm1', 'ch-mods', 1, ${PRIV}, ${MOD})`;
	await sql`INSERT INTO social_channel_reads (channel_id, member_did, last_read_seq) VALUES ('ch-all', ${MEM}, 2), ('ch-all', ${MOD}, 4)`;
	await sql`INSERT INTO social_events (uri, group_did, show_attendees, hosts, share_token) VALUES
		(${E1}, ${PRIV}, true, ${JSON.stringify([HOST])}, 'tok1'), (${E2}, ${PRIV}, false, '[]', 'tok2')`;
	await sql`INSERT INTO social_rsvps (event_uri, attendee_did, status, is_guest) VALUES
		(${E1}, ${MEM}, 'going', false), (${E1}, ${VIP}, 'interested', false), (${E1}, ${ADM}, 'declined', false), (${E1}, ${GUEST}, 'going', true),
		(${E2}, ${MEM}, 'going', false), (${E2}, ${GUEST}, 'requested', true)`;
	await sql`INSERT INTO social_tickets (event_uri, attendee_did, code) VALUES (${E1}, ${MEM}, 'qr-mem'), (${E1}, ${GUEST}, 'qr-guest')`;
	await sql`INSERT INTO social_notifications (recipient_did, kind, created_at) VALUES (${MEM}, 'a', 1), (${MEM}, 'b', 2), (${MEM}, 'c', 3), (${OUT}, 'd', 4)`;
	await sql`INSERT INTO social_notify_settings (did, scope, target, settings) VALUES (${MEM}, 'group', ${PRIV}, '{}'), (${OUT}, 'group', ${PUB}, '{}')`;
	// A chat between MEM and MOD with five messages; VIP added after the third.
	await sql`INSERT INTO social_chats (id, kind, key_epoch, keyed_epoch, message_seq) VALUES ('chat-1', 'group', 2, 2, 5), ('chat-2', 'group', 1, 1, 0)`;
	await sql`INSERT INTO social_chat_members (chat_id, member_did, role, joined_seq) VALUES ('chat-1', ${MEM}, 'owner', 0), ('chat-1', ${MOD}, 'member', 0), ('chat-1', ${VIP}, 'member', 3),
		('chat-2', ${OUT}, 'owner', 0), ('chat-2', ${MOD}, 'member', 0)`;
	await sql`INSERT INTO social_chat_keys (chat_id, epoch, recipient_did, wrapped_key) VALUES
		('chat-1', 1, ${MEM}, 'k1m'), ('chat-1', 1, ${MOD}, 'k1o'), ('chat-1', 2, ${MEM}, 'k2m'), ('chat-1', 2, ${MOD}, 'k2o'), ('chat-1', 2, ${VIP}, 'k2v'), ('chat-2', 1, ${OUT}, 'kx')`;
	for (let n = 1; n <= 5; n++) await sql`INSERT INTO social_chat_messages (chat_id, seq, sender_did, epoch) VALUES ('chat-1', ${n}, ${MEM}, ${n <= 3 ? 1 : 2})`;
});
afterAll(() => t?.drop());

async function rows<V extends ViewName>(view: V, args: ViewArgs<V>, me: string): Promise<Record<string, unknown>[]> {
	return (await runView(t.sql, view, viewArgs(view, args), me)).rows as Record<string, unknown>[];
}
const pick = (r: Record<string, unknown>[], key: string) => r.map((x) => x[key]);

describe('me', () => {
	test('my_profile, my_memberships, my_groups, my_invites, my_join_requests are each person’s own', async () => {
		expect(pick(await rows('my_profile', [], MEM), 'did')).toEqual([MEM]);
		expect(await rows('my_profile', [], 'did:plc:nobody')).toEqual([]);
		expect(pick(await rows('my_memberships', [], MEM), 'id')).toEqual([`${PRIV}#${MEM}`, `${PUB}#${MEM}`]);
		expect(pick(await rows('my_groups', [], MEM), 'did')).toEqual([PRIV, PUB]);
		expect(await rows('my_groups', [], OUT)).toEqual([]);
		expect(pick(await rows('my_invites', [], INV), 'groupDid')).toEqual([PRIV, UNL]);
		expect(await rows('my_invites', [], MEM)).toEqual([]);
		expect(pick(await rows('my_join_requests', [], WAIT), 'groupDid')).toEqual([PRIV, UNL]);
	});
});

describe('a community app’s lens', () => {
	// The lens is what one community's app lists to the viewer (its groups plus those they added). It
	// only narrows listing views; reading is still membership's alone.
	const listed = async <V extends ViewName>(view: V, args: ViewArgs<V>, me: string, lens: string[], key: string) =>
		pick((await runView(t.sql, view, viewArgs(view, args), me, lens)).rows as Record<string, unknown>[], key);

	test('listing views show only the lens’s groups; a lens never adds what membership withholds', async () => {
		await t.sql`INSERT INTO social_notifications (recipient_did, kind, group_did, created_at) VALUES (${INV}, 'invite', ${PRIV}, 5), (${INV}, 'account', '', 6)`;
		const cases: [ViewName, unknown[], string, string[], string, unknown[]][] = [
			['my_groups', [], MEM, [PUB], 'did', [PUB]],
			['my_groups', [], MEM, [], 'did', []],
			['my_groups', [], OUT, [PRIV, PUB], 'did', []],
			['my_invites', [], INV, [UNL], 'groupDid', [UNL]],
			['my_join_requests', [], WAIT, [PUB], 'groupDid', []],
			['home_posts', [5], MEM, [PUB], 'uri', [post(PUB, 1)]],
			['home_posts', [5], OUT, [PRIV, PUB], 'uri', []],
			['my_channels', [], MEM, [PUB], 'id', ['ch-pub']],
			['my_events', [], MEM, [PUB], 'uri', []],
			['my_events', [], MEM, [PRIV], 'uri', [E1, E2]],
			['my_notifications', [10], INV, [PUB], 'kind', ['account']],
			['my_notifications', [10], INV, [PRIV], 'kind', ['account', 'invite']],
			// Not listing views: the lens leaves them alone.
			['my_memberships', [], MEM, [], 'id', [`${PRIV}#${MEM}`, `${PUB}#${MEM}`]],
			['group_by_did', [PRIV], MEM, [], 'did', [PRIV]]
		];
		for (const [view, args, me, lens, key, want] of cases) {
			const got = await listed(view, args as ViewArgs<typeof view>, me, lens, key);
			expect({ view, me, lens, got: [...got].sort() }).toEqual({ view, me, lens, got: [...want].sort() });
		}
		await t.sql`DELETE FROM social_notifications WHERE recipient_did = ${INV}`;
	});
});

describe('one group', () => {
	test('group_by_did: readable, listed, or invited or waiting; nothing else', async () => {
		expect(await rows('group_by_did', [PRIV], MEM)).toHaveLength(1);
		expect(await rows('group_by_did', [PRIV], OUT)).toEqual([]);
		expect(await rows('group_by_did', [PUB], OUT)).toHaveLength(1);
		expect(await rows('group_by_did', [UNL], INV)).toHaveLength(1);
		expect(await rows('group_by_did', [UNL], WAIT)).toHaveLength(1);
		expect(await rows('group_by_did', [UNL], OUT)).toEqual([]);
		expect(await rows('group_by_did', ['did:plc:none'], MEM)).toEqual([]);
	});

	test('group_roles and group_members: a readable group only', async () => {
		expect(await rows('group_roles', [PRIV], MEM)).toHaveLength(4);
		expect(await rows('group_roles', [PRIV], OUT)).toEqual([]);
		expect(await rows('group_roles', [PRIV], INV)).toEqual([]);
		expect(await rows('group_roles', [PUB], OUT)).toHaveLength(1);
		expect(pick(await rows('group_members', [PRIV, 50], VIP), 'memberDid')).toEqual([ADM, MEM, MOD, VIP]);
		expect(await rows('group_members', [PRIV, 50], OUT)).toEqual([]);
		expect(await rows('group_members', [PRIV, 50], INV)).toEqual([]);
		expect(await rows('group_members', [PUB, 50], OUT)).toHaveLength(1);
	});

	test('group_members is the head of the list (powers, other roles, the rest) plus my own row; bots never listed', async () => {
		// Order: ADM and MOD hold powers, then VIP and MEM hold a non-default role, by name then DID.
		expect(pick(await rows('group_members', [PRIV, 2], MEM), 'memberDid')).toEqual([ADM, MEM, MOD]);
		expect(pick(await rows('group_members', [PRIV, 3], MOD), 'memberDid')).toEqual([ADM, MOD, VIP]);
		expect(pick(await rows('group_members', [PRIV, 2], OUT), 'memberDid')).toEqual([]);
		await t.sql`INSERT INTO social_roles (group_did, role_id, is_bot) VALUES (${PUB}, 'app', true)`;
		await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${PUB}, ${HOST}, '["app"]')`;
		try {
			expect(pick(await rows('group_members', [PUB, 50], OUT), 'memberDid')).toEqual([MEM]);
			// The bot still sees its own membership.
			expect(pick(await rows('group_members', [PUB, 50], HOST), 'memberDid')).toEqual([HOST, MEM]);
		} finally {
			await t.sql`DELETE FROM social_memberships WHERE group_did = ${PUB} AND member_did = ${HOST}`;
			await t.sql`DELETE FROM social_roles WHERE group_did = ${PUB} AND role_id = 'app'`;
		}
	});

	test('group_join_requests and group_invites: holders of manageMembers only', async () => {
		expect(pick(await rows('group_join_requests', [PRIV], ADM), 'memberDid')).toEqual([WAIT]);
		expect(await rows('group_join_requests', [PRIV], MOD)).toEqual([]);
		expect(await rows('group_join_requests', [PRIV], WAIT)).toEqual([]);
		expect(pick(await rows('group_invites', [PRIV], ADM), 'memberDid')).toEqual([INV]);
		expect(await rows('group_invites', [PRIV], MEM)).toEqual([]);
		expect(await rows('group_invites', [PRIV], INV)).toEqual([]);
	});
});

describe('posts and comments', () => {
	test('group_posts: hidden rows to their author and moderators; paging walks past hidden rows', async () => {
		const seqs = async (me: string, limit: number) => pick(await rows('group_posts', [PRIV, limit], me), 'seq');
		expect(await seqs(MEM, 2)).toEqual([3, 6]);
		expect(await seqs(MEM, 3)).toEqual([2, 3, 6]);
		expect(await seqs(MEM, 100)).toEqual([1, 2, 3, 6]);
		expect(await seqs(MOD, 2)).toEqual([5, 6]);
		expect(await seqs(MOD, 6)).toEqual([1, 2, 3, 4, 5, 6]);
		expect(await seqs(VIP, 3)).toEqual([4, 5, 6]);
		expect(await seqs(OUT, 10)).toEqual([]);
		expect(await seqs(MEM, 0)).toEqual([]);
		expect(await seqs(MEM, -5)).toEqual([]);
		expect(await seqs(MEM, 2.9)).toEqual([3, 6]); // a limit is a whole number
		// A public group to anyone signed in; its hidden post to nobody but its author.
		expect(await seqs('did:plc:stranger', 10)).toEqual([]);
		expect(pick(await rows('group_posts', [PUB, 10], 'did:plc:stranger'), 'seq')).toEqual([1]);
		expect(pick(await rows('group_posts', [PUB, 10], OUT), 'seq')).toEqual([1, 2]);
	});

	test('home_posts: the newest perGroup the person may see, of each of their groups', async () => {
		expect(pick(await rows('home_posts', [2], MEM), 'uri')).toEqual([post(PRIV, 3), post(PRIV, 6), post(PUB, 1)]);
		expect(pick(await rows('home_posts', [1], MOD), 'uri')).toEqual([post(PRIV, 6)]);
		expect(await rows('home_posts', [5], OUT)).toEqual([]); // public groups they are not in are not "home"
		expect(await rows('home_posts', [0], MEM)).toEqual([]);
		const result = await runView(t.sql, 'home_posts', [2], MEM);
		expect([...result.scope!].sort()).toEqual([PRIV, PUB]);
	});

	test('post_by_uri: readable group, and not hidden from the viewer', async () => {
		expect(await rows('post_by_uri', [post(PRIV, 1)], MEM)).toHaveLength(1);
		expect(await rows('post_by_uri', [post(PRIV, 1)], OUT)).toEqual([]);
		expect(await rows('post_by_uri', [post(PRIV, 4)], MEM)).toEqual([]);
		expect(await rows('post_by_uri', [post(PRIV, 4)], VIP)).toHaveLength(1);
		expect(await rows('post_by_uri', [post(PRIV, 4)], MOD)).toHaveLength(1);
		expect(await rows('post_by_uri', [post(PUB, 1)], OUT)).toHaveLength(1);
		expect(await rows('post_by_uri', ['at:space/nothing'], MEM)).toEqual([]);
	});

	test('post_comments: only of a post the viewer may see; hidden comments by the post group’s rule', async () => {
		expect(pick(await rows('post_comments', [post(PRIV, 1)], MEM), 'uri')).toEqual(['c1', 'c3']);
		expect(pick(await rows('post_comments', [post(PRIV, 1)], MOD), 'uri')).toEqual(['c1', 'c2', 'c3']);
		expect(pick(await rows('post_comments', [post(PRIV, 1)], VIP), 'uri')).toEqual(['c1', 'c2']);
		expect(await rows('post_comments', [post(PRIV, 1)], OUT)).toEqual([]);
		// A hidden post's thread is for its author and moderators.
		expect(pick(await rows('post_comments', [post(PRIV, 2)], MEM), 'uri')).toEqual(['c4']);
		expect(await rows('post_comments', [post(PRIV, 2)], VIP)).toEqual([]);
		expect(pick(await rows('post_comments', [post(PUB, 1)], 'did:plc:stranger'), 'uri')).toEqual(['c5']);
	});

	test('my_poll_votes: my own, in groups I can still read, newest first', async () => {
		expect(pick(await rows('my_poll_votes', [], MEM), 'postUri')).toEqual([post(PUB, 1), post(PRIV, 1)]);
		// OUT voted in the private group once; they cannot read it now, so it is not handed back.
		expect(pick(await rows('my_poll_votes', [], OUT), 'postUri')).toEqual([post(PUB, 1)]);
		expect([...(await runView(t.sql, 'my_poll_votes', [], OUT)).scope!].sort()).toEqual([PRIV, PUB]);
	});
});

describe('channels', () => {
	test('my_channels: role-limited channels only to those roles', async () => {
		expect(pick(await rows('my_channels', [], MEM), 'id')).toEqual(['ch-all', 'ch-pub']);
		expect(pick(await rows('my_channels', [], MOD), 'id')).toEqual(['ch-all', 'ch-mods']);
		expect(await rows('my_channels', [], OUT)).toEqual([]);
	});

	test('channel_messages: a channel I may read, newest first, walking past hidden ones', async () => {
		expect(pick(await rows('channel_messages', ['ch-all', 2], MEM), 'seq')).toEqual([2, 4]);
		expect(pick(await rows('channel_messages', ['ch-all', 2], MOD), 'seq')).toEqual([3, 4]);
		expect(pick(await rows('channel_messages', ['ch-all', 2], VIP), 'seq')).toEqual([3, 4]);
		expect(await rows('channel_messages', ['ch-mods', 10], MEM)).toEqual([]);
		expect(pick(await rows('channel_messages', ['ch-mods', 10], MOD), 'seq')).toEqual([1]);
		expect(await rows('channel_messages', ['ch-all', 10], OUT)).toEqual([]);
		// A public group's channels are for its members too.
		expect(await rows('channel_messages', ['ch-pub', 10], OUT)).toEqual([]);
	});
});

describe('events', () => {
	test('my_events: my groups’ events; a guest’s events without the share link', async () => {
		const mine = await rows('my_events', [], MEM);
		expect(pick(mine, 'shareToken')).toEqual(['tok1', 'tok2']);
		const guest = await rows('my_events', [], GUEST);
		expect(pick(guest, 'uri')).toEqual([E1, E2]);
		expect(pick(guest, 'shareToken')).toEqual(['', '']);
		expect(await rows('my_events', [], OUT)).toEqual([]);
	});

	test('event_rsvps: admins all, members and answering guests the attending ones when shown, everyone their own', async () => {
		const who = async (me: string, ev = E1) => pick(await rows('event_rsvps', [ev], me), 'attendeeDid');
		expect(await who(ADM)).toEqual([ADM, GUEST, MEM, VIP]); // manageEvents
		expect(await who(HOST)).toEqual([]); // a host who is not (or no longer) a member: nothing
		expect(await who(MEM)).toEqual([GUEST, MEM, VIP]);
		expect(await who(MOD)).toEqual([GUEST, MEM, VIP]); // a member who has not answered
		expect(await who(GUEST)).toEqual([GUEST, MEM, VIP]); // a guest who answered
		expect(await who(OUT)).toEqual([]); // neither member nor answered
		// Attendees not shown: only one's own, except for admins.
		expect(await who(MEM, E2)).toEqual([MEM]);
		expect(await who(GUEST, E2)).toEqual([GUEST]);
		expect(await who(ADM, E2)).toEqual([GUEST, MEM]);
		expect(await who(MEM, 'at:space/none')).toEqual([]);
	});

	test('event_rsvps: a host while a member; guests asking or refused see only their own; check-ins are the admins’', async () => {
		const who = async (me: string, ev = E1) => pick(await rows('event_rsvps', [ev], me), 'attendeeDid');
		await t.sql`UPDATE social_rsvps SET checked_in_at = 5, checked_in_by = ${ADM} WHERE event_uri = ${E1} AND attendee_did = ${MEM}`;
		await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${PRIV}, ${HOST}, '["member"]')`;
		try {
			expect(await who(HOST)).toEqual([ADM, GUEST, MEM, VIP]);
			const checked = (r: Record<string, unknown>[]) => r.filter((x) => x.attendeeDid === MEM).map((x) => [x.checkedInAt, x.checkedInBy]);
			expect(checked(await rows('event_rsvps', [E1], HOST))).toEqual([[5, ADM]]);
			expect(checked(await rows('event_rsvps', [E1], MEM))).toEqual([[5, ADM]]); // their own
			expect(checked(await rows('event_rsvps', [E1], VIP))).toEqual([[0, '']]); // a member
			expect(checked(await rows('event_rsvps', [E1], GUEST))).toEqual([[0, '']]); // a guest
			for (const status of ['requested', 'declined']) {
				await t.sql`UPDATE social_rsvps SET status = ${status} WHERE event_uri = ${E1} AND attendee_did = ${GUEST}`;
				expect(await who(GUEST)).toEqual([GUEST]);
			}
			// Interest needs no approval, so on an event that does it lets nobody see the list.
			await t.sql`UPDATE social_rsvps SET status = 'interested' WHERE event_uri = ${E1} AND attendee_did = ${GUEST}`;
			expect(await who(GUEST)).toEqual([GUEST, MEM, VIP]);
			await t.sql`UPDATE social_events SET requires_approval = true WHERE uri = ${E1}`;
			expect(await who(GUEST)).toEqual([GUEST]);
			expect(await who(OUT)).toEqual([]);
		} finally {
			await t.sql`UPDATE social_events SET requires_approval = false WHERE uri = ${E1}`;
			await t.sql`UPDATE social_rsvps SET status = 'going' WHERE event_uri = ${E1} AND attendee_did = ${GUEST}`;
			await t.sql`UPDATE social_rsvps SET checked_in_at = 0, checked_in_by = '' WHERE event_uri = ${E1} AND attendee_did = ${MEM}`;
			await t.sql`DELETE FROM social_memberships WHERE group_did = ${PRIV} AND member_did = ${HOST}`;
		}
	});

});

describe('notifications', () => {
	test('my_notifications: my newest, with bigint IDs, at most the limit and never past 500', async () => {
		const got = await rows('my_notifications', [2], MEM);
		expect(pick(got, 'kind')).toEqual(['c', 'b']);
		expect(typeof got[0]!.id).toBe('bigint');
		expect(await rows('my_notifications', [10], OUT)).toHaveLength(1);
		await t.sql`INSERT INTO social_notifications (recipient_did, kind) SELECT ${'did:plc:busy'}, 'x' FROM generate_series(1, 510)`;
		expect(await rows('my_notifications', [100_000], 'did:plc:busy')).toHaveLength(VIEW_LIMIT_MAX);
	});

	test('my_notifications: only what I may still read, by audience', async () => {
		const channel = `at:space/${PRIV}/space.dogpark.channel/mods`;
		const inMods = `${channel}/${MOD}/space.dogpark.message/1`;
		await t.sql`INSERT INTO social_channels (id, group_did, read_roles) VALUES (${channel}, ${PRIV}, '["mods"]')`;
		const told = [MEM, MOD, OUT, INV, GUEST];
		for (const did of told) {
			await t.sql`INSERT INTO social_notifications (recipient_did, kind, group_did, subject_uri, preview) VALUES
				(${did}, 'reply', ${PRIV}, ${post(PRIV, 1)}, 'board'), (${did}, 'reply', ${PRIV}, ${inMods}, 'mods'),
				(${did}, 'mention', ${PUB}, ${post(PUB, 1)}, 'public'), (${did}, 'eventUpdated', ${PRIV}, ${E1}, 'event'),
				(${did}, 'invite', ${PRIV}, ${PRIV}, 'invited')`;
		}
		const previews = async (did: string) => pick(await rows('my_notifications', [50], did), 'preview').filter((p) => p !== '').sort();
		// A member; a moderator, who also has the channel's role; someone removed (or never in it),
		// who keeps only the public group's and the invitation; an invited person; a guest of the event.
		expect(await previews(MEM)).toEqual(['board', 'event', 'invited', 'public']);
		expect(await previews(MOD)).toEqual(['board', 'event', 'invited', 'mods', 'public']);
		expect(await previews(OUT)).toEqual(['invited', 'public']);
		expect(await previews(INV)).toEqual(['invited', 'public']);
		expect(await previews(GUEST)).toEqual(['event', 'invited', 'public']);
		// The same person in another community's app sees the ones about groups that app lists.
		const lensed = await runView(t.sql, 'my_notifications', viewArgs('my_notifications', [50]), MEM, [PUB]);
		expect(pick(lensed.rows as Record<string, unknown>[], 'preview').filter((p) => p !== '')).toEqual(['public']);
		// Scoped by every group they hold notices of, shown or not, so one opening again re-runs it.
		expect([...(await runView(t.sql, 'my_notifications', viewArgs('my_notifications', [50]), OUT)).scope!].sort()).toEqual([PRIV, PUB].sort());
		await t.sql`DELETE FROM social_notifications WHERE recipient_did = ANY (${told}::text[]) AND preview <> ''`;
		await t.sql`DELETE FROM social_channels WHERE id = ${channel}`;
	});
});

describe('chats', () => {
	test('my_chats and my_chat_members: chats I am in, with every member of them', async () => {
		expect(pick(await rows('my_chats', [], VIP), 'id')).toEqual(['chat-1']);
		expect(pick(await rows('my_chats', [], MOD), 'id')).toEqual(['chat-1', 'chat-2']);
		expect(pick(await rows('my_chat_members', [], VIP), 'id')).toEqual([`chat-1#${MEM}`, `chat-1#${MOD}`, `chat-1#${VIP}`]);
		expect(await rows('my_chats', [], ADM)).toEqual([]);
		// How far someone else has read, and whether they muted it, is theirs alone.
		await t.sql`UPDATE social_chat_members SET last_read_seq = 4, muted = true WHERE chat_id = 'chat-1' AND member_did IN (${MEM}, ${MOD})`;
		try {
			const seen = (await rows('my_chat_members', [], MEM)).map((m) => [m.memberDid, m.lastReadSeq, m.muted]);
			expect(seen).toEqual([
				[MEM, 4, true],
				[MOD, 0, false],
				[VIP, 0, false]
			]);
		} finally {
			await t.sql`UPDATE social_chat_members SET last_read_seq = 0, muted = false WHERE chat_id = 'chat-1'`;
		}
	});

	test('my_chat_keys: only keys sealed to me', async () => {
		expect(pick(await rows('my_chat_keys', [], VIP), 'wrappedKey')).toEqual(['k2v']);
		expect(pick(await rows('my_chat_keys', [], MEM), 'wrappedKey')).toEqual(['k1m', 'k2m']);
	});

	test('chat_messages: never at or below my joinedSeq; newest `limit`; members only', async () => {
		expect(pick(await rows('chat_messages', ['chat-1', 10], VIP), 'seq')).toEqual([4, 5]);
		expect(pick(await rows('chat_messages', ['chat-1', 1], VIP), 'seq')).toEqual([5]);
		expect(pick(await rows('chat_messages', ['chat-1', 3], MEM), 'seq')).toEqual([3, 4, 5]);
		expect(await rows('chat_messages', ['chat-1', 10], OUT)).toEqual([]);
		expect(await rows('chat_messages', ['chat-2', 10], MEM)).toEqual([]);
	});
});

describe('users', () => {
	test('public rows of the people named, and nobody else', async () => {
		const got = (await runUsers(t.sql, [MEM, 'did:plc:unknown'])).rows as { did: string; e2eePublicKey: string }[];
		expect(got.map((u) => u.did)).toEqual([MEM]);
		expect(got[0]!.e2eePublicKey).toBe('pk');
		expect((await runUsers(t.sql, [])).rows).toEqual([]);
	});
});

describe('arguments', () => {
	test('each view’s arguments are checked for count, kind and size before any query', () => {
		const bad: [ViewName, unknown][] = [
			['group_posts', [PRIV]],
			['group_posts', [PRIV, '10']],
			['group_posts', [PRIV, null]],
			['group_by_did', [42]],
			['group_by_did', ['x'.repeat(2049)]],
			['group_by_did', ['a\u0000b']],
			['my_profile', ['extra']],
			['chat_messages', 'chat-1']
		];
		for (const [view, args] of bad) expect(() => viewArgs(view, args)).toThrow(BadArgs);
		expect(viewArgs('group_posts', [PRIV, 1e12])).toEqual([PRIV, 1e12]);
		expect(() => userDids(Array.from({ length: 1001 }, (_, i) => `did:plc:${i}`))).toThrow(BadArgs);
		expect(userDids(['b', 'a', 'b'])).toEqual(['a', 'b']);
	});
});

describe('which changes re-run a subscription', () => {
	test('narrowed to the groups and chats the last answer depends on', () => {
		const mine = new Set([PRIV]);
		expect(affects({ table: 'post', groupDid: PRIV, postUri: 'x' }, 'home_posts', [10], MEM, mine)).toBe(true);
		expect(affects({ table: 'post', groupDid: 'did:plc:elsewhere', postUri: 'x' }, 'home_posts', [10], MEM, mine)).toBe(false);
		expect(affects({ table: 'group', groupDid: 'did:plc:elsewhere' }, 'my_groups', [], MEM, mine)).toBe(false);
		// My own membership always re-runs, whatever the group: it is how a group enters the scope.
		expect(affects({ table: 'membership', groupDid: 'did:plc:elsewhere', did: MEM }, 'home_posts', [10], MEM, mine)).toBe(true);
		expect(affects({ table: 'membership', groupDid: PRIV, did: OUT }, 'home_posts', [10], MEM, mine)).toBe(false);
		// A post that did not exist yet: its own change re-runs the permalink, other groups' do not.
		expect(affects({ table: 'post', groupDid: PRIV, postUri: 'p' }, 'post_by_uri', ['p'], MEM, new Set())).toBe(true);
		expect(affects({ table: 'role', groupDid: PRIV }, 'post_by_uri', ['p'], MEM, new Set())).toBe(false);
		expect(affects({ table: 'chat', chatId: 'chat-9' }, 'my_chats', [], MEM, new Set(['chat-1']))).toBe(false);
		expect(affects({ table: 'chat_member', chatId: 'chat-9', did: MEM }, 'my_chat_members', [], MEM, new Set(['chat-1']))).toBe(true);
		expect(affects({ table: 'chat_member', chatId: 'chat-9', did: OUT }, 'my_chat_members', [], MEM, new Set(['chat-1']))).toBe(false);
		expect(affects({ table: 'chat_member', chatId: 'chat-1', did: OUT }, 'my_chat_members', [], MEM, new Set(['chat-1']))).toBe(true);
		// A change with no scope to narrow by is taken at mightAffect's word.
		expect(affects({ table: 'chat_message', chatId: 'chat-1' }, 'chat_messages', ['chat-1', 5], MEM, null)).toBe(true);
		expect(affects({ table: 'chat_message', chatId: 'chat-2' }, 'chat_messages', ['chat-1', 5], MEM, null)).toBe(false);
	});

	test('my_groups is narrowed by my memberships, so a group indexed after my membership still re-runs it', async () => {
		// The reconciler may index a membership before its group: the answer has no row for it yet.
		const early = 'did:plc:early';
		const late = 'did:plc:late-group';
		await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${late}, ${early}, '[]')`;
		try {
			const before = await runView(t.sql, 'my_groups', [], early);
			expect(before.rows).toEqual([]);
			expect(affects({ table: 'group', groupDid: late }, 'my_groups', [], early, before.scope)).toBe(true);
			expect(affects({ table: 'group', groupDid: PRIV }, 'my_groups', [], early, before.scope)).toBe(false);
		} finally {
			await t.sql`DELETE FROM social_memberships WHERE member_did = ${early}`;
		}
	});
});

describe('a suspended community’s groups', () => {
	test('are closed to every audience and every app until it is restored; a person’s own memberships stay listed', async () => {
		const community = '00000000-0000-4000-8000-000000000001';
		await t.sql`INSERT INTO community_slugs (slug, community_id, taken_at) VALUES ('shut', ${community}, now())`;
		await t.sql`INSERT INTO communities (id, slug, name, accent, status, provision_step, provision_key, home_group_did, created_by, created_at, updated_at)
			VALUES (${community}, 'shut', 'Shut', '#88aaff', 'active', 'active', 'k', ${PRIV}, ${ADM}, now(), now())`;
		await t.sql`INSERT INTO community_groups (group_did, community_id, is_home, claimed_at) VALUES (${PRIV}, ${community}, true, now()), (${PUB}, ${community}, false, now())`;
		const lens = [PRIV, PUB];
		const seen = async (me: string) => ({
			group: (await rows('group_by_did', [PRIV], me)).length + (await rows('group_by_did', [PUB], me)).length,
			roles: (await rows('group_roles', [PRIV], me)).length + (await rows('group_roles', [PUB], me)).length,
			members: (await rows('group_members', [PUB, 50], me)).length,
			posts: (await rows('group_posts', [PRIV, 10], me)).length + (await rows('group_posts', [PUB, 10], me)).length,
			home: (await runView(t.sql, 'home_posts', viewArgs('home_posts', [10]), me, lens)).rows.length,
			post: (await rows('post_by_uri', [post(PUB, 1)], me)).length + (await rows('post_comments', [post(PUB, 1)], me)).length,
			channels: (await runView(t.sql, 'my_channels', viewArgs('my_channels', []), me, lens)).rows.length,
			messages: (await rows('channel_messages', ['ch-all', 10], me)).length,
			events: (await runView(t.sql, 'my_events', viewArgs('my_events', []), me, lens)).rows.length,
			rsvps: (await rows('event_rsvps', [E1], me)).length,
			requests: (await rows('group_join_requests', [PRIV], me)).length + (await rows('group_invites', [PRIV], me)).length,
			votes: (await rows('my_poll_votes', [], me)).length
		});
		const nothing = { group: 0, roles: 0, members: 0, posts: 0, home: 0, post: 0, channels: 0, messages: 0, events: 0, rsvps: 0, requests: 0, votes: 0 };
		// Member, moderator, admin, someone outside (the group is public), invited, waiting, a guest of an event.
		const audiences = [MEM, MOD, ADM, OUT, INV, WAIT, GUEST];
		const before = await Promise.all(audiences.map(seen));
		try {
			expect(before.some((s) => Object.values(s).some((n) => n > 0))).toBe(true);
			await t.sql`UPDATE communities SET status = 'suspended' WHERE id = ${community}`;
			for (const me of audiences) expect({ me, ...(await seen(me)) }).toEqual({ me, ...nothing });
			// So they can leave: what they belong to, and what they were asked to.
			expect(pick(await rows('my_groups', [], MEM), 'did')).toEqual([PRIV, PUB].sort());
			expect(pick(await rows('my_invites', [], INV), 'groupDid')).toContain(PRIV);
			await t.sql`UPDATE communities SET status = 'active' WHERE id = ${community}`;
			expect(await Promise.all(audiences.map(seen))).toEqual(before);
		} finally {
			await t.sql`DELETE FROM communities WHERE id = ${community}`;
		}
	});
});
