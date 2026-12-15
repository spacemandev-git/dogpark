/**
 * `PgServiceIndex` under interleaved requests (one process, many writes on their way at once, each
 * on its own connection), when the database goes away, and when it is closed. After each test the
 * copy is held to the database.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type postgres from 'postgres';
import type { GroupInput, PostInput } from '@dogpark/index';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { noopSink } from '../db/index.ts';
import { createPgServiceIndex, heldCopy, type PgServiceIndex } from './index.ts';
import { expectCopyMatches, keptLog } from './testing.ts';

let t: TestDb;
let wide: postgres.Sql;
let index: PgServiceIndex;
let log: ReturnType<typeof keptLog>;
const now = () => Date.UTC(2026, 5, 1, 12);

beforeAll(async () => {
	t = await createTestDb('social_index_concurrency');
	// Enough connections that concurrent writes really run side by side.
	wide = createSql(t.url, { max: 12 });
	log = keptLog();
	index = await createPgServiceIndex({ db: wide, changes: noopSink, now, log });
});
afterEach(async () => {
	await expectCopyMatches(index, t.sql);
});
afterAll(async () => {
	await index?.close();
	await wide?.end({ timeout: 2 });
	await t?.drop();
});

const group = (did: string): GroupInput => ({
	did,
	handle: '',
	name: did,
	description: '',
	avatarUrl: '',
	bannerUrl: '',
	visibility: 'public',
	joinPolicy: 'open',
	listed: true,
	createdAt: 0,
	updatedAt: 0,
	area: '',
	createGroups: ''
});
const postInput = (groupDid: string, uri: string): PostInput => ({
	uri,
	groupDid,
	authorDid: 'did:plc:author',
	text: uri,
	facets: '[]',
	media: '[]',
	embed: '',
	createdAt: 0,
	editedAt: 0,
	hidden: false,
	poll: ''
});
const membership = (groupDid: string, memberDid: string, roles = '["member"]') => ({ groupDid, memberDid, roles, joinedAt: 0, confirmed: true });

describe('writes on their way at once', () => {
	test('two posts to one group get distinct, consecutive seqs, and both show', async () => {
		const g = 'did:plc:race-posts';
		await index.putGroup(group(g));
		await Promise.all([index.putPost(postInput(g, 'at://a/post/1')), index.putPost(postInput(g, 'at://a/post/2'))]);
		const seqs = (await index.listPosts(g)).map((p) => p.seq).sort();
		expect(seqs).toEqual([1, 2]);
		expect(index.getGroup(g)?.postSeq).toBe(2);
		// And twenty at once.
		await Promise.all(Array.from({ length: 20 }, (_, i) => index.putPost(postInput(g, `at://a/post/x${i}`))));
		expect((await index.listPosts(g)).map((p) => p.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
		expect(index.getGroup(g)?.postSeq).toBe(22);
	});

	test('the same new post written twice at once is one post, at one seq', async () => {
		const g = 'did:plc:race-same-post';
		await index.putGroup(group(g));
		await Promise.all([index.putPost(postInput(g, 'at://a/post/same')), index.putPost({ ...postInput(g, 'at://a/post/same'), text: 'second' })]);
		const posts = await index.listPosts(g);
		expect(posts).toHaveLength(1);
		expect(posts[0]!.seq).toBe(1);
		expect(index.getGroup(g)?.postSeq).toBe(1);
	});

	test('channel messages too', async () => {
		const g = 'did:plc:race-channel';
		await index.putChannel({ id: 'race-ch', groupDid: g, name: '', description: '', readRoles: '[]', createdAt: 0 });
		const message = (n: number) => ({ uri: `at://a/msg/${n}`, channelId: 'race-ch', groupDid: g, authorDid: 'a', text: '', facets: '', media: '', embed: '', replyTo: '', createdAt: n, editedAt: 0, hidden: false });
		await Promise.all(Array.from({ length: 10 }, (_, i) => index.putChannelMessage(message(i + 1))));
		expect((await index.listChannelMessages('race-ch')).map((m) => m.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
		expect(index.getChannel('race-ch')).toMatchObject({ messageSeq: 10, lastMessageAt: 10 });
	});

	test('many members joining at once are all counted', async () => {
		const g = 'did:plc:race-members';
		await index.putGroup(group(g));
		await Promise.all(Array.from({ length: 25 }, (_, i) => index.putMembership(membership(g, `did:plc:m${i}`))));
		expect(index.getGroup(g)?.memberCount).toBe(25);
		await Promise.all(Array.from({ length: 10 }, (_, i) => index.deleteMembership(g, `did:plc:m${i}`)));
		expect(index.getGroup(g)?.memberCount).toBe(15);
		expect(index.listMembers(g)).toHaveLength(15);
	});

	test('a membership put racing its removal leaves the copy equal to the database', async () => {
		const g = 'did:plc:race-join-leave';
		await index.putGroup(group(g));
		await index.putEvent({
			uri: 'at://race/event',
			groupDid: g,
			name: '',
			description: '',
			bannerUrl: '',
			startsAt: 0,
			endsAt: 0,
			timezone: '',
			location: '',
			showAttendees: true,
			shareable: false,
			requiresApproval: false,
			capacity: 0,
			hosts: '[]',
			shareToken: '',
			createdBy: '',
			createdAt: 0,
			updatedAt: 0,
			cancelled: false
		});
		for (let round = 0; round < 15; round++) {
			const who = `did:plc:racer${round % 3}`;
			await index.setRsvp({ eventUri: 'at://race/event', attendeeDid: who, status: 'going', isGuest: false, updatedAt: round, ticketCode: `t${round}` });
			const writes = [
				index.putMembership(membership(g, who, round % 2 ? '["member"]' : '["member","mod"]')),
				index.deleteMembership(g, who),
				index.putMembership(membership(g, who)),
				index.deleteMembership(g, who)
			];
			if (round % 2) writes.reverse();
			await Promise.all(writes);
			await expectCopyMatches(index, t.sql);
		}
		const [db] = await t.sql<{ memberCount: number; goingCount: number }[]>`
			SELECT g.member_count, e.going_count FROM social_groups g, social_events e WHERE g.did = ${g} AND e.uri = 'at://race/event'
		`;
		expect(index.getGroup(g)?.memberCount).toBe(db!.memberCount);
		expect(index.getEvent('at://race/event')?.goingCount).toBe(db!.goingCount);
	});

	test('RSVPs to one event at once keep goingCount', async () => {
		const g = 'did:plc:race-rsvps';
		await index.putEvent({
			uri: 'at://race/rsvps',
			groupDid: g,
			name: '',
			description: '',
			bannerUrl: '',
			startsAt: 0,
			endsAt: 0,
			timezone: '',
			location: '',
			showAttendees: true,
			shareable: false,
			requiresApproval: false,
			capacity: 0,
			hosts: '[]',
			shareToken: '',
			createdBy: '',
			createdAt: 0,
			updatedAt: 0,
			cancelled: false
		});
		await Promise.all(
			Array.from({ length: 20 }, (_, i) =>
				index.setRsvp({ eventUri: 'at://race/rsvps', attendeeDid: `did:plc:r${i}`, status: i % 4 ? 'going' : 'interested', isGuest: false, updatedAt: i, ticketCode: `c${i}` })
			)
		);
		expect(index.getEvent('at://race/rsvps')?.goingCount).toBe(15);
		expect(index.listRsvps('at://race/rsvps')).toHaveLength(20);
	});

	test('reads stay synchronous and right while writes are on their way', async () => {
		const g = 'did:plc:race-reads';
		await index.putGroup(group(g));
		const pending = Array.from({ length: 10 }, (_, i) => index.putMembership(membership(g, `did:plc:reader${i}`)));
		// Before any has resolved the copy may show some, never a half-applied one.
		for (const m of index.listMembers(g)) expect(m.groupDid).toBe(g);
		await Promise.all(pending);
		expect(index.listMembers(g)).toHaveLength(10);
	});
});

/** The writes run again after Postgres broke a deadlock, logged by the index. */
const conflictsLogged = () => log.lines.filter((l) => l.message.includes('lock conflict')).length;

const eventInput = (groupDid: string, uri: string) => ({
	uri,
	groupDid,
	name: uri,
	description: '',
	bannerUrl: '',
	startsAt: 0,
	endsAt: 0,
	timezone: '',
	location: '',
	showAttendees: true,
	shareable: false,
	requiresApproval: false,
	capacity: 0,
	hosts: '[]',
	shareToken: '',
	createdBy: 'did:plc:author',
	createdAt: 0,
	updatedAt: 0,
	cancelled: false
});

describe('lock order', () => {
	// Each of these met in a deadlock before the writes took their locks parent first: Postgres
	// aborted one of the two, and the write failed. They must neither fail nor deadlock (a deadlock
	// would be run again, and logged).

	test('removing a member while they answer the group’s events', async () => {
		const g = 'did:plc:lock-rsvps';
		const who = 'did:plc:lock-attendee';
		const events = Array.from({ length: 6 }, (_, i) => `at://lock/e${i}`);
		// An index of its own on four connections: the writes queue for them, which is the
		// interleaving that met in a deadlock most often.
		const narrow = createSql(t.url, { max: 4 });
		const narrowLog = keptLog();
		const own = await createPgServiceIndex({ db: narrow, changes: noopSink, now, log: narrowLog });
		const failures: string[] = [];
		try {
			await own.putGroup(group(g));
			for (const e of events) await own.putEvent(eventInput(g, e));
			for (let i = 0; i < 25; i++) {
				await own.putMembership(membership(g, who));
				for (const e of events) await own.setRsvp({ eventUri: e, attendeeDid: who, status: 'going', isGuest: false, updatedAt: i, ticketCode: `t${i}` });
				// The removal takes every RSVP of theirs while each event is being answered again.
				const results = await Promise.allSettled([
					own.deleteMembership(g, who),
					...events.map((e, n) =>
						n === 1
							? own.deleteRsvp(e, who)
							: own.setRsvp({ eventUri: e, attendeeDid: who, status: n % 2 ? 'interested' : 'declined', isGuest: false, updatedAt: i + 0.5, ticketCode: '' })
					)
				]);
				for (const r of results) if (r.status === 'rejected') failures.push(String((r.reason as Error).message));
			}
		} finally {
			await own.close();
			await narrow.end({ timeout: 2 });
		}
		expect(failures).toEqual([]);
		expect(narrowLog.lines.filter((l) => l.message.includes('lock conflict'))).toEqual([]);
		// The shared index did not see these writes.
		await index.refresh([
			{ table: 'group', groupDid: g },
			{ table: 'membership', groupDid: g },
			...events.flatMap((eventUri) => [{ table: 'event' as const, groupDid: g, eventUri }, { table: 'rsvp' as const, eventUri }, { table: 'ticket' as const, eventUri }])
		]);
	}, 60_000);

	test('removing a group while people join it, change roles and are removed', async () => {
		const g = 'did:plc:lock-group';
		const before = conflictsLogged();
		const failures: string[] = [];
		for (let i = 0; i < 8; i++) {
			await index.putGroup(group(g));
			for (let n = 0; n < 5; n++) await index.putMembership(membership(g, `did:plc:lock-m${n}`));
			const results = await Promise.allSettled([
				index.putMembership(membership(g, 'did:plc:lock-m3', '["x"]')),
				index.deleteGroup(g),
				index.putMembership(membership(g, 'did:plc:lock-m1', '["y"]')),
				index.deleteMembership(g, 'did:plc:lock-m2'),
				index.putRole({ groupDid: g, roleId: 'x', name: 'x', description: '', color: '', emoji: '', powers: '[]', permissions: '[]', canAssign: '[]', isDefault: false, isBot: false, position: 0 })
			]);
			for (const r of results) if (r.status === 'rejected') failures.push(String((r.reason as Error).message));
		}
		expect(failures).toEqual([]);
		expect(conflictsLogged() - before).toBe(0);
	}, 60_000);

	test('a write Postgres aborts to break a deadlock runs again', async () => {
		const g = 'did:plc:lock-retry';
		const who = 'did:plc:lock-retried';
		await index.putGroup(group(g));
		await index.putMembership(membership(g, who));
		const before = conflictsLogged();
		// Another writer takes the membership, then the group: the reverse of the index's order.
		let release!: () => void;
		const go = new Promise<void>((resolve) => (release = resolve));
		let holding!: () => void;
		const held = new Promise<void>((resolve) => (holding = resolve));
		const other = t.sql.begin(async (tx) => {
			await tx`UPDATE social_memberships SET confirmed = confirmed WHERE group_did = ${g} AND member_did = ${who}`;
			holding();
			await go;
			await tx`SELECT 1 FROM social_groups WHERE did = ${g} FOR UPDATE`;
		});
		await held;
		// The index takes the group, then waits for the membership...
		const write = index.putMembership(membership(g, who, '["again"]'));
		const waiting = async () => (await t.sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length > 0;
		for (let i = 0; i < 500 && !(await waiting()); i++) await Bun.sleep(10);
		// ...and the other writer now waits for the group. Postgres looks for a deadlock once a
		// waiter has waited deadlock_timeout (1 s), so the one that waited well before the other is
		// the one it aborts: the index's write.
		await Bun.sleep(300);
		release();
		await other;
		await write;
		expect(index.getMembership(g, who)?.roles).toBe('["again"]');
		expect(conflictsLogged() - before).toBe(1);
	}, 30_000);
});

describe('the comparison itself', () => {
	test('notices a copy that drifted from the database', async () => {
		await index.putUser({ did: 'did:plc:drift', handle: 'drift.test', displayName: 'Drift', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
		const held = heldCopy(index).user.get('did:plc:drift')!;
		const original = held.displayName;
		held.displayName = 'Not in the database';
		await expect(expectCopyMatches(index, t.sql)).rejects.toThrow();
		held.displayName = original;
		await t.sql`UPDATE social_users SET bio = 'changed behind its back' WHERE did = 'did:plc:drift'`;
		await expect(expectCopyMatches(index, t.sql)).rejects.toThrow();
		await index.refresh([{ table: 'user', did: 'did:plc:drift' }]);
	});
});

describe('the database going away', () => {
	test('an unreachable database fails creation', async () => {
		const nowhere = createSql('postgres://nobody:nothing@127.0.0.1:1/none', { max: 1 });
		await expect(createPgServiceIndex({ db: nowhere, changes: noopSink, now, log: keptLog() })).rejects.toThrow();
		await nowhere.end({ timeout: 1 });
	});

	test('a write the database cannot take is refused, and the copy stays as it was', async () => {
		const own = createSql(t.url, { max: 2 });
		const lonely = await createPgServiceIndex({ db: own, changes: noopSink, now, log: keptLog(), pingMs: 50 });
		await lonely.putUser({ did: 'did:plc:before', handle: '', displayName: 'Before', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
		expect(lonely.isConnected()).toBe(true);
		await own.end({ timeout: 1 });
		await expect(lonely.putUser({ did: 'did:plc:before', handle: '', displayName: 'After', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 })).rejects.toThrow();
		expect(lonely.isConnected()).toBe(false);
		expect(lonely.getUser('did:plc:before')?.displayName).toBe('Before');
		await expect(lonely.getPost('at://any')).rejects.toThrow();
		await lonely.close();
		expect(lonely.isConnected()).toBe(false);
		await index.refresh([{ table: 'user', did: 'did:plc:before' }]);
	});
});

describe('closing', () => {
	test('waits for writes on their way, then refuses new ones', async () => {
		const closing = await createPgServiceIndex({ db: wide, changes: noopSink, now, log: keptLog() });
		const sent = closing.putUser({ did: 'did:plc:last-word', handle: '', displayName: '', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
		await closing.close();
		await sent;
		expect(closing.getUser('did:plc:last-word')).toBeDefined();
		await expect(closing.putUser({ did: 'did:plc:too-late', handle: '', displayName: '', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 })).rejects.toThrow(
			'The index is closed.'
		);
		expect(closing.isConnected()).toBe(false);
		await closing.close();
		await index.refresh([{ table: 'user', did: 'did:plc:last-word' }]);
	});
});
