/**
 * Storing a notification: the recipient's setting decides (off / app / push), nobody hears of
 * their own doing or of what they may not read, a person keeps their newest 500, and no one person
 * or group can flood them.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { notifySettingsJson, GROUP_NOTIFY_DEFAULTS, EVENT_NOTIFY_DEFAULTS, NOTIFY_BOUNDS, type NotificationKind } from '@dogpark/shared';
import type { NotificationInput } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { noopSink, recordingSink, withChanges } from './changes.ts';
import { addNotification, NOTIFICATIONS_KEPT } from './notifications.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_notify');
	// The recipients below are members of the groups they hear of: a notification reaches only
	// someone who may read what it is about (tested on its own further down).
	await t.sql`INSERT INTO social_groups (did, visibility) VALUES ('g', 'private'), ('g-other', 'private')`;
	for (const who of ['r', 'settings', 'defaults', 'always', 'event', 'busy', 'busy-p', 'busy-q']) await member(`did:plc:${who}`, 'g');
	await member('did:plc:settings', 'g-other');
});

async function member(did: string, groupDid: string, roles: string[] = []) {
	await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${groupDid}, ${did}, ${JSON.stringify(roles)})
	            ON CONFLICT (group_did, member_did) DO UPDATE SET roles = EXCLUDED.roles`;
}
afterAll(() => t?.drop());

const store = (item: NotificationInput) => withChanges(t.sql, noopSink, (tx, changes) => addNotification(tx, changes, item));

function item(over: Partial<NotificationInput> = {}): NotificationInput {
	return { recipientDid: 'did:plc:r', kind: 'comment', actorDid: 'did:plc:a', groupDid: 'g', subjectUri: 'at://c/1', preview: 'Nice', createdAt: 1_000, ...over };
}

async function setGroup(did: string, groupDid: string, over: Partial<typeof GROUP_NOTIFY_DEFAULTS>) {
	await t.sql`
		INSERT INTO social_notify_settings (did, scope, target, settings, updated_at)
		VALUES (${did}, 'group', ${groupDid}, ${notifySettingsJson('group', { ...GROUP_NOTIFY_DEFAULTS, ...over })}, 1)
		ON CONFLICT (did, scope, target) DO UPDATE SET settings = EXCLUDED.settings
	`;
}

const countFor = async (did: string) => (await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM social_notifications WHERE recipient_did = ${did}`)[0]!.n;

describe('addNotification', () => {
	test('with no setting, a comment is stored and pushed, and the row is the rows.ts shape', async () => {
		const sink = recordingSink();
		const got = await withChanges(t.sql, sink, (tx, changes) => addNotification(tx, changes, item({ postUri: 'at://p/1' })));
		expect(got?.push).toBe(true);
		expect(got?.row).toEqual({
			id: got!.row.id,
			recipientDid: 'did:plc:r',
			kind: 'comment',
			actorDid: 'did:plc:a',
			groupDid: 'g',
			subjectUri: 'at://c/1',
			preview: 'Nice',
			createdAt: 1_000,
			readAt: 0,
			postUri: 'at://p/1'
		});
		expect(typeof got?.row.id).toBe('bigint');
		expect(sink.all()).toEqual([{ table: 'notification', did: 'did:plc:r' }]);
	});

	test('nobody is told of their own doing', async () => {
		expect(await store(item({ recipientDid: 'did:plc:self', actorDid: 'did:plc:self' }))).toBeNull();
		expect(await countFor('did:plc:self')).toBe(0);
	});

	test('off stores nothing, app stores without push, push stores and pushes', async () => {
		const who = 'did:plc:settings';
		await setGroup(who, 'g', { comments: 'off', mentions: 'app' });
		expect(await store(item({ recipientDid: who, kind: 'comment' }))).toBeNull();
		expect(await countFor(who)).toBe(0);
		expect((await store(item({ recipientDid: who, kind: 'mention' })))?.push).toBe(false);
		expect((await store(item({ recipientDid: who, kind: 'joinRequest' })))?.push).toBe(true);
		expect(await countFor(who)).toBe(2);
		// The setting is per group: another group's comments still reach them.
		expect((await store(item({ recipientDid: who, kind: 'comment', groupDid: 'g-other' })))?.push).toBe(true);
	});

	test('the defaults apply without a row: new posts are off, RSVPs to your event are in the app only', async () => {
		const who = 'did:plc:defaults';
		expect(GROUP_NOTIFY_DEFAULTS.posts).toBe('off');
		expect(await store(item({ recipientDid: who, kind: 'post' }))).toBeNull();
		expect(EVENT_NOTIFY_DEFAULTS.rsvps).toBe('app');
		expect((await store(item({ recipientDid: who, kind: 'eventRsvp', subjectUri: 'at://e/1' })))?.push).toBe(false);
	});

	test('kinds no setting turns off are always stored and pushed', async () => {
		const who = 'did:plc:always';
		await setGroup(who, 'g', { posts: 'off', comments: 'off', mentions: 'off', events: 'off', requests: 'off' });
		for (const kind of ['chatAdded', 'joinApproved', 'invite', 'roleChanged', 'eventReminder'] satisfies NotificationKind[]) {
			expect((await store(item({ recipientDid: who, kind, groupDid: kind === 'chatAdded' ? '' : 'g' })))?.push).toBe(true);
		}
	});

	test('an event setting is looked up by the event, not the group', async () => {
		const who = 'did:plc:event';
		await t.sql`
			INSERT INTO social_notify_settings (did, scope, target, settings, updated_at)
			VALUES (${who}, 'event', 'at://e/9', ${notifySettingsJson('event', { ...EVENT_NOTIFY_DEFAULTS, updates: 'off' })}, 1)
		`;
		expect(await store(item({ recipientDid: who, kind: 'eventUpdated', subjectUri: 'at://e/9' }))).toBeNull();
		expect((await store(item({ recipientDid: who, kind: 'eventUpdated', subjectUri: 'at://e/10' })))?.push).toBe(true);
	});

	test(`a person keeps their newest ${NOTIFICATIONS_KEPT}`, async () => {
		const who = 'did:plc:busy';
		await t.sql`
			INSERT INTO social_notifications (recipient_did, kind, created_at)
			SELECT ${who}, 'comment', n FROM generate_series(1, ${NOTIFICATIONS_KEPT + 4}) AS n
		`;
		const someoneElse = await countFor('did:plc:r');
		const got = await store(item({ recipientDid: who, createdAt: 99_999 }));
		expect(await countFor(who)).toBe(NOTIFICATIONS_KEPT);
		const [oldest] = await t.sql<{ createdAt: number }[]>`SELECT min(created_at) AS created_at FROM social_notifications WHERE recipient_did = ${who}`;
		// 505 old rows and one new: the five oldest went.
		expect(oldest!.createdAt).toBe(6);
		const [newest] = await t.sql<{ id: string }[]>`SELECT max(id) AS id FROM social_notifications WHERE recipient_did = ${who}`;
		expect(BigInt(newest!.id)).toBe(got!.row.id);
		expect(await countFor('did:plc:r')).toBe(someoneElse);
	});

	test('two writes telling the same two busy people in opposite orders both commit', async () => {
		// Each trims one person's old rows, then wants the other's, which the other write is
		// trimming: without skipping rows another transaction holds, that is a deadlock.
		const [p, q] = ['did:plc:busy-p', 'did:plc:busy-q'];
		for (const who of [p, q]) {
			await t.sql`
				INSERT INTO social_notifications (recipient_did, kind, created_at)
				SELECT ${who}, 'comment', n FROM generate_series(1, ${NOTIFICATIONS_KEPT + 20}) AS n
			`;
		}
		let arrived = 0;
		let bothArrived!: () => void;
		const meet = new Promise<void>((resolve) => (bothArrived = resolve));
		const tell = (first: string, second: string) =>
			withChanges(t.sql, noopSink, async (tx, changes) => {
				await addNotification(tx, changes, item({ recipientDid: first, createdAt: 50_000 }));
				if (++arrived === 2) bothArrived();
				await meet;
				await addNotification(tx, changes, item({ recipientDid: second, createdAt: 50_001 }));
			});
		const results = await Promise.allSettled([tell(p, q), tell(q, p)]);
		expect(results.map((r) => (r.status === 'rejected' ? String((r.reason as Error).message) : 'ok'))).toEqual(['ok', 'ok']);
		// Rows one trim skipped go with the next.
		for (const who of [p, q]) {
			await store(item({ recipientDid: who, createdAt: 60_000 }));
			expect(await countFor(who)).toBe(NOTIFICATIONS_KEPT);
		}
	});
});

describe('only to someone who may read what it is about', () => {
	const board = 'at:space/gp/space.dogpark.board/self/did:plc:a/space.dogpark.post/1';
	const inChannel = (skey: string) => `at:space/gp/space.dogpark.channel/${skey}/did:plc:a/space.dogpark.message/1`;

	beforeAll(async () => {
		await t.sql`INSERT INTO social_groups (did, visibility) VALUES ('gp', 'private'), ('gpub', 'public')`;
		await t.sql`INSERT INTO social_channels (id, group_did, read_roles) VALUES
			('at:space/gp/space.dogpark.channel/open', 'gp', '[]'), ('at:space/gp/space.dogpark.channel/core', 'gp', '["core"]')`;
		await t.sql`INSERT INTO social_events (uri, group_did) VALUES ('at://e/gp', 'gp')`;
		await member('did:plc:in', 'gp');
		await member('did:plc:core', 'gp', ['core']);
	});

	test('a private group: members only; a public one: its readers; invites and admissions: anyone', async () => {
		const at = (recipientDid: string, over: Partial<NotificationInput>) => store(item({ recipientDid, groupDid: 'gp', subjectUri: board, ...over }));
		expect(await at('did:plc:in', { kind: 'reply' })).not.toBeNull();
		expect(await at('did:plc:gone', { kind: 'reply' })).toBeNull();
		expect(await at('did:plc:gone', { kind: 'mention' })).toBeNull();
		expect(await at('did:plc:gone', { kind: 'eventRsvp', subjectUri: 'at://e/gp' })).toBeNull();
		expect(await at('did:plc:gone', { kind: 'joinRequest' })).toBeNull();
		expect(await at('did:plc:gone', { kind: 'invite', subjectUri: 'gp' })).not.toBeNull();
		expect(await at('did:plc:gone', { kind: 'joinApproved', subjectUri: 'gp' })).not.toBeNull();
		expect(await at('did:plc:gone', { kind: 'chatAdded', groupDid: '' })).not.toBeNull();
		expect(await at('did:plc:gone', { kind: 'mention', groupDid: 'gpub', subjectUri: 'at:space/gpub/space.dogpark.board/self/x/y/1' })).not.toBeNull();
	});

	test('a channel message: only those its roles let in', async () => {
		const at = (recipientDid: string, skey: string) => store(item({ recipientDid, kind: 'reply', groupDid: 'gp', subjectUri: inChannel(skey) }));
		expect(await at('did:plc:in', 'open')).not.toBeNull();
		expect(await at('did:plc:in', 'core')).toBeNull();
		expect(await at('did:plc:core', 'core')).not.toBeNull();
		expect(await at('did:plc:in', 'deleted')).toBeNull();
	});

	test('event news: members, and guests who answered', async () => {
		const at = (recipientDid: string) => store(item({ recipientDid, kind: 'eventUpdated', groupDid: 'gp', subjectUri: 'at://e/gp' }));
		expect(await at('did:plc:guest')).toBeNull();
		await t.sql`INSERT INTO social_rsvps (event_uri, attendee_did, status, is_guest) VALUES ('at://e/gp', 'did:plc:guest', 'going', true)`;
		expect(await at('did:plc:guest')).not.toBeNull();
		expect(await at('did:plc:in')).not.toBeNull();
	});
});

describe('nobody can flood someone’s notifications', () => {
	test('the same notice again while unread replaces the first, without another push', async () => {
		const who = 'did:plc:r';
		const again = item({ recipientDid: who, kind: 'joinRequest', subjectUri: 'g', actorDid: 'did:plc:asker', preview: 'Let me in' });
		const before = await countFor(who);
		expect((await store(again))?.push).toBe(true);
		const second = await store({ ...again, preview: 'Please' });
		expect(second?.push).toBe(false);
		expect(await countFor(who)).toBe(before + 1);
		await t.sql`UPDATE social_notifications SET read_at = 1 WHERE id = ${second!.row.id}`;
		expect((await store(again))?.push).toBe(true);
	});

	test(`one actor keeps at most ${NOTIFY_BOUNDS.keptPerActor} and one group ${NOTIFY_BOUNDS.keptPerGroup} of someone’s notifications`, async () => {
		const who = 'did:plc:busy';
		await t.sql`DELETE FROM social_notifications WHERE recipient_did = ${who}`;
		await store(item({ recipientDid: who, actorDid: 'did:plc:friend', subjectUri: 'at://c/friend' }));
		for (let i = 0; i < NOTIFY_BOUNDS.keptPerActor + 5; i++) await store(item({ recipientDid: who, actorDid: 'did:plc:loud', subjectUri: `at://c/loud-${i}` }));
		const [loud] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM social_notifications WHERE recipient_did = ${who} AND actor_did = 'did:plc:loud'`;
		expect(loud!.n).toBe(NOTIFY_BOUNDS.keptPerActor);
		for (let i = 0; i < NOTIFY_BOUNDS.keptPerGroup; i++) await store(item({ recipientDid: who, actorDid: `did:plc:alt-${i % 40}`, subjectUri: `at://c/alt-${i}` }));
		expect(await countFor(who)).toBe(NOTIFY_BOUNDS.keptPerGroup);
		// Someone else's in another group is still there.
		await store(item({ recipientDid: who, groupDid: '', kind: 'chatAdded', subjectUri: 'chat-1' }));
		expect(await countFor(who)).toBe(NOTIFY_BOUNDS.keptPerGroup + 1);
	});

	test(`one person tells another of at most ${NOTIFY_BOUNDS.mentionsPerWindow} mentions in a window`, async () => {
		const who = 'did:plc:defaults';
		const mention = (i: number, createdAt: number) => store(item({ recipientDid: who, kind: 'mention', actorDid: 'did:plc:pest', subjectUri: `at://m/${i}`, createdAt }));
		for (let i = 0; i < NOTIFY_BOUNDS.mentionsPerWindow; i++) expect(await mention(i, 10_000 + i)).not.toBeNull();
		expect(await mention(99, 10_100)).toBeNull();
		expect(await mention(100, 10_100 + NOTIFY_BOUNDS.mentionWindowMs)).not.toBeNull();
	});
});
