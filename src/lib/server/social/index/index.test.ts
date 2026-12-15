/**
 * `PgServiceIndex` against a real Postgres: every write and its rules (the earlier implementation's
 * service reducers were the specification; several cases here are ported from its integration
 * test), the cascades, and after every test the in-memory copy held to the database.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { ChannelInput, CommentRow, EventInput, GroupInput, NotificationInput, NotificationRow, PostInput, RoleInput } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { recordingSink, SOCIAL_TABLES, type RecordingSink } from '../db/index.ts';
import { CACHED_TABLES, SHAPES } from './copy.ts';
import { createPgServiceIndex, type PgServiceIndex } from './index.ts';
import { expectCopyMatches, keptLog } from './testing.ts';

let t: TestDb;
let index: PgServiceIndex;
let sink: RecordingSink;
const clock = { now: Date.UTC(2026, 5, 1, 12) };
const now = () => clock.now;

beforeAll(async () => {
	t = await createTestDb('social_index');
	sink = recordingSink();
	index = await createPgServiceIndex({ db: t.sql, changes: sink, now, log: keptLog() });
	await index.ready();
});
afterEach(async () => {
	await expectCopyMatches(index, t.sql);
});
afterAll(async () => {
	await index?.close();
	await t?.drop();
});

// ---- Helpers ------------------------------------------------------------------------------------

let counter = 0;
const uniq = (prefix: string) => `${prefix}${++counter}`;

async function user(did: string, over: Partial<{ handle: string; updatedAt: number; e2eePublicKey: string }> = {}) {
	await index.putUser({
		did,
		handle: over.handle ?? `${did.slice(8)}.test`,
		displayName: did,
		avatarUrl: '',
		bio: '',
		e2eePublicKey: over.e2eePublicKey ?? `pk-${did}`,
		createdAt: now(),
		updatedAt: over.updatedAt ?? now()
	});
}

function groupInput(did: string, over: Partial<GroupInput> = {}): GroupInput {
	return {
		did,
		handle: `${did.slice(8)}.groups.test`,
		name: `Group ${did}`,
		description: '',
		avatarUrl: '',
		bannerUrl: '',
		visibility: 'private',
		joinPolicy: 'approval',
		listed: false,
		createdAt: now(),
		updatedAt: now(),
		area: '',
		createGroups: '',
		...over
	};
}

async function member(groupDid: string, memberDid: string, roles: string[] = ['member'], joinedAt = now()) {
	await index.putMembership({ groupDid, memberDid, roles: JSON.stringify(roles), joinedAt, confirmed: true });
}

function roleInput(groupDid: string, roleId: string, powers: string[], isBot = false): RoleInput {
	return {
		groupDid,
		roleId,
		name: roleId,
		description: '',
		color: '',
		emoji: '',
		powers: JSON.stringify(powers),
		permissions: '[]',
		canAssign: '[]',
		isDefault: false,
		isBot,
		position: 1
	};
}
const role = (groupDid: string, roleId: string, powers: string[], isBot = false) => index.putRole(roleInput(groupDid, roleId, powers, isBot));

function postInput(groupDid: string, authorDid: string, over: Partial<PostInput> = {}): PostInput {
	return {
		uri: `at://${authorDid}/space.dogpark.post/${uniq('p')}`,
		groupDid,
		authorDid,
		text: 'hello',
		facets: '[]',
		media: '[]',
		embed: '',
		createdAt: now(),
		editedAt: 0,
		hidden: false,
		poll: '',
		...over
	};
}

async function post(groupDid: string, authorDid: string, over: Partial<PostInput> = {}) {
	const input = postInput(groupDid, authorDid, over);
	await index.putPost(input);
	return input.uri;
}

function commentInput(postUri: string, groupDid: string, authorDid: string, uri: string, parentUri = '', depth = 0): CommentRow {
	return { uri, postUri, parentUri, groupDid, authorDid, text: uri, facets: '[]', media: '[]', embed: '', depth, createdAt: now(), editedAt: 0, hidden: false };
}

function channelInput(id: string, groupDid: string, readRoles = '[]'): ChannelInput {
	return { id, groupDid, name: id, description: '', readRoles, createdAt: now() };
}

function message(channelId: string, groupDid: string, authorDid: string, uri: string, createdAt = now()) {
	return { uri, channelId, groupDid, authorDid, text: uri, facets: '[]', media: '[]', embed: '', replyTo: '', createdAt, editedAt: 0, hidden: false };
}

function eventInput(uri: string, groupDid: string, over: Partial<EventInput> = {}): EventInput {
	return {
		uri,
		groupDid,
		name: 'Walk',
		description: '',
		bannerUrl: '',
		startsAt: now() + 1e6,
		endsAt: 0,
		timezone: 'UTC',
		location: '',
		showAttendees: true,
		shareable: true,
		requiresApproval: false,
		capacity: 0,
		hosts: '[]',
		shareToken: '',
		createdBy: '',
		createdAt: now(),
		updatedAt: now(),
		cancelled: false,
		...over
	};
}

const rsvp = (eventUri: string, attendeeDid: string, status: string, isGuest = false, ticketCode = '') =>
	index.setRsvp({ eventUri, attendeeDid, status, isGuest, updatedAt: now(), ticketCode });

const pollJson = (options: string[], endsAt = now() + 60_000) => JSON.stringify({ options, endsAt });

const count = async (sql: string) => (await t.sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${sql}`))[0]!.n;

// ---- The copy's shape -----------------------------------------------------------------------------

describe('the copy', () => {
	test('holds each table by its primary key', () => {
		for (const name of CACHED_TABLES) expect({ name, key: [...SHAPES[name].key] as string[] }).toEqual({ name, key: [...SOCIAL_TABLES[name].key] });
	});

	test('loads what the database already holds', async () => {
		await t.sql`INSERT INTO social_groups (did, member_count) VALUES ('did:plc:preloaded', 7)`;
		await t.sql`INSERT INTO social_memberships (group_did, member_did) VALUES ('did:plc:preloaded', 'did:plc:pre-a')`;
		await t.sql`INSERT INTO social_chats (id) VALUES ('chat-preloaded')`;
		await t.sql`INSERT INTO social_chat_members (chat_id, member_did, role) VALUES ('chat-preloaded', 'did:plc:pre-a', 'owner')`;
		const other = await createPgServiceIndex({ db: t.sql, changes: recordingSink(), now, log: keptLog() });
		expect(other.isConnected()).toBe(true);
		expect(other.getGroup('did:plc:preloaded')?.memberCount).toBe(7);
		expect(other.listMembershipsOf('did:plc:pre-a').map((m) => m.groupDid)).toEqual(['did:plc:preloaded']);
		expect(other.getChatMember('chat-preloaded', 'did:plc:pre-a')?.role).toBe('owner');
		await other.close();
		// The index under test did not write these: they reach its copy only through `refresh`.
		await index.refresh([{ table: 'group', groupDid: 'did:plc:preloaded' }, { table: 'membership', groupDid: 'did:plc:preloaded' }, { table: 'chat_member', chatId: 'chat-preloaded' }]);
	});
});

// ---- People and devices ---------------------------------------------------------------------------

describe('people', () => {
	test('the API stores the public key and backup; reads by DID and handle', async () => {
		const me = 'did:plc:keyholder';
		await user(me, { e2eePublicKey: '' });
		await index.putUser({ ...index.getUser(me)!, e2eePublicKey: 'pub-key', updatedAt: now() });
		await index.putUserPrivate({ did: me, onboarded: true, keyBackup: '{"v":1}', location: '' });
		expect(index.getUser(me)?.e2eePublicKey).toBe('pub-key');
		expect(index.getUserPrivate(me)?.keyBackup).toBe('{"v":1}');
		expect(index.getUserByHandle('keyholder.test')?.did).toBe(me);
		expect([...index.allUsers()].some((u) => u.did === me)).toBe(true);
		// A read hands out a copy: changing it changes nothing held.
		index.getUser(me)!.displayName = 'Changed';
		expect(index.getUser(me)?.displayName).toBe(me);
	});

	test('a handle moving between DIDs belongs to the newer row', async () => {
		await user('did:plc:handle-old', { handle: 'moving.test', updatedAt: now() - 1000 });
		await user('did:plc:handle-new', { handle: 'moving.test', updatedAt: now() });
		expect(index.getUserByHandle('moving.test')?.did).toBe('did:plc:handle-new');
		await user('did:plc:handle-old', { handle: 'renamed.test' });
		expect(index.getUserByHandle('moving.test')?.did).toBe('did:plc:handle-new');
		expect(index.getUserByHandle('renamed.test')?.did).toBe('did:plc:handle-old');
		expect(index.getUserByHandle('nobody.test')).toBeUndefined();
	});

	test('SQL arguments are escaped', async () => {
		const odd = "did:web:o'brien.example\\x";
		await user(odd);
		await index.putGroup(groupInput(odd, { visibility: 'public' }));
		const uri = await post(odd, odd, { text: 'quoted' });
		expect(index.getUser(odd)?.did).toBe(odd);
		expect((await index.getPost(uri))?.text).toBe('quoted');
	});

	test('push devices by person', async () => {
		const did = 'did:plc:pusher';
		await index.putPushDevice({ id: 'dev-1', did, platform: 'web', token: '{}', communityId: '', createdAt: 1, lastSeenAt: 1 });
		await index.putPushDevice({ id: 'dev-2', did, platform: 'web', token: '{}', communityId: '', createdAt: 2, lastSeenAt: 2 });
		await index.putPushDevice({ id: 'dev-1', did, platform: 'web', token: '{"new":1}', communityId: '', createdAt: 1, lastSeenAt: 5 });
		expect(index.listPushDevices(did).map((d) => [d.id, d.lastSeenAt])).toEqual([['dev-1', 5], ['dev-2', 2]]);
		await index.deletePushDevice('dev-1');
		expect(index.listPushDevices(did).map((d) => d.id)).toEqual(['dev-2']);
		await index.deletePushDevice('never');
	});
});

// ---- Groups, roles, members -------------------------------------------------------------------------

describe('groups and members', () => {
	const g = 'did:plc:grp-private';
	const alice = 'did:plc:alice';
	const bob = 'did:plc:bob';
	const mod = 'did:plc:mod';

	beforeAll(async () => {
		for (const d of [alice, bob, mod]) await user(d);
		await index.putGroup(groupInput(g));
		await role(g, 'moderator', ['moderate']);
		await member(g, alice, ['member'], 1);
		await member(g, bob, ['member'], 2);
		await member(g, mod, ['member', 'moderator'], 3);
		await post(g, alice);
		await post(g, bob, { hidden: true });
	});

	test('memberCount and postSeq are maintained', async () => {
		expect(index.getGroup(g)?.memberCount).toBe(3);
		expect(index.getGroup(g)?.postSeq).toBe(2);
		expect(index.listMembers(g).map((m) => m.memberDid)).toEqual([alice, bob, mod]);
		expect(index.listMembershipsOf(alice).map((m) => m.groupDid)).toEqual([g]);
		expect(index.getMembership(g, mod)?.id).toBe(`${g}#${mod}`);
		expect(index.listRoles(g).map((r) => r.id)).toEqual([`${g}#moderator`]);
		// An update keeps both counters, whatever it says.
		await index.putGroup({ ...groupInput(g), name: 'Renamed', memberCount: 99, postSeq: 99 } as GroupInput);
		expect(index.getGroup(g)).toMatchObject({ name: 'Renamed', memberCount: 3, postSeq: 2 });
	});

	test('a group indexed after its members counts them', async () => {
		const late = 'did:plc:grp-late';
		await member(late, alice);
		await member(late, bob);
		expect(index.getGroup(late)).toBeUndefined();
		expect(index.listMembers(late)).toHaveLength(2);
		await index.putGroup(groupInput(late));
		expect(index.getGroup(late)?.memberCount).toBe(2);
		await index.deleteGroup(late);
	});

	test('whoever holds a bot role is not counted as a member, in whichever order the rows arrive', async () => {
		const gc = 'did:plc:grp-counted';
		const service = 'did:plc:service-account';
		await index.putGroup(groupInput(gc));
		await member(gc, service, ['dogpark-app']);
		await member(gc, alice);
		expect(index.getGroup(gc)?.memberCount).toBe(2);
		await role(gc, 'dogpark-app', [], true);
		expect(index.getGroup(gc)?.memberCount).toBe(1);
		await member(gc, bob);
		expect(index.getGroup(gc)?.memberCount).toBe(2);
		await member(gc, bob, ['member', 'dogpark-app']);
		expect(index.getGroup(gc)?.memberCount).toBe(1);
		// The role stops being the bot's: everyone counts again; it goes: likewise.
		await index.putRole({ ...roleInput(gc, 'dogpark-app', []), isBot: false });
		expect(index.getGroup(gc)?.memberCount).toBe(3);
		await role(gc, 'dogpark-app', [], true);
		await index.deleteRole(gc, 'dogpark-app');
		expect(index.getGroup(gc)?.memberCount).toBe(3);
		await index.deleteMembership(gc, bob);
		await index.deleteMembership(gc, alice);
		expect(index.getGroup(gc)?.memberCount).toBe(1);
		expect(index.listMembers(gc)).toHaveLength(1);
		await index.deleteGroup(gc);
	});

	test('joining clears the invite and the join request', async () => {
		const gj = 'did:plc:grp-requests';
		const outsider = 'did:plc:outsider';
		const asker = 'did:plc:asker';
		await index.putGroup(groupInput(gj));
		await index.putInvite({ groupDid: gj, memberDid: outsider, invitedBy: alice, message: 'come', createdAt: now(), expiresAt: 0 });
		await index.putJoinRequest({ groupDid: gj, memberDid: asker, message: 'hi', createdAt: 1 });
		await index.putJoinRequest({ groupDid: gj, memberDid: outsider, message: 'me too', createdAt: 2 });
		expect(index.getInvite(gj, outsider)?.message).toBe('come');
		expect(index.listJoinRequests(gj).map((r) => r.memberDid)).toEqual([asker, outsider]);
		sink.clear();
		await member(gj, outsider);
		expect(index.getInvite(gj, outsider)).toBeUndefined();
		expect(index.getJoinRequest(gj, outsider)).toBeUndefined();
		expect(index.listJoinRequests(gj).map((r) => r.memberDid)).toEqual([asker]);
		expect(sink.all()).toEqual([
			{ table: 'membership', groupDid: gj, did: outsider },
			{ table: 'group', groupDid: gj },
			{ table: 'group_invite', groupDid: gj, did: outsider },
			{ table: 'join_request', groupDid: gj, did: outsider }
		]);
		await index.deleteJoinRequest(gj, asker);
		await index.putInvite({ groupDid: gj, memberDid: asker, invitedBy: alice, message: '', createdAt: now(), expiresAt: 0 });
		await index.deleteInvite(gj, asker);
		expect(index.getInvite(gj, asker)).toBeUndefined();
		expect(index.listJoinRequests(gj)).toEqual([]);
	});

	test('removing a group takes everything indexed under it, and only that', async () => {
		const gone = 'did:plc:grp-gone';
		const kept = 'did:plc:grp-kept';
		for (const gd of [gone, kept]) {
			await index.putGroup(groupInput(gd));
			await role(gd, 'r', []);
			await member(gd, alice);
			await index.putInvite({ groupDid: gd, memberDid: bob, invitedBy: alice, message: '', createdAt: now(), expiresAt: 0 });
			await index.putJoinRequest({ groupDid: gd, memberDid: mod, message: '', createdAt: now() });
			const p = await post(gd, alice, { poll: pollJson(['a', 'b']) });
			await index.setPollVote(p, alice, 0, now());
			await index.putComment(commentInput(p, gd, alice, `${p}/c`));
			await index.putChannel(channelInput(`${gd}/ch`, gd));
			await index.putChannelMessage(message(`${gd}/ch`, gd, alice, `${gd}/m`));
			await t.sql`INSERT INTO social_channel_reads (channel_id, member_did, last_read_seq) VALUES (${gd + '/ch'}, ${alice}, 1)`;
			await index.putEvent(eventInput(`${gd}/ev`, gd));
			await rsvp(`${gd}/ev`, alice, 'going', false, 'code');
			await index.putMedia(mediaRow(`${gd}-media`, 'group', gd));
		}
		await index.deleteGroup(gone);
		expect(index.getGroup(gone)).toBeUndefined();
		expect(index.listRoles(gone)).toEqual([]);
		expect(index.listMembers(gone)).toEqual([]);
		expect(index.listMembershipsOf(alice).some((m) => m.groupDid === gone)).toBe(false);
		expect(index.getInvite(gone, bob)).toBeUndefined();
		expect(index.listJoinRequests(gone)).toEqual([]);
		expect(index.listChannels(gone)).toEqual([]);
		expect(index.listEvents(gone)).toEqual([]);
		expect(index.getRsvp(`${gone}/ev`, alice)).toBeUndefined();
		expect(index.getTicket(`${gone}/ev`, alice)).toBeUndefined();
		expect(await index.listPosts(gone)).toEqual([]);
		expect(await index.listComments(gone)).toEqual([]);
		expect(await index.listChannelMessages(`${gone}/ch`)).toEqual([]);
		expect(await count(`social_poll_votes WHERE group_did = '${gone}'`)).toBe(0);
		expect(await count(`social_channel_reads WHERE channel_id = '${gone}/ch'`)).toBe(0);
		// Files outlive the index's rows; only the routes delete them.
		expect(index.getMedia(`${gone}-media`)).toBeDefined();
		// The other group is untouched.
		expect(index.getGroup(kept)?.memberCount).toBe(1);
		expect(index.listChannels(kept)).toHaveLength(1);
		expect(index.getTicket(`${kept}/ev`, alice)?.code).toBe('code');
		expect(await index.listPosts(kept)).toHaveLength(1);
	});
});

function mediaRow(id: string, scopeKind: string, scopeId: string, createdAt = now()) {
	return {
		id,
		ownerDid: 'did:plc:alice',
		scopeKind,
		scopeId,
		kind: 'image',
		mime: 'image/jpeg',
		size: 1234,
		width: 10,
		height: 10,
		durationMs: 0,
		name: 'a.jpg',
		status: 'ready',
		error: '',
		encrypted: false,
		storageKey: `k/${id}`,
		thumbKey: '',
		sha256: '',
		compressed: false,
		createdAt,
		alt: ''
	};
}

// ---- Posts, polls, comments -------------------------------------------------------------------------

describe('posts', () => {
	const g = 'did:plc:grp-posts';
	const other = 'did:plc:grp-posts-other';
	const author = 'did:plc:poster';

	beforeAll(async () => {
		await index.putGroup(groupInput(g));
		await index.putGroup(groupInput(other));
	});

	test('a deleted post leaves a gap; an edit keeps seq; listPosts and getPost side by side', async () => {
		const gg = 'did:plc:grp-gap';
		await index.putGroup(groupInput(gg));
		const uris = [];
		for (let i = 1; i <= 4; i++) uris.push(await post(gg, author));
		await index.deletePost(uris[3]!);
		expect((await index.listPosts(gg)).map((p) => p.seq)).toEqual([1, 2, 3]);
		await index.putPost({ ...postInput(gg, author), uri: uris[2]!, text: 'edited' });
		expect(await index.getPost(uris[2]!)).toMatchObject({ seq: 3, text: 'edited' });
		// The next post does not reuse the deleted one's number.
		expect((await index.getPost(await post(gg, author)))?.seq).toBe(5);
		const [listed, one] = await Promise.all([index.listPosts(gg), index.getPost(uris[0]!)]);
		expect(listed.map((p) => p.uri).slice(0, 3)).toEqual(uris.slice(0, 3));
		expect(one?.uri).toBe(uris[0]!);
		expect(await index.listPosts('did:plc:no-such-group')).toEqual([]);
		expect(await index.getPost('at://missing')).toBeUndefined();
	});

	test("listPostsBy reads one author's posts across groups, and no one else's", async () => {
		const writer = 'did:plc:profile-author';
		const mine = [await post(g, writer), await post(other, writer)];
		await post(g, 'did:plc:profile-other');
		const listed = await index.listPostsBy(writer);
		expect(listed.map((p) => p.uri).sort()).toEqual(mine.sort());
		expect(await index.listPostsBy('did:plc:nobody')).toEqual([]);
	});

	test('a post is refused for a group the index does not hold, and never moves group', async () => {
		await expect(index.putPost(postInput('did:plc:no-group', author))).rejects.toThrow('Unknown group.');
		const uri = await post(g, author);
		await expect(index.putPost({ ...postInput(other, author), uri })).rejects.toThrow('A post cannot move to another group.');
		expect((await index.getPost(uri))?.groupDid).toBe(g);
	});

	test('an update keeps seq, commentCount and the tally whatever it says', async () => {
		const uri = await post(g, author, { poll: pollJson(['x', 'y']) });
		await index.setPollVote(uri, author, 1, now());
		await index.putComment(commentInput(uri, g, author, `${uri}/c1`));
		const before = (await index.getPost(uri))!;
		await index.putPost({ ...postInput(g, author), uri, text: 'edit', poll: before.poll, seq: 999, commentCount: 999, pollTally: '[9,9]' } as PostInput);
		expect(await index.getPost(uri)).toMatchObject({ text: 'edit', seq: before.seq, commentCount: 1, pollTally: '[0,1]' });
	});

	test('comments arriving before their post are counted when it arrives', async () => {
		const p = postInput(g, author);
		await index.putComment(commentInput(p.uri, g, author, `${p.uri}/early`));
		await index.putPost(p);
		expect((await index.getPost(p.uri))?.commentCount).toBe(1);
	});

	test('comments, replies, posts and whole groups go together', async () => {
		const gc = 'did:plc:grp-cascade';
		await index.putGroup(groupInput(gc));
		const p = await post(gc, author);
		await index.putComment(commentInput(p, gc, author, `${p}/a`));
		await index.putComment(commentInput(p, gc, author, `${p}/a/1`, `${p}/a`, 1));
		await index.putComment(commentInput(p, gc, author, `${p}/a/1/x`, `${p}/a/1`, 2));
		await index.putComment(commentInput(p, gc, author, `${p}/b`));
		// An edit is not another comment.
		await index.putComment({ ...commentInput(p, gc, author, `${p}/b`), text: 'edited' });
		expect((await index.getPost(p))?.commentCount).toBe(4);
		expect((await index.listComments(gc)).map((c) => c.uri).sort()).toEqual([`${p}/a`, `${p}/a/1`, `${p}/a/1/x`, `${p}/b`]);

		await index.deleteComment(`${p}/a`);
		expect((await index.getPost(p))?.commentCount).toBe(1);
		expect(await index.getComment(`${p}/a/1/x`)).toBeUndefined();
		expect((await index.getComment(`${p}/b`))?.text).toBe('edited');
		await index.deleteComment('at://never');

		await index.deletePost(p);
		expect(await index.getComment(`${p}/b`)).toBeUndefined();

		const p2 = await post(gc, author);
		await index.putChannel(channelInput(`${gc}/ch`, gc));
		await role(gc, 'r', []);
		await index.putJoinRequest({ groupDid: gc, memberDid: 'did:plc:someone', message: '', createdAt: now() });
		await index.deleteGroup(gc);
		expect(index.getGroup(gc)).toBeUndefined();
		expect(index.listMembers(gc)).toEqual([]);
		expect(index.listRoles(gc)).toEqual([]);
		expect(index.listChannels(gc)).toEqual([]);
		expect(index.listJoinRequests(gc)).toEqual([]);
		expect(await index.getPost(p2)).toBeUndefined();
	});

	test('setHidden finds the post, comment or channel message, and refuses anything else', async () => {
		const p = await post(g, author);
		await index.putComment(commentInput(p, g, author, `${p}/c`));
		await index.putChannel(channelInput(`${g}/hide-ch`, g));
		await index.putChannelMessage(message(`${g}/hide-ch`, g, author, `${g}/hide-m`));
		sink.clear();
		await index.setHidden(p, true);
		await index.setHidden(`${p}/c`, true);
		await index.setHidden(`${g}/hide-m`, true);
		expect((await index.getPost(p))?.hidden).toBe(true);
		expect((await index.getComment(`${p}/c`))?.hidden).toBe(true);
		expect((await index.getChannelMessage(`${g}/hide-m`))?.hidden).toBe(true);
		expect(sink.all()).toEqual([
			{ table: 'post', groupDid: g, postUri: p },
			{ table: 'comment', groupDid: g, postUri: p },
			{ table: 'channel_message', groupDid: g, channelId: `${g}/hide-ch` }
		]);
		await index.setHidden(p, false);
		expect((await index.getPost(p))?.hidden).toBe(false);
		await expect(index.setHidden('at://nothing/here', true)).rejects.toThrow('Nothing with that URI is indexed.');
	});
});

describe('polls', () => {
	const g = 'did:plc:grp-polls';
	const alice = 'did:plc:poll-alice';
	const bob = 'did:plc:poll-bob';

	beforeAll(async () => {
		await index.putGroup(groupInput(g));
		await member(g, alice);
		await member(g, bob);
	});

	test('votes are tallied on the post', async () => {
		const uri = await post(g, alice, { text: 'Which park?', poll: pollJson(['Holly', 'Dolores']) });
		expect((await index.getPost(uri))?.pollTally).toBe('[0,0]');
		await index.setPollVote(uri, alice, 0, now());
		await index.setPollVote(uri, bob, 0, now());
		await index.setPollVote(uri, bob, 1, now());
		expect((await index.getPost(uri))?.pollTally).toBe('[1,1]');
		expect([...(await t.sql`SELECT voter_did, option FROM social_poll_votes WHERE post_uri = ${uri} ORDER BY voter_did`)]).toEqual([
			{ voterDid: alice, option: 0 },
			{ voterDid: bob, option: 1 }
		]);

		// Taking a vote back, and an edit that keeps the options, keep the tally right.
		await index.setPollVote(uri, bob, null, now());
		await index.putPost(postInput(g, alice, { uri, text: 'Which park on Sunday?', poll: (await index.getPost(uri))!.poll }));
		expect((await index.getPost(uri))?.pollTally).toBe('[1,0]');
		// Changing the options drops the votes.
		await index.putPost(postInput(g, alice, { uri, text: 'Which park on Sunday?', poll: pollJson(['Holly', 'Alamo']) }));
		expect((await index.getPost(uri))?.pollTally).toBe('[0,0]');
		expect(await count(`social_poll_votes WHERE post_uri = '${uri}'`)).toBe(0);
	});

	test('refusals, in order: no poll, hidden, closed (by the time given or the clock), no such option', async () => {
		const closed = await post(g, alice, { poll: pollJson(['A', 'B'], now() - 1) });
		const open = await post(g, alice, { poll: pollJson(['A', 'B']) });
		const plain = await post(g, alice);
		const hidden = await post(g, alice, { poll: pollJson(['A', 'B'], now() - 1), hidden: true });
		await expect(index.setPollVote('at://missing', bob, 0, now())).rejects.toThrow('That post has no poll.');
		await expect(index.setPollVote(plain, bob, 0, now())).rejects.toThrow('That post has no poll.');
		// Hidden is said before closed.
		await expect(index.setPollVote(hidden, bob, 9, now())).rejects.toThrow('This post has been hidden by the moderators.');
		await expect(index.setPollVote(closed, bob, 9, now())).rejects.toThrow('This poll has closed.');
		// A time before the end that the clock has already passed is closed too.
		const endsSoon = await post(g, alice, { poll: pollJson(['A', 'B'], now() + 10) });
		clock.now += 20;
		await expect(index.setPollVote(endsSoon, bob, 0, now() - 15)).rejects.toThrow('This poll has closed.');
		await expect(index.setPollVote(open, bob, 2, now())).rejects.toThrow('That poll has no such option.');
		await expect(index.setPollVote(open, bob, -1, now())).rejects.toThrow('That poll has no such option.');
		expect(await count(`social_poll_votes WHERE voter_did = '${bob}'`)).toBe(0);
	});

	test('deleting the post or the group takes the votes with it; leaving the group does not', async () => {
		const uri = await post(g, alice, { poll: pollJson(['A', 'B']) });
		await index.setPollVote(uri, bob, 1, now());
		await index.deletePost(uri);
		expect(await count(`social_poll_votes WHERE post_uri = '${uri}'`)).toBe(0);
		const h = 'did:plc:grp-polls-left';
		await index.putGroup(groupInput(h));
		await member(h, bob);
		const kept = await post(h, bob, { poll: pollJson(['A', 'B']) });
		await index.setPollVote(kept, bob, 0, now());
		// The views stop showing a vote in a private group someone left; the vote itself stays.
		await index.deleteMembership(h, bob);
		expect(await count(`social_poll_votes WHERE post_uri = '${kept}'`)).toBe(1);
		await index.deleteGroup(h);
		expect(await count(`social_poll_votes WHERE group_did = '${h}'`)).toBe(0);
	});
});

// ---- Channels ----------------------------------------------------------------------------------------

describe('channels', () => {
	const g = 'did:plc:grp-channels';
	const ranger = 'did:plc:ranger';
	const open = `at:space/${g}/space.dogpark.channel/open`;
	const closed = `at:space/${g}/space.dogpark.channel/rangers`;

	beforeAll(async () => {
		await index.putGroup(groupInput(g));
		await member(g, ranger, ['member', 'ranger']);
		await index.putChannel(channelInput(open, g));
		await index.putChannel(channelInput(closed, g, '["ranger"]'));
		for (const ch of [open, closed]) for (let i = 1; i <= 3; i++) await index.putChannelMessage(message(ch, g, ranger, `${ch}/m${i}`, 1000 * i));
	});

	test('messages take the channel’s next seq; an update keeps it; the channel keeps its counters', async () => {
		expect(index.getChannel(open)).toMatchObject({ messageSeq: 3, lastMessageAt: 3000 });
		expect((await index.getChannelMessage(`${open}/m2`))?.seq).toBe(2);
		expect(await index.getChannelMessage('at://missing')).toBeUndefined();
		expect((await index.listChannelMessages(open)).map((m) => m.seq)).toEqual([1, 2, 3]);
		expect((await index.listChannelMessages(closed)).every((m) => m.channelId === closed)).toBe(true);
		expect(index.listChannels(g).map((c) => c.id).sort()).toEqual([open, closed].sort());

		// A message indexed late does not make the channel look older.
		await index.putChannelMessage(message(open, g, ranger, `${open}/late`, 500));
		expect(index.getChannel(open)).toMatchObject({ messageSeq: 4, lastMessageAt: 3000 });
		await index.putChannelMessage({ ...message(open, g, ranger, `${open}/m2`), text: 'edited' });
		expect(await index.getChannelMessage(`${open}/m2`)).toMatchObject({ seq: 2, text: 'edited' });
		// Renaming the channel keeps its counters.
		await index.putChannel({ ...channelInput(open, g), name: 'Open', messageSeq: 0, lastMessageAt: 0 } as ChannelInput);
		expect(index.getChannel(open)).toMatchObject({ name: 'Open', messageSeq: 4, lastMessageAt: 3000 });
	});

	test('a message takes its channel’s group, never moves channel, and needs a channel', async () => {
		await index.putChannelMessage({ ...message(open, 'did:plc:wrong', ranger, `${open}/regrouped`) });
		expect((await index.getChannelMessage(`${open}/regrouped`))?.groupDid).toBe(g);
		await expect(index.putChannelMessage(message(closed, g, ranger, `${open}/m1`))).rejects.toThrow('A message cannot move to another channel.');
		await expect(index.putChannelMessage(message('no-such-channel', g, ranger, `${g}/nowhere`))).rejects.toThrow('Unknown channel.');
		await index.deleteChannelMessage(`${open}/regrouped`);
		expect(await index.getChannelMessage(`${open}/regrouped`)).toBeUndefined();
	});

	test('a channel moved to another group is found under the new one', async () => {
		const moving = `${g}/moving`;
		await index.putChannel(channelInput(moving, g));
		await index.putChannel(channelInput(moving, 'did:plc:grp-channels-2'));
		expect(index.listChannels(g).some((c) => c.id === moving)).toBe(false);
		expect(index.listChannels('did:plc:grp-channels-2').map((c) => c.id)).toEqual([moving]);
		// A change naming only the old group finds it through the copy.
		await index.refresh([{ table: 'channel', groupDid: g }]);
		expect(index.getChannel(moving)?.groupDid).toBe('did:plc:grp-channels-2');
		await index.deleteChannel(moving);
	});

	test('deleting a channel removes its messages and read markers', async () => {
		await t.sql`INSERT INTO social_channel_reads (channel_id, member_did, last_read_seq) VALUES (${open}, ${ranger}, 3)`;
		await index.deleteChannel(open);
		expect(index.getChannel(open)).toBeUndefined();
		expect(await index.getChannelMessage(`${open}/m1`)).toBeUndefined();
		expect(await count(`social_channel_reads WHERE channel_id = '${open}'`)).toBe(0);
		expect(index.getChannel(closed)).toBeDefined();
	});
});

// ---- Events, RSVPs, tickets ------------------------------------------------------------------------------

describe('events', () => {
	const g = 'did:plc:grp-events';
	const host = 'did:plc:host';
	const fan = 'did:plc:fan';
	const shy = 'did:plc:shy';
	const guest = 'did:plc:guest';
	const ev = `at://${g}/space.dogpark.event/e1`;
	const second = `at://${g}/space.dogpark.event/e2`;

	beforeAll(async () => {
		await index.putGroup(groupInput(g));
		for (const d of [host, fan, shy]) await member(g, d);
		await index.putEvent(eventInput(ev, g, { hosts: JSON.stringify([host]), shareToken: 'share-token-1' }));
		await index.putEvent(eventInput(second, g, { showAttendees: false, shareToken: 'share-token-2' }));
		await rsvp(ev, fan, 'going', false, 'ticket-fan');
		await rsvp(ev, shy, 'declined');
		await rsvp(ev, guest, 'interested', true);
		await rsvp(second, fan, 'going', false, 'ticket-fan-2');
		await rsvp(second, shy, 'interested');
		await rsvp(second, guest, 'going', true, 'ticket-guest-2');
	});

	test('share tokens must be unique', async () => {
		await expect(index.putEvent(eventInput(`at://${g}/space.dogpark.event/e3`, g, { shareToken: 'share-token-1' }))).rejects.toThrow(
			'That share token is already in use.'
		);
		expect(index.getEvent(`at://${g}/space.dogpark.event/e3`)).toBeUndefined();
		expect(index.getEventByShareToken('share-token-2')?.uri).toBe(second);
		expect(index.getEventByShareToken('')).toBeUndefined();
		expect(index.getEventByShareToken('nope')).toBeUndefined();
		// An event keeps its own token on an update, and many events have none.
		await index.putEvent(eventInput(ev, g, { hosts: JSON.stringify([host]), shareToken: 'share-token-1', name: 'Walk!' }));
		await index.putEvent(eventInput(`at://${g}/space.dogpark.event/n1`, g));
		await index.putEvent(eventInput(`at://${g}/space.dogpark.event/n2`, g));
		expect(index.getEvent(ev)).toMatchObject({ name: 'Walk!', goingCount: 1 });
	});

	test('tickets, check-in and goingCount', async () => {
		expect(index.getEvent(ev)?.goingCount).toBe(1);
		expect(index.getTicket(ev, fan)).toMatchObject({ code: 'ticket-fan', issuedAt: now() });
		expect(index.listRsvps(ev).map((r) => r.attendeeDid).sort()).toEqual([fan, guest, shy].sort());

		// Going needs a ticket code; a repeat keeps the existing code.
		await expect(rsvp(ev, shy, 'going')).rejects.toThrow('A ticket code is required for going.');
		await expect(rsvp(ev, shy, 'maybe')).rejects.toThrow('Unknown RSVP status.');
		await expect(rsvp('at://no-event', shy, 'going', false, 'x')).rejects.toThrow('Unknown event.');
		await rsvp(ev, fan, 'going', false, 'another-code');
		expect(index.getTicket(ev, fan)?.code).toBe('ticket-fan');
		expect(index.getEvent(ev)?.goingCount).toBe(1);

		await index.checkIn(ev, fan, host, 1000);
		await index.checkIn(ev, fan, host, 2000);
		expect(index.getRsvp(ev, fan)).toMatchObject({ checkedInAt: 1000, checkedInBy: host });
		await expect(index.checkIn(ev, shy, host, 1000)).rejects.toThrow('This person has no ticket for the event.');
		await expect(index.checkIn(ev, 'did:plc:nobody', host, 1000)).rejects.toThrow('This person has no ticket for the event.');
		// Answering going again keeps the check-in.
		await rsvp(ev, fan, 'going', false, '');
		expect(index.getRsvp(ev, fan)?.checkedInAt).toBe(1000);
		await index.undoCheckIn(ev, fan);
		expect(index.getRsvp(ev, fan)).toMatchObject({ checkedInAt: 0, checkedInBy: '' });
		await index.undoCheckIn(ev, fan);
		await index.checkIn(ev, fan, host, 3000);

		// Leaving "going" removes the ticket and the check-in.
		await rsvp(ev, fan, 'interested');
		expect(index.getTicket(ev, fan)).toBeUndefined();
		expect(index.getRsvp(ev, fan)?.checkedInAt).toBe(0);
		expect(index.getEvent(ev)?.goingCount).toBe(0);

		await rsvp(ev, fan, 'going', false, 'ticket-fan-new');
		expect(index.getEvent(ev)?.goingCount).toBe(1);
		expect(index.getTicket(ev, fan)?.code).toBe('ticket-fan-new');
		await index.deleteRsvp(ev, fan);
		expect(index.getEvent(ev)?.goingCount).toBe(0);
		expect(index.getTicket(ev, fan)).toBeUndefined();
		expect(index.getRsvp(ev, fan)).toBeUndefined();
		await index.deleteRsvp(ev, fan);
	});

	test("removing a member drops their RSVPs and tickets in the group's events, not a guest's", async () => {
		expect(index.getTicket(second, fan)).toBeDefined();
		expect(index.getEvent(second)?.goingCount).toBe(2);
		await index.putChannel(channelInput(`${g}/ch`, g));
		await t.sql`INSERT INTO social_channel_reads (channel_id, member_did, last_read_seq) VALUES (${g + '/ch'}, ${fan}, 1), (${g + '/ch'}, ${shy}, 1)`;
		await index.deleteMembership(g, fan);
		expect(index.getTicket(second, fan)).toBeUndefined();
		expect(index.getRsvp(second, fan)).toBeUndefined();
		expect(index.getEvent(second)?.goingCount).toBe(1);
		expect(index.getGroup(g)?.memberCount).toBe(2);
		expect(await count(`social_channel_reads WHERE member_did = '${fan}'`)).toBe(0);
		expect(await count(`social_channel_reads WHERE member_did = '${shy}'`)).toBe(1);
		// A guest who was never a member keeps their answer; so does one who answered as a guest.
		expect(index.getRsvp(ev, guest)).toBeDefined();
		await member(g, guest);
		await index.deleteMembership(g, guest);
		expect(index.getTicket(second, guest)?.code).toBe('ticket-guest-2');
		// Removing someone who is not a member changes nothing.
		await index.deleteMembership(g, 'did:plc:never-joined');
		expect(index.getGroup(g)?.memberCount).toBe(2);
	});

	test('deleting an event removes its RSVPs and tickets', async () => {
		await rsvp(ev, shy, 'going', false, 'ticket-shy');
		await index.deleteEvent(ev);
		expect(index.getEvent(ev)).toBeUndefined();
		expect(index.listRsvps(ev)).toEqual([]);
		expect(index.getTicket(ev, shy)).toBeUndefined();
		expect(index.getEventByShareToken('share-token-1')).toBeUndefined();
		expect(await count(`social_rsvps WHERE event_uri = '${ev}'`)).toBe(0);
	});
});

// ---- Media -------------------------------------------------------------------------------------------

describe('media', () => {
	test('by ID and by scope', async () => {
		await index.putMedia(mediaRow('m-1', 'group', 'did:plc:scope', 2));
		await index.putMedia(mediaRow('m-2', 'group', 'did:plc:scope', 1));
		await index.putMedia(mediaRow('m-3', 'chat', 'did:plc:scope', 3));
		expect(index.listMediaIn('group', 'did:plc:scope').map((m) => m.id)).toEqual(['m-2', 'm-1']);
		await index.putMedia({ ...mediaRow('m-1', 'profile', 'did:plc:alice'), alt: 'moved' });
		expect(index.listMediaIn('group', 'did:plc:scope').map((m) => m.id)).toEqual(['m-2']);
		expect(index.getMedia('m-1')?.alt).toBe('moved');
		await index.deleteMedia('m-2');
		expect(index.getMedia('m-2')).toBeUndefined();
		expect(index.listMediaIn('group', 'did:plc:scope')).toEqual([]);
	});
});

// ---- Notifications and settings --------------------------------------------------------------------------

describe('notifications', () => {
	const actor = 'did:plc:actor';
	const item = (recipientDid: string, preview: string, over: Partial<NotificationInput> = {}): NotificationInput => ({
		recipientDid,
		kind: 'comment',
		actorDid: actor,
		groupDid: '',
		subjectUri: 'at://x',
		preview,
		createdAt: now(),
		...over
	});
	const stored = (did: string) => t.sql<{ preview: string; postUri: string; readAt: number }[]>`
		SELECT preview, post_uri, read_at FROM social_notifications WHERE recipient_did = ${did} ORDER BY id
	`;

	test('notify skips the actor and pushes', async () => {
		const me = 'did:plc:notified';
		const pushed: NotificationRow[] = [];
		const stop = index.onNotification((row) => pushed.push(row));
		await index.notify([item(me, 'a'), item(actor, 'self'), item(me, 'b')]);
		await index.notify([{ ...item(me, 'c'), postUri: 'at://the-post' }]);
		await index.notify([]);
		expect((await stored(me)).map((n) => [n.preview, n.postUri, n.readAt])).toEqual([
			['a', '', 0],
			['b', '', 0],
			['c', 'at://the-post', 0]
		]);
		expect(pushed.map((n) => n.preview)).toEqual(['a', 'b', 'c']);
		expect(typeof pushed[0]!.id).toBe('bigint');
		stop();
		await index.notify([item(me, 'd')]);
		expect(pushed).toHaveLength(3);
	});



	test('a write that rolls back stores nothing and tells no listener', async () => {
		const pushed: string[] = [];
		const stop = index.onNotification((row) => pushed.push(row.preview));
		sink.clear();
		// Postgres refuses a NUL in text, so the second item fails the transaction the first is in.
		await expect(index.notify([item('did:plc:rolled', 'first'), item('did:plc:rolled\u0000', 'second')])).rejects.toThrow();
		expect([...(await stored('did:plc:rolled'))]).toEqual([]);
		expect(pushed).toEqual([]);
		expect(sink.all()).toEqual([]);
		expect(index.isConnected()).toBe(true);
		stop();
	});

	test('a listener that throws breaks neither the write nor the other listeners', async () => {
		const heard: string[] = [];
		const stops = [
			index.onNotification(() => {
				throw new Error('listener failed');
			}),
			index.onNotification((row) => heard.push(row.preview))
		];
		await index.notify([item('did:plc:listened', 'still')]);
		expect(heard).toEqual(['still']);
		for (const stop of stops) stop();
	});

	test('settings: stored, changed, deleted when set back to the defaults', async () => {
		const a = 'did:plc:settingsa';
		await index.setNotifySetting(a, 'group', 'did:plc:g', '{"posts":"push"}', now());
		await index.setNotifySetting(a, 'chat', 'chat-1', '{"push":false}', now());
		await index.setNotifySetting('did:plc:settingsb', 'group', 'did:plc:g', '{"posts":"app"}', now());
		expect(index.getNotifySetting(a, 'group', 'did:plc:g')).toMatchObject({ id: `${a}#group#did:plc:g`, settings: '{"posts":"push"}' });
		expect(index.getNotifySetting(a, 'event', 'at://none')).toBeUndefined();
		await index.setNotifySetting(a, 'group', 'did:plc:g', '{"posts":"off"}', now());
		expect(index.getNotifySetting(a, 'group', 'did:plc:g')?.settings).toBe('{"posts":"off"}');
		await index.setNotifySetting(a, 'group', 'did:plc:g', '', now());
		expect(index.getNotifySetting(a, 'group', 'did:plc:g')).toBeUndefined();
		expect(index.getNotifySetting(a, 'chat', 'chat-1')?.settings).toBe('{"push":false}');
		await index.setNotifySetting(a, 'group', 'did:plc:g', '', now());
	});
});

// ---- whenSettled, events, refresh ------------------------------------------------------------------------

describe('whenSettled', () => {
	test('runs its step once the writes sent before it show in the reads', async () => {
		const did = 'did:plc:settled';
		const sent = user(did);
		// Sent, not yet committed: a read now finds nothing, and a writer would wrongly think the row free.
		expect(index.getUser(did)).toBeUndefined();
		const order: string[] = [];
		const first = index.whenSettled(() => {
			order.push('first');
			const seen = index.getUser(did)?.did;
			// A write sent from inside a step makes the next step wait for it too.
			return index.putUser({ ...index.getUser(did)!, displayName: 'Settled' }).then(() => seen);
		});
		const second = index.whenSettled(() => {
			order.push('second');
			return index.getUser(did)?.displayName;
		});
		expect(order).toEqual([]);
		expect(await first).toBe(did);
		expect(await second).toBe('Settled');
		expect(order).toEqual(['first', 'second']);
		await sent;
		// With nothing on its way the step runs at once, and what it throws comes back as a rejection.
		let ran = false;
		const idle = index.whenSettled(() => {
			ran = true;
		});
		expect(ran).toBe(true);
		await idle;
		await expect(
			index.whenSettled(() => {
				throw new Error('step failed');
			})
		).rejects.toThrow('step failed');
	});

	test('waits for a write that fails, and for a refresh', async () => {
		const failing = index.putUser({ did: 'did:plc:bad\u0000', handle: '', displayName: '', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
		const refreshing = index.refresh([{ table: 'user', did: 'did:plc:settled' }]);
		let ran = false;
		const step = index.whenSettled(() => (ran = true));
		expect(ran).toBe(false);
		await expect(failing).rejects.toThrow();
		await refreshing;
		expect(await step).toBe(true);
	});
});

describe('events for the push service', () => {
	test('feed hands rows to the listeners; a listener that throws does not stop the others', () => {
		const notes: bigint[] = [];
		const chats: string[] = [];
		const stops = [
			index.onNotification(() => {
				throw new Error('boom');
			}),
			index.onNotification((row) => notes.push(row.id)),
			index.onChatMessage(() => {
				throw new Error('boom');
			}),
			index.onChatMessage((row) => chats.push(row.id))
		];
		index.feed.notification({ id: 7n, recipientDid: 'a', kind: 'chatAdded', actorDid: 'b', groupDid: '', subjectUri: 'c', preview: '', createdAt: 1, readAt: 0, postUri: '' });
		index.feed.chatMessage({ id: 'chat#1', chatId: 'chat', seq: 1, senderDid: 'b', epoch: 1, nonce: 'n', ciphertext: 'x', createdAt: 1, deleted: false });
		expect(notes).toEqual([7n]);
		expect(chats).toEqual(['chat#1']);
		for (const stop of stops) stop();
		index.feed.chatMessage({ id: 'chat#2', chatId: 'chat', seq: 2, senderDid: 'b', epoch: 1, nonce: 'n', ciphertext: 'x', createdAt: 1, deleted: false });
		expect(chats).toEqual(['chat#1']);
	});
});

describe('refresh', () => {
	test("brings in the hub's chat member changes, added and removed", async () => {
		const chat = 'chat-refresh-1';
		await t.sql`INSERT INTO social_chats (id, kind) VALUES (${chat}, 'group')`;
		await t.sql`
			INSERT INTO social_chat_members (chat_id, member_did, role, joined_at) VALUES
				(${chat}, 'did:plc:ann', 'owner', 1), (${chat}, 'did:plc:ben', 'member', 2)
		`;
		expect(index.listChatMembers(chat)).toEqual([]);
		await index.refresh([{ table: 'chat_member', chatId: chat, did: 'did:plc:ann' }, { table: 'chat', chatId: chat }]);
		expect(index.listChatMembers(chat).map((m) => m.memberDid)).toEqual(['did:plc:ann']);
		await index.refresh([{ table: 'chat_member', chatId: chat }]);
		expect(index.listChatMembers(chat).map((m) => m.memberDid)).toEqual(['did:plc:ann', 'did:plc:ben']);
		expect(index.getChatMember(chat, 'did:plc:ann')?.role).toBe('owner');

		await t.sql`UPDATE social_chat_members SET role = 'admin' WHERE chat_id = ${chat} AND member_did = 'did:plc:ben'`;
		await t.sql`DELETE FROM social_chat_members WHERE chat_id = ${chat} AND member_did = 'did:plc:ann'`;
		await index.refresh([{ table: 'chat_member', chatId: chat, did: 'did:plc:ann' }, { table: 'chat_member', chatId: chat, did: 'did:plc:ben' }]);
		expect(index.listChatMembers(chat).map((m) => [m.memberDid, m.role])).toEqual([['did:plc:ben', 'admin']]);
		// A whole chat removed.
		await t.sql`DELETE FROM social_chats WHERE id = ${chat}`;
		await index.refresh([{ table: 'chat', chatId: chat }, { table: 'chat_member', chatId: chat }]);
		expect(index.listChatMembers(chat)).toEqual([]);
		// Changes to tables the copy does not hold are nothing to read.
		await index.refresh([{ table: 'chat_message', chatId: chat }, { table: 'notification', did: 'did:plc:ann' }]);
	});

	test('works for any held table it is told about', async () => {
		await t.sql`INSERT INTO social_users (did, handle) VALUES ('did:plc:from-elsewhere', 'elsewhere.test')`;
		await index.refresh([{ table: 'user', did: 'did:plc:from-elsewhere' }]);
		expect(index.getUserByHandle('elsewhere.test')?.did).toBe('did:plc:from-elsewhere');
	});
});

// ---- Changes published --------------------------------------------------------------------------------------

describe('what reaches the hub', () => {
	test('changes are published once per write, after the copy shows the write', async () => {
		const seen: (number | undefined)[] = [];
		const watching = await createPgServiceIndex({
			db: t.sql,
			changes: { publish: () => seen.push(watching.getGroup('did:plc:grp-published')?.memberCount) },
			now,
			log: keptLog()
		});
		await watching.putGroup(groupInput('did:plc:grp-published'));
		await watching.putMembership({ groupDid: 'did:plc:grp-published', memberDid: 'did:plc:a', roles: '[]', joinedAt: 0, confirmed: true });
		expect(seen).toEqual([0, 1]);
		await watching.close();
		await index.refresh([{ table: 'group', groupDid: 'did:plc:grp-published' }, { table: 'membership', groupDid: 'did:plc:grp-published' }]);
	});

	test('a sink that throws is logged; the write still resolves', async () => {
		const log = keptLog();
		const throwing = await createPgServiceIndex({
			db: t.sql,
			changes: {
				publish: () => {
					throw new Error('hub down');
				}
			},
			now,
			log
		});
		await throwing.putUser({ did: 'did:plc:sinkless', handle: '', displayName: '', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
		expect(throwing.getUser('did:plc:sinkless')).toBeDefined();
		expect(log.lines.map((l) => l.message)).toEqual(['social index: publishing changes failed']);
		await throwing.close();
		await index.refresh([{ table: 'user', did: 'did:plc:sinkless' }]);
	});
});
