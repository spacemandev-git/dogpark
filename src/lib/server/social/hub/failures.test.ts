/**
 * A client call whose COMMIT answer was lost (the connection dropped after the COMMIT went out):
 * nobody can tell whether it was saved, so the hub hands what it touched to the index and fans it
 * out as for a committed call, then fails the call. The failure is made by a client that passes
 * everything to the real one but, when armed, reports a dropped connection after the next write
 * transaction has committed.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import type postgres from 'postgres';
import type { RealtimeClient, ViewArgs, ViewName, ViewRow } from '@dogpark/index';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { addUser, serveHub, type HubServer } from './testing.ts';

let t: TestDb;
let wide: postgres.Sql;
let s: HubServer;
let loseNextCommitAnswer = false;

const ann = 'did:plc:ann';
const ben = 'did:plc:ben';

/** The real client, except that when armed the next write transaction commits and then reports a dropped connection. */
function lossy(db: postgres.Sql): postgres.Sql {
	return new Proxy(db, {
		get(target, prop, receiver) {
			if (prop !== 'begin') return Reflect.get(target, prop, receiver);
			return async (...args: unknown[]) => {
				const result = await (target.begin as (...a: unknown[]) => Promise<unknown>)(...args);
				if (loseNextCommitAnswer && typeof args[0] === 'function') {
					loseNextCommitAnswer = false;
					throw Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' });
				}
				return result;
			};
		}
	}) as postgres.Sql;
}

beforeAll(async () => {
	t = await createTestDb('social_hub_failures');
	wide = createSql(t.url, { max: 8 });
	s = serveHub(lossy(wide));
	for (const d of [ann, ben]) await addUser(t.sql, s.hub, d);
});
afterAll(async () => {
	await s?.stop();
	await wide?.end({ timeout: 2 });
	await t?.drop();
});

async function until<T>(read: () => T, ok: (v: T) => boolean, what: string, ms = 3000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const v = read();
		if (ok(v)) return v;
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}.`);
		await Bun.sleep(10);
	}
}

function watch<V extends ViewName>(c: RealtimeClient, view: V, args: ViewArgs<V>) {
	let rows: ViewRow<V>[] | null = null;
	c.subscribe(view, args, (r) => (rows = r));
	return { until: (ok: (rows: ViewRow<V>[]) => boolean, what: string) => until(() => rows, (r) => r !== null && ok(r), what) };
}

test('a call whose COMMIT answer was lost still reaches the index and the live views, then fails', async () => {
	const chatId = crypto.randomUUID();
	await s.hub.call(ann, 'create_chat', { chatId, kind: 'group', title: '', keys: [ann, ben].map((did) => ({ did, wrappedKey: `k1-${did}` })) });
	const b = s.client(ben);
	const messages = watch(b, 'chat_messages', [chatId, 50]);
	await messages.until((r) => r.length === 0, 'the empty chat');
	const refreshedBefore = s.index.refreshed.length;

	loseNextCommitAnswer = true;
	await expect(s.hub.call(ann, 'send_chat_message', { chatId, epoch: 1, nonce: 'n', ciphertext: 'saved', clientId: '' })).rejects.toThrow('may or may not have been saved');

	// It was saved, and Ben's open view shows it without anything else happening in the chat.
	expect(await t.sql`SELECT seq FROM social_chat_messages WHERE chat_id = ${chatId}`).toHaveLength(1);
	await messages.until((r) => r.some((m) => m.ciphertext === 'saved'), 'the message in the live view');
	// The index was told (it holds chat members, whose read markers the send moved).
	expect(s.index.refreshed.slice(refreshedBefore).flat()).toContainEqual({ table: 'chat_member', chatId, did: ann });
	// Nobody is pushed a message that might not exist.
	expect(s.index.chatMessages.filter((m) => m.chatId === chatId)).toEqual([]);
	b.close();
});
