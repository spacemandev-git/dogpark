/**
 * The stream over a real socket (`Bun.serve` and real `fetch`, a raw TCP socket for the slow
 * reader): frames arrive as they happen, one per commit with every subscription it changed;
 * heartbeats; what closing, cutting, signing out and falling behind each do to the server's
 * bookkeeping and to the transport; reconnecting; two tabs of one person; losing access; and the
 * bounds. Ends with a measurement of what one write costs with 50 people connected.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { connect, type Socket } from 'node:net';
import { REALTIME_PATHS, type RealtimeClient, type RowsEvent, type ViewArgs, type ViewName, type ViewRow } from '@dogpark/index';
import type postgres from 'postgres';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import type { PgServiceIndex } from '../index/index.ts';
import type { HubIndex } from './index.ts';
import { addUser, serveHub, write, type HubServer, type RawEvent } from './testing.ts';

// The hub is typed against the index by shape; the real one must keep fitting it.
const fits: (index: PgServiceIndex) => HubIndex = (index) => index;
void fits;

let t: TestDb;
let db: postgres.Sql;
let s: HubServer;

const ann = 'did:plc:ann';
const ben = 'did:plc:ben';
const cat = 'did:plc:cat';
const G = 'did:plc:group';
const keys = (epoch: number, dids: string[]) => dids.map((did) => ({ did, wrappedKey: `k${epoch}-${did}` }));

beforeAll(async () => {
	t = await createTestDb('social_hub_stream');
	db = createSql(t.url, { max: 8 });
	s = serveHub(db);
	for (const d of [ann, ben, cat]) await addUser(db, null, d);
	await write(db, null, async (tx) => {
		await tx`INSERT INTO social_groups (did, handle, visibility, listed, post_seq) VALUES (${G}, 'group', 'private', false, 1)`;
		await tx`INSERT INTO social_roles (group_did, role_id, powers) VALUES (${G}, 'member', '[]')`;
		await tx`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${G}, ${ann}, '["member"]'), (${G}, ${ben}, '["member"]')`;
		await tx`INSERT INTO social_posts (uri, group_did, seq, author_did) VALUES ('at:space/g/post/1', ${G}, 1, ${ben})`;
	});
});
// A failed test must not leave streams that throw off the next one's counts.
afterEach(async () => {
	for (const did of [ann, ben, cat]) s.hub.closeFor(did);
	await until(() => s.hub.stats(), (st) => st.connections === 0, 'no streams left');
});
afterAll(async () => {
	await s?.stop();
	await db?.end({ timeout: 2 });
	await t?.drop();
});

async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, what: string, ms = 5000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const v = await read();
		if (ok(v)) return v;
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}; last: ${JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x))}`);
		await new Promise((r) => setTimeout(r, 10));
	}
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function watch<V extends ViewName>(c: RealtimeClient, view: V, args: ViewArgs<V>) {
	let rows: ViewRow<V>[] | null = null;
	let deliveries = 0;
	const off = c.subscribe(view, args, (r) => {
		rows = r;
		deliveries++;
	});
	return {
		off,
		get: () => rows,
		count: () => deliveries,
		until: (ok: (rows: ViewRow<V>[]) => boolean, what: string = view) => until(() => rows, (r) => r !== null && ok(r), what) as Promise<ViewRow<V>[]>
	};
}
const connected = (c: RealtimeClient) => until(() => c.status(), (st) => st === 'connected', 'connect');
const statsOf = (x: HubServer) => x.hub.stats();
const rowsEvent = (e: RawEvent) => e.event === 'rows';
const subIds = (e: RawEvent) => (e.data as RowsEvent).subs.map((u) => u.id).sort();

async function subscribeRaw(x: HubServer, did: string, connectionId: string, add: unknown[], session?: string) {
	const response = await x.post(REALTIME_PATHS.subscriptions, did, { connectionId, add }, session);
	expect(response.status).toBe(200);
	return (await response.json()) as { refused: { id: string; message: string }[] };
}

describe('frames', () => {
	test('arrive as they happen; one commit is one frame holding every subscription it changed', async () => {
		const raw = await s.raw(ann);
		expect(raw.response.headers.get('content-type')).toStartWith('text/event-stream');
		expect(raw.response.headers.get('cache-control')).toContain('no-store');
		const hello = (await raw.next((e) => e.event === 'hello')).data as { connectionId: string; heartbeatMs: number };
		expect(hello.heartbeatMs).toBe(20_000);
		const add = [
			{ id: 'chats', view: 'my_chats', args: [] },
			{ id: 'members', view: 'my_chat_members', args: [] },
			{ id: 'keys', view: 'my_chat_keys', args: [] },
			{ id: 'me', view: 'my_profile', args: [] }
		];
		expect((await subscribeRaw(s, ann, hello.connectionId, add)).refused).toEqual([]);
		// The first answer to one request is one frame (written before the request returns, though
		// the two sockets need not deliver in that order).
		expect(subIds(await raw.next(rowsEvent))).toEqual(['chats', 'keys', 'me', 'members']);
		await sleep(50);
		expect(raw.events.filter(rowsEvent)).toHaveLength(1);

		const before = raw.events.length;
		const chatId = crypto.randomUUID();
		const started = Date.now();
		await s.hub.call(ben, 'create_chat', { chatId, kind: 'group', title: 't', keys: keys(1, [ann, ben]) });
		const frame = await raw.next(rowsEvent, before);
		// Not held back for a later write or a buffer to fill.
		expect(frame.at - started).toBeLessThan(1000);
		expect(subIds(frame)).toEqual(['chats', 'keys', 'members']);
		const update = frame.data as RowsEvent;
		const keyRows = update.subs.find((u) => u.id === 'keys') as { rows: { recipientDid: string; chatId: string }[] };
		expect(keyRows.rows.map((k) => k.recipientDid)).toEqual([ann]);
		await sleep(150);
		expect(raw.events.slice(before).filter(rowsEvent)).toHaveLength(1);

		// A write that changes nothing this person sees sends nothing.
		await s.hub.call(ben, 'mark_chat_read', { chatId, seq: 0 });
		await s.hub.settled();
		await sleep(100);
		expect(raw.events.slice(before).filter(rowsEvent)).toHaveLength(1);
		raw.cancel();
	});

	test('a heartbeat comment at the interval the hello names, and the transport stays up on it', async () => {
		const quick = serveHub(db, { limits: { heartbeatMs: 60 } });
		try {
			const raw = await quick.raw(ann);
			const hello = (await raw.next((e) => e.event === 'hello')).data as { heartbeatMs: number };
			expect(hello.heartbeatMs).toBe(60);
			await raw.next((e) => e.event === 'heartbeat', 0, 1000);
			const beats = raw.events.length;
			await raw.next((e) => e.event === 'heartbeat', beats, 1000);
			raw.cancel();
			// The transport gives up on a stream after three silent heartbeats; with them it stays.
			const c = quick.client(ann);
			await connected(c);
			const changes: string[] = [];
			c.onStatus((st) => changes.push(st));
			await sleep(500);
			expect(changes).toEqual([]);
		} finally {
			await quick.stop();
		}
	});
});

describe('connections', () => {
	test('a stream that goes away frees its connection and subscriptions', async () => {
		await until(() => statsOf(s), (st) => st.connections === 0, 'a clean start');
		const raw = await s.raw(ann);
		const hello = (await raw.next((e) => e.event === 'hello')).data as { connectionId: string };
		await subscribeRaw(s, ann, hello.connectionId, [
			{ id: 'a', view: 'my_profile', args: [] },
			{ id: 'b', users: [ben, cat] }
		]);
		expect(statsOf(s)).toEqual({ connections: 1, subscriptions: 2, people: 1 });
		raw.cancel();
		await until(() => statsOf(s), (st) => st.connections === 0 && st.subscriptions === 0 && st.people === 0, 'cleanup after cancel');

		const c = s.client(ann);
		const w = watch(c, 'my_chats', []);
		await w.until(() => true);
		expect(statsOf(s)).toEqual({ connections: 1, subscriptions: 1, people: 1 });
		c.close();
		await until(() => statsOf(s), (st) => st.connections === 0, 'cleanup after close');
		// Its connection ID is no good to anyone afterwards.
		const late = await s.post(REALTIME_PATHS.subscriptions, ann, { connectionId: hello.connectionId, add: [{ id: 'x', view: 'my_profile', args: [] }] });
		expect(late.status).toBe(404);
	});

	test('a subscription can only be added to one’s own connection, of the same session', async () => {
		const raw = await s.raw(ann, 'ann-tab');
		const hello = (await raw.next((e) => e.event === 'hello')).data as { connectionId: string };
		const add = [{ id: 'x', view: 'my_profile', args: [] }];
		const theirs = await s.post(REALTIME_PATHS.subscriptions, ben, { connectionId: hello.connectionId, add });
		expect(theirs.status).toBe(404);
		const otherSession = await s.post(REALTIME_PATHS.subscriptions, ann, { connectionId: hello.connectionId, add }, 'ann-other');
		expect(otherSession.status).toBe(404);
		const signedOut = await fetch(s.url + REALTIME_PATHS.subscriptions, { method: 'POST', body: JSON.stringify({ connectionId: hello.connectionId, add }) });
		expect(signedOut.status).toBe(401);
		expect(statsOf(s).subscriptions).toBe(0);
		// Bad specs are answered one by one; the good ones in the same request still open.
		const mixed = await subscribeRaw(
			s,
			ann,
			hello.connectionId,
			[
				{ id: 'ok', view: 'my_profile', args: [] },
				{ id: 'nope', view: 'no_such_view', args: [] },
				{ id: 'short', view: 'group_posts', args: [G] },
				{ id: 'ok', view: 'my_chats', args: [] }
			],
			'ann-tab'
		);
		expect(mixed.refused.map((r) => r.id)).toEqual(['nope', 'short', 'ok']);
		expect(statsOf(s).subscriptions).toBe(1);
		raw.cancel();
		await until(() => statsOf(s), (st) => st.connections === 0, 'cleanup');
	});

	test('two tabs of one person each get every change', async () => {
		const one = s.client(ann, 'ann-1');
		const two = s.client(ann, 'ann-2');
		const w1 = watch(one, 'my_chats', []);
		const w2 = watch(two, 'my_chats', []);
		await w1.until(() => true);
		await w2.until(() => true);
		const chatId = crypto.randomUUID();
		await s.hub.call(ben, 'create_chat', { chatId, kind: 'group', title: 't', keys: keys(1, [ann, ben]) });
		await w1.until((r) => r.some((c) => c.id === chatId));
		await w2.until((r) => r.some((c) => c.id === chatId));
		one.close();
		two.close();
	});

});

describe('session end', () => {
	test('closeFor one session ends that stream; the transport stops and empties its views; others stay', async () => {
		const mine = s.client(ann, 'ann-out');
		const other = s.client(ann, 'ann-stays');
		const raw = await s.raw(ann, 'ann-out');
		await raw.next((e) => e.event === 'hello');
		const p1 = watch(mine, 'my_profile', []);
		const p2 = watch(other, 'my_profile', []);
		expect(await p1.until((r) => r.length === 1)).toHaveLength(1);
		await p2.until((r) => r.length === 1);
		const statuses: string[] = [];
		mine.onStatus((st) => statuses.push(st));

		s.hub.closeFor(ann, 'ann-out');
		const end = await raw.next((e) => e.event === 'end');
		expect(end.data).toEqual({ reason: 'signedOut' });
		await raw.closed;
		await p1.until((r) => r.length === 0, 'an empty profile');
		expect(mine.status()).toBe('disconnected');
		await sleep(400);
		expect(statuses).toEqual(['disconnected']); // never tried again
		expect(other.status()).toBe('connected');
		expect(statsOf(s).connections).toBe(1);
		await expect(mine.call('mark_notifications_read', { upToId: 1n })).rejects.toThrow('Sign in again');

		s.hub.closeFor(ann); // every session
		await p2.until((r) => r.length === 0, 'an empty profile');
		await until(() => statsOf(s), (st) => st.connections === 0, 'cleanup');
	});

	test('a 401 on the stream or a call ends the client the same way', async () => {
		s.ended.add('ann-gone');
		const gone = s.client(ann, 'ann-gone');
		const w = watch(gone, 'my_profile', []);
		expect(await w.until(() => true)).toEqual([]);
		expect(gone.status()).toBe('disconnected');

		const later = s.client(ann, 'ann-later');
		const lw = watch(later, 'my_profile', []);
		await lw.until((r) => r.length === 1);
		s.ended.add('ann-later'); // signed out elsewhere, and nobody told the hub
		await expect(later.call('mark_notifications_read', { upToId: 1n })).rejects.toThrow('Sign in to continue.');
		await lw.until((r) => r.length === 0, 'an empty profile');
		expect(later.status()).toBe('disconnected');
		later.close();
	});
});

describe('reconnecting', () => {
	test('after a drop the client reconnects, re-subscribes, and gets fresh rows of what changed meanwhile', async () => {
		const c = s.client(cat, 'cat-1', { retryMinMs: 300, retryMaxMs: 300 });
		const chats = watch(c, 'my_chats', []);
		const profile = watch(c, 'my_profile', []);
		const dropped = watch(c, 'my_chat_keys', []);
		await chats.until(() => true);
		await profile.until(() => true);
		await dropped.until(() => true);
		await until(() => statsOf(s).subscriptions, (n) => n === 3, 'three on the server');
		const before = profile.count();
		const droppedBefore = dropped.count();

		s.cut(cat);
		await until(() => c.status(), (st) => st === 'disconnected', 'the drop');
		dropped.off(); // while disconnected: must not come back
		const chatId = crypto.randomUUID();
		await s.hub.call(ben, 'create_chat', { chatId, kind: 'group', title: 't', keys: keys(1, [ben, cat]) });

		await connected(c);
		await chats.until((r) => r.some((x) => x.id === chatId), 'the chat made while away');
		await until(() => profile.count(), (n) => n > before, 'fresh profile rows');
		await until(() => statsOf(s), (st) => st.connections === 1 && st.subscriptions === 2, 'two on the server');
		await sleep(100);
		expect(dropped.count()).toBe(droppedBefore);
		c.close();
		await until(() => statsOf(s), (st) => st.connections === 0, 'cleanup');
	});

	test('a subscription made before the stream is up is sent once it is', async () => {
		const c = s.client(ben);
		expect(c.status()).toBe('connecting');
		const w = watch(c, 'group_posts', [G, 10]);
		const rows = await w.until(() => true);
		expect(rows.map((p) => p.seq)).toEqual([1]);
		c.close();
	});
});

describe('access', () => {
	test('losing access shows up as an empty set in the next frame', async () => {
		const c = s.client(ann);
		const posts = watch(c, 'group_posts', [G, 10]);
		await posts.until((r) => r.length === 1);
		const chatId = crypto.randomUUID();
		await s.hub.call(ben, 'create_chat', { chatId, kind: 'group', title: 't', keys: keys(1, [ann, ben]) });
		await s.hub.call(ben, 'send_chat_message', { chatId, epoch: 1, nonce: 'n', ciphertext: 'c', clientId: '' });
		const messages = watch(c, 'chat_messages', [chatId, 10]);
		const chatKeys = watch(c, 'my_chat_keys', []);
		await messages.until((r) => r.length === 1);
		await chatKeys.until((r) => r.some((k) => k.chatId === chatId));

		await write(db, s.hub, async (tx, changes) => {
			await tx`DELETE FROM social_memberships WHERE group_did = ${G} AND member_did = ${ann}`;
			changes.touch({ table: 'membership', groupDid: G, did: ann });
		});
		await posts.until((r) => r.length === 0, 'no posts');

		await s.hub.call(ben, 'remove_chat_member', { chatId, memberDid: ann, newEpoch: 2, title: 't', keys: keys(2, [ben]) });
		await messages.until((r) => r.length === 0, 'no messages');
		await chatKeys.until((r) => !r.some((k) => k.chatId === chatId), 'no keys');
		c.close();
	});
});

describe('falling behind', () => {
	test('a reader that stops reading is dropped once its queue passes the bound; others carry on', async () => {
		// A queue that holds about one of the frames below (each frame must fit in an empty queue,
		// less room kept for error parts), so a reader that takes none falls behind in a few.
		const small = serveHub(db, { limits: { queueMaxBytes: 256 * 1024 } });
		const many = Array.from({ length: 90 }, (_, i) => `did:plc:bulk${i}`);
		const pad = 'x'.repeat(2000);
		await write(db, null, async (tx) => {
			for (const did of many) await tx`INSERT INTO social_users (did, handle, display_name) VALUES (${did}, ${did}, ${pad}) ON CONFLICT DO NOTHING`;
		});
		let socket: Socket | null = null;
		try {
			// A raw socket so the reader can stop reading for real (TCP back-pressure all the way).
			const port = Number(new URL(small.url).port);
			const received: string[] = [];
			socket = connect(port, '127.0.0.1');
			socket.on('data', (d) => received.push(d.toString('latin1')));
			socket.on('error', () => {});
			socket.write(`GET ${REALTIME_PATHS.stream} HTTP/1.1\r\nHost: 127.0.0.1\r\nx-test-did: ${ann}\r\nx-test-session: slow\r\nAccept: text/event-stream\r\n\r\n`);
			const connectionId = await until(
				() => /"connectionId":"([^"]+)"/.exec(received.join(''))?.[1],
				(v) => v !== undefined,
				'hello on the raw socket'
			);
			socket.pause();

			const fast = small.client(ann, 'fast');
			const fastView = watch(fast, 'my_chats', []);
			await fastView.until(() => true);
			await subscribeRaw(small, ann, connectionId!, [{ id: 'bulk', users: many }], 'slow');
			expect(small.hub.stats().connections).toBe(2);
			// Each change to one of these people re-sends the whole set (~190 KB) to the slow reader.
			for (let i = 0; i < 150 && small.hub.stats().connections === 2; i++) {
				await write(db, small.hub, async (tx, changes) => {
					await tx`UPDATE social_users SET display_name = ${pad + i} WHERE did = ${many[i % many.length]!}`;
					changes.touch({ table: 'user', did: many[i % many.length]! });
				});
				await small.hub.settled();
			}
			await until(() => small.hub.stats().connections, (n) => n === 1, 'the slow reader dropped', 10_000);
			expect(fast.status()).toBe('connected');
			// The other connection still gets its frames.
			const chatId = crypto.randomUUID();
			await small.hub.call(ben, 'create_chat', { chatId, kind: 'group', title: 't', keys: keys(1, [ann, ben]) });
			await fastView.until((r) => r.some((x) => x.id === chatId));
		} finally {
			socket?.destroy();
			await small.stop();
		}
	}, 20_000);
});

