/**
 * Storing a notification: the recipient's setting decides (off / app / push), nobody hears of
 * their own doing, and a person keeps their newest 500.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { notifySettingsJson, GROUP_NOTIFY_DEFAULTS, EVENT_NOTIFY_DEFAULTS, type NotificationKind } from '@dogpark/shared';
import type { NotificationInput } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { noopSink, recordingSink, withChanges } from './changes.ts';
import { addNotification, NOTIFICATIONS_KEPT } from './notifications.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_notify');
});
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
