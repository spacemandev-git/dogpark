/**
 * Sequence numbers under concurrent writers: distinct, consecutive, no gap left by a writer that
 * rolled back; and `lockChat` making the second of two epoch changes see the first.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type postgres from 'postgres';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { noopSink, recordingSink, withChanges } from './changes.ts';
import { lockChat, nextChannelSeq, nextChatSeq, nextPostSeq } from './sequence.ts';

let t: TestDb;
// More connections than the test database's own client, so the writers really run at once.
let wide: postgres.Sql;
beforeAll(async () => {
	t = await createTestDb('social_seq');
	wide = createSql(t.url, { max: 12 });
	await t.sql`INSERT INTO social_groups (did) VALUES ('g1'), ('g2')`;
	await t.sql`INSERT INTO social_channels (id, group_did) VALUES ('ch1', 'g1')`;
	await t.sql`INSERT INTO social_chats (id) VALUES ('chat-0001')`;
});
afterAll(async () => {
	await wide?.end({ timeout: 2 });
	await t?.drop();
});

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('nextPostSeq', () => {
	test('concurrent writers get distinct consecutive numbers, and a rolled-back one leaves no gap', async () => {
		const writers = range(24).map((i) =>
			withChanges(wide, noopSink, async (tx, changes) => {
				const seq = await nextPostSeq(tx, changes, 'g1');
				if (seq === null) throw new Error('no group');
				// Hold the lock a moment, so the others queue behind it.
				await tx`SELECT pg_sleep(0.005)`;
				if (i === 7) throw new Error('this writer gives up');
				await tx`INSERT INTO social_posts (uri, group_did, seq) VALUES (${`p${i}`}, 'g1', ${seq})`;
				return seq;
			}).catch(() => null)
		);
		const got = (await Promise.all(writers)).filter((s): s is number => s !== null);
		expect(got).toHaveLength(23);
		expect([...got].sort((a, b) => a - b)).toEqual(range(23));
		const [g] = await t.sql`SELECT post_seq FROM social_groups WHERE did = 'g1'`;
		expect(g!.postSeq).toBe(23);
		const rows = await t.sql<{ seq: number }[]>`SELECT seq FROM social_posts WHERE group_did = 'g1' ORDER BY seq`;
		expect(rows.map((r) => r.seq)).toEqual(range(23));
	}, 15_000);

	test('counts per group, touches the group, and is null for a group the index does not hold', async () => {
		const sink = recordingSink();
		const seq = await withChanges(t.sql, sink, (tx, changes) => nextPostSeq(tx, changes, 'g2'));
		expect(seq).toBe(1);
		expect(sink.all()).toEqual([{ table: 'group', groupDid: 'g2' }]);
		expect(await withChanges(t.sql, noopSink, (tx, changes) => nextPostSeq(tx, changes, 'nope'))).toBeNull();
	});
});

describe('nextChannelSeq', () => {
	test('concurrent writers get distinct consecutive numbers; last_message_at only moves forward', async () => {
		const got = await Promise.all(
			range(16).map((i) =>
				withChanges(wide, noopSink, async (tx, changes) => {
					const next = await nextChannelSeq(tx, changes, 'ch1', i === 3 ? 5_000 : 1_000 + i);
					await tx`SELECT pg_sleep(0.003)`;
					return next!;
				})
			)
		);
		expect(got.map((g) => g.seq).sort((a, b) => a - b)).toEqual(range(16));
		expect(new Set(got.map((g) => g.groupDid))).toEqual(new Set(['g1']));
		const [ch] = await t.sql`SELECT message_seq, last_message_at FROM social_channels WHERE id = 'ch1'`;
		expect(ch).toEqual({ messageSeq: 16, lastMessageAt: 5_000 });
		expect(await withChanges(t.sql, noopSink, (tx, changes) => nextChannelSeq(tx, changes, 'nope', 1))).toBeNull();
	}, 15_000);
});

describe('nextChatSeq and lockChat', () => {
	test('concurrent senders get distinct consecutive numbers', async () => {
		const got = await Promise.all(
			range(16).map((i) =>
				withChanges(wide, noopSink, async (tx, changes) => {
					const seq = (await nextChatSeq(tx, changes, 'chat-0001', 2_000 + i))!;
					await tx`INSERT INTO social_chat_messages (chat_id, seq) VALUES ('chat-0001', ${seq})`;
					return seq;
				})
			)
		);
		expect([...got].sort((a, b) => a - b)).toEqual(range(16));
	}, 15_000);

	test('two concurrent epoch changes: the second sees the first and is refused', async () => {
		await t.sql`UPDATE social_chats SET key_epoch = 1, keyed_epoch = 1 WHERE id = 'chat-0001'`;
		const change = (newEpoch: number) =>
			withChanges(wide, noopSink, async (tx) => {
				const chat = await lockChat(tx, 'chat-0001');
				await tx`SELECT pg_sleep(0.02)`;
				if (!chat || newEpoch !== chat.keyEpoch + 1) throw new Error('StaleEpoch');
				await tx`UPDATE social_chats SET key_epoch = ${newEpoch}, keyed_epoch = ${newEpoch} WHERE id = 'chat-0001'`;
				return 'ok';
			}).catch((e: Error) => e.message);
		const results = await Promise.all([change(2), change(2)]);
		expect(results.sort()).toEqual(['StaleEpoch', 'ok']);
		expect((await lockChat(t.sql, 'chat-0001'))?.keyEpoch).toBe(2);
		expect(await lockChat(t.sql, 'nope')).toBeUndefined();
	}, 15_000);
});
