/**
 * The hub's bounds against a hostile client and a failing database: how many bytes one person can
 * make the server hold, duplicate and oversized subscriptions, a view that raises, a pass that
 * cannot reach the database, and what the transport does with each answer (an error part, a 429).
 *
 * Most of these drive `Fanout` directly with stand-in stream controllers that never read, so
 * "bytes held" is exact: every byte the hub enqueues and the reader has not taken. Failures are
 * injected by wrapping the database client, so the hub's own code runs unchanged.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { REALTIME_PATHS, connectRealtime, decodeWire, type RowsEvent, type SubscriptionUpdate } from '@dogpark/index';
import type postgres from 'postgres';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { Fanout } from './fanout.ts';
import { addUser, serveHub, silentLog, write } from './testing.ts';

let t: TestDb;
let db: postgres.Sql;

const ann = 'did:plc:ann';
const ben = 'did:plc:ben';
const cat = 'did:plc:cat';
const G = 'did:plc:group';
/** People with every public field as long as the API lets it be. */
const bulky = Array.from({ length: 300 }, (_, i) => `did:plc:bulky${String(i).padStart(3, '0')}`);

beforeAll(async () => {
	t = await createTestDb('social_hub_bounds');
	db = createSql(t.url, { max: 8 });
	for (const d of [ann, ben, cat]) await addUser(db, null, d);
	await write(db, null, async (tx) => {
		for (const did of bulky) {
			await tx`INSERT INTO social_users (did, handle, display_name, bio) VALUES (${did}, ${did}, ${'n'.repeat(64)}, ${'b'.repeat(300)})`;
		}
		await tx`INSERT INTO social_groups (did, handle, visibility, listed, post_seq) VALUES (${G}, 'group', 'public', true, 1)`;
		await tx`INSERT INTO social_roles (group_did, role_id, powers) VALUES (${G}, 'member', '[]')`;
		await tx`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${G}, ${ann}, '["member"]')`;
		await tx`INSERT INTO social_posts (uri, group_did, seq, author_did) VALUES ('at:space/g/post/1', ${G}, 1, ${ann})`;
	});
});
afterAll(async () => {
	await db?.end({ timeout: 2 });
	await t?.drop();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, what: string, ms = 5000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const v = await read();
		if (ok(v)) return v;
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
		await sleep(10);
	}
}

// ---- Stand-in stream controllers -----------------------------------------------------------------

/** Counts what every sink holds, and the most they ever held together. */
class Holdings {
	now = 0;
	peak = 0;
	add(n: number) {
		this.now += n;
		if (this.now > this.peak) this.peak = this.now;
	}
}

/**
 * A `ReadableStreamDefaultController` whose reader never reads: `desiredSize` is the room left under
 * the high-water mark, as the real one's is, and erroring it discards the queue, as the real one does.
 */
class Sink {
	held = 0;
	peak = 0;
	dead = false;
	/** Every update to a subscription, by ID, from frames small enough to be worth parsing. */
	readonly updates: SubscriptionUpdate[] = [];
	readonly events: string[] = [];
	constructor(
		private readonly capacity: number,
		private readonly holdings: Holdings
	) {}
	get desiredSize(): number | null {
		return this.dead ? null : this.capacity - this.held;
	}
	enqueue(chunk: Uint8Array) {
		if (this.dead) throw new TypeError('closed');
		this.held += chunk.byteLength;
		this.peak = Math.max(this.peak, this.held);
		this.holdings.add(chunk.byteLength);
		if (chunk.byteLength > 1024 * 1024) return;
		const text = new TextDecoder().decode(chunk);
		const event = /^event: (.*)$/m.exec(text)?.[1];
		if (!event) return;
		this.events.push(event);
		if (event === 'rows') this.updates.push(...(decodeWire(/^data: (.*)$/m.exec(text)![1]!) as RowsEvent).subs);
	}
	close() {
		this.dead = true;
	}
	error() {
		this.dead = true;
		this.holdings.add(-this.held);
		this.held = 0;
	}
	update(id: string): SubscriptionUpdate | undefined {
		return this.updates.findLast((u) => u.id === id);
	}
}

// ---- A database that fails on purpose ------------------------------------------------------------

interface Faults {
	/** Queries whose text contains this raise (division by zero), while `on` is true. */
	marker: string | null;
	on: boolean;
	/** The next this-many transactions fail to start, as when the database cannot be reached. */
	beginFailures: number;
}

/** `db`, with the faults in `faults` injected into every transaction the hub opens. */
function faulty(db: postgres.Sql, faults: Faults): postgres.Sql {
	type Fn = (...args: unknown[]) => unknown;
	const wrap = <T extends object>(sql: T): T =>
		new Proxy(sql, {
			apply(target, self, args: unknown[]) {
				const strings = args[0];
				if (faults.on && faults.marker && Array.isArray(strings) && 'raw' in strings && strings.join('').includes(faults.marker)) {
					return (target as unknown as postgres.Sql)`SELECT 1/0 AS boom`;
				}
				return Reflect.apply(target as Fn, self, args);
			},
			get(target, prop) {
				const value = Reflect.get(target, prop, target) as unknown;
				if (prop === 'savepoint' && typeof value === 'function') {
					return (...args: unknown[]) => {
						const fn = args.at(-1) as Fn;
						return (value as Fn).call(target, ...args.slice(0, -1), (sp: object) => fn(wrap(sp)));
					};
				}
				return typeof value === 'function' ? (value as Fn).bind(target) : value;
			}
		});
	return new Proxy(db, {
		get(target, prop) {
			if (prop === 'begin') {
				return (...args: unknown[]) => {
					if (faults.beginFailures > 0) {
						faults.beginFailures--;
						return Promise.reject(new Error('The database cannot be reached.'));
					}
					const fn = args.at(-1) as Fn;
					return (target.begin as Fn)(...args.slice(0, -1), (tx: object) => fn(wrap(tx)));
				};
			}
			const value = Reflect.get(target, prop, target) as unknown;
			return typeof value === 'function' ? (value as Fn).bind(target) : value;
		}
	});
}

/** my_profile's query, and only its. */
const MY_PROFILE = 'FROM social_user_private WHERE did';

// ---- Amplification ----------------------------------------------------------------------------

describe('what one person can make the server hold', () => {
	test('is at most connectionsPerPerson x queueMaxBytes, however they subscribe', async () => {
		const holdings = new Holdings();
		const fanout = new Fanout(db, silentLog);
		const { connectionsPerPerson, queueMaxBytes } = fanout.limits;
		const sinks: Sink[] = [];
		try {
			const conns = [];
			for (let i = 0; i < 64; i++) {
				try {
					conns.push(fanout.open(ann, `tab-${i}`));
				} catch {
					break;
				}
			}
			expect(conns.length).toBe(connectionsPerPerson);
			for (const conn of conns) {
				const sink = new Sink(queueMaxBytes, holdings);
				sinks.push(sink);
				fanout.attach(conn, sink as never);
			}
			// The heaviest public rows there are, asked for over and over: the same 300 people
			// (duplicates), and 300 people less one (all different, nearly all the same rows).
			for (const conn of conns) {
				const add = Array.from({ length: 256 }, (_, j) =>
					j % 2 === 0 ? { id: `same${j}`, users: bulky } : { id: `less${j}`, users: bulky.filter((_d, k) => k !== j % bulky.length) }
				);
				await fanout.subscribe(conn, add);
			}
			expect(holdings.peak).toBeLessThanOrEqual(connectionsPerPerson * queueMaxBytes);
			for (const sink of sinks) expect(sink.peak).toBeLessThanOrEqual(queueMaxBytes);
		} finally {
			fanout.stop();
		}
	}, 60_000);

	test('a duplicate of a subscription already open on the connection is refused, so no frame repeats rows', async () => {
		const s = serveHub(db);
		try {
			const raw = await s.raw(ann);
			const hello = (await raw.next((e) => e.event === 'hello')).data as { connectionId: string };
			const response = await s.post(REALTIME_PATHS.subscriptions, ann, {
				connectionId: hello.connectionId,
				add: [
					{ id: 'a', users: [ben, cat] },
					{ id: 'b', users: [cat, ben, cat] },
					{ id: 'p', view: 'group_posts', args: [G, 20] },
					{ id: 'q', view: 'group_posts', args: [G, 20.4] },
					// Past the most a view returns, every limit is the same set.
					{ id: 'r', view: 'group_posts', args: [G, 500] },
					{ id: 's', view: 'group_posts', args: [G, 501] }
				]
			});
			const { refused } = (await response.json()) as { refused: { id: string }[] };
			expect(refused.map((r) => r.id)).toEqual(['b', 'q', 's']);
			const frame = await raw.next((e) => e.event === 'rows');
			expect((frame.data as RowsEvent).subs.map((u) => u.id).sort()).toEqual(['a', 'p', 'r']);
			// Once the first is gone, the same rows can be asked for again.
			const again = await s.post(REALTIME_PATHS.subscriptions, ann, { connectionId: hello.connectionId, remove: ['a'], add: [{ id: 'b', users: [ben, cat] }] });
			expect(((await again.json()) as { refused: unknown[] }).refused).toEqual([]);
			raw.cancel();
		} finally {
			await s.stop();
		}
	});

	test('the people across one connection’s users subscriptions are capped', async () => {
		const fanout = new Fanout(db, silentLog);
		try {
			const conn = fanout.open(ann, 'people');
			fanout.attach(conn, new Sink(fanout.limits.queueMaxBytes, new Holdings()) as never);
			const thousand = (n: number) => Array.from({ length: 1000 }, (_, i) => `did:plc:p${n}x${i}`);
			const refused = await fanout.subscribe(conn, [1, 2, 3, 4, 5].map((n) => ({ id: `u${n}`, users: thousand(n) })));
			expect(refused.map((r) => r.id)).toEqual(['u5']);
			expect(refused[0]!.message).toContain('people');
		} finally {
			fanout.stop();
		}
	});

	test('a set too large for any queue is answered with an error; the connection and its other views stay', async () => {
		const holdings = new Holdings();
		const fanout = new Fanout(db, silentLog, { queueMaxBytes: 64 * 1024 });
		try {
			const conn = fanout.open(ann, 'small');
			const sink = new Sink(fanout.limits.queueMaxBytes, holdings);
			fanout.attach(conn, sink as never);
			// About 150 KB of rows: more than this queue holds even when empty.
			await fanout.subscribe(conn, [
				{ id: 'big', users: bulky },
				{ id: 'me', view: 'my_profile', args: [] }
			]);
			expect(sink.update('big')).toMatchObject({ error: expect.stringContaining('too large') });
			expect(sink.update('me')).toMatchObject({ rows: [{ did: ann }] });
			expect(sink.peak).toBeLessThanOrEqual(fanout.limits.queueMaxBytes);
			expect(sink.dead).toBe(false);
			expect(fanout.stats()).toEqual({ connections: 1, subscriptions: 1, people: 1 });
		} finally {
			fanout.stop();
		}
	});
});

// ---- Failures -----------------------------------------------------------------------------------

describe('a failing view or pass', () => {
	test('a view that raises fails only its own subscription, with an error part; the rest are answered and later passes run', async () => {
		const faults: Faults = { marker: MY_PROFILE, on: true, beginFailures: 0 };
		const logged: unknown[] = [];
		const log = { info() {}, warn: (...a: unknown[]) => void logged.push(a), error: (...a: unknown[]) => void logged.push(a) };
		const fanout = new Fanout(faulty(db, faults), log);
		try {
			const conn = fanout.open(ann, 'f1');
			const sink = new Sink(fanout.limits.queueMaxBytes, new Holdings());
			fanout.attach(conn, sink as never);
			await fanout.subscribe(conn, [
				{ id: 'me', view: 'my_profile', args: [] },
				{ id: 'chats', view: 'my_chats', args: [] },
				{ id: 'posts', view: 'group_posts', args: [G, 10] }
			]);
			// Answered before subscribe returned.
			expect(sink.update('me')).toMatchObject({ error: expect.any(String) });
			expect(sink.update('chats')).toEqual({ id: 'chats', rows: [] });
			expect(sink.update('posts')).toMatchObject({ rows: [{ seq: 1 }] });
			// The failed one is no longer live, so it does not fail every pass after.
			expect(fanout.stats().subscriptions).toBe(2);
			// Logged by view and error code only: nothing of the query, its arguments or its rows.
			expect(logged).toEqual([['realtime: a view failed', { view: 'my_profile', code: '22012' }]]);
			await fanout.subscribe(conn, [{ id: 'keys', view: 'my_chat_keys', args: [] }]);
			expect(sink.update('keys')).toEqual({ id: 'keys', rows: [] });
			// Once the view works again, asking again answers rows.
			faults.on = false;
			await fanout.subscribe(conn, [{ id: 'me', view: 'my_profile', args: [] }]);
			expect(sink.update('me')).toMatchObject({ rows: [{ did: ann }] });
		} finally {
			fanout.stop();
		}
	});

	test('a subscribe answers only once its first rows or an error are on the stream, even when a whole pass fails', async () => {
		const faults: Faults = { marker: null, on: false, beginFailures: 1 };
		const fanout = new Fanout(faulty(db, faults), silentLog, { retryMs: 20 });
		try {
			const conn = fanout.open(ann, 'f2');
			const sink = new Sink(fanout.limits.queueMaxBytes, new Holdings());
			fanout.attach(conn, sink as never);
			await fanout.subscribe(conn, [{ id: 'me', view: 'my_profile', args: [] }]);
			expect(sink.update('me')).toMatchObject({ error: expect.any(String) });
			expect(fanout.stats().subscriptions).toBe(0);
			await fanout.subscribe(conn, [{ id: 'me', view: 'my_profile', args: [] }]);
			expect(sink.update('me')).toMatchObject({ rows: [{ did: ann }] });
		} finally {
			fanout.stop();
		}
	});

	test('the transport reports an error part and asks again until the view answers', async () => {
		const faults: Faults = { marker: MY_PROFILE, on: true, beginFailures: 0 };
		const s = serveHub(faulty(db, faults));
		try {
			const c = s.client(ann, 'retry', { retryMinMs: 50, retryMaxMs: 400 });
			const errors: string[] = [];
			let rows: unknown[] | null = null;
			c.subscribe(
				'my_profile',
				[],
				(r) => (rows = r),
				(e) => errors.push(e.message)
			);
			await until(() => errors.length, (n) => n >= 1, 'an error');
			expect(rows).toBeNull();
			faults.on = false;
			await until(() => rows, (r) => r !== null && r.length === 1, 'rows after the retry');
			c.close();
		} finally {
			await s.stop();
		}
	});
});

// ---- Streams from one address -------------------------------------------------------------------

describe('streams from one address', () => {
	/** Opens streams for made-up people, 8 each (the per-person cap), all from `address`, until one is refused. */
	function fill(fanout: Fanout, address: string | null, prefix: string, max = 200) {
		const opened = [];
		for (let i = 0; i < max; i++) {
			try {
				opened.push(fanout.open(`did:plc:${prefix}${Math.floor(i / fanout.limits.connectionsPerPerson)}`, `${prefix}-${i}`, address));
			} catch (error) {
				return { opened, refused: error as Error & { retryAfterSeconds?: number } };
			}
		}
		return { opened, refused: null };
	}

	test('are capped across accounts, and a slot frees when one closes', () => {
		const fanout = new Fanout(db, silentLog);
		try {
			const cap = fanout.limits.connectionsPerAddress;
			expect(cap).toBeGreaterThan(fanout.limits.connectionsPerPerson);
			const { opened, refused } = fill(fanout, '203.0.113.7', 'many');
			expect(opened).toHaveLength(cap);
			expect(refused?.name).toBe('TooManyConnections');
			expect(refused?.retryAfterSeconds).toBeGreaterThanOrEqual(1);
			// The message says what happened without naming the address.
			expect(refused?.message).not.toContain('203.0.113.7');
			// Another address is not affected.
			expect(() => fanout.open('did:plc:elsewhere', 'e1', '198.51.100.1')).not.toThrow();
			fanout.close(opened[0]!);
			expect(() => fanout.open('did:plc:latecomer', 'l1', '203.0.113.7')).not.toThrow();
			expect(() => fanout.open('did:plc:latecomer', 'l2', '203.0.113.7')).toThrow();
		} finally {
			fanout.stop();
		}
	});

	test('IPv6 addresses in one /64 count together; another /64 does not', () => {
		const fanout = new Fanout(db, silentLog);
		try {
			const cap = fanout.limits.connectionsPerAddress;
			// Spelled every way one /64 can be: compressed, expanded, upper case, with a zone.
			const mates = ['2001:db8:1:2::1', '2001:0DB8:0001:0002:ffff:0:0:9', '2001:db8:1:2:abcd::%eth0'];
			for (let n = 0; n < cap; n++) fanout.open(`did:plc:six${Math.floor(n / 8)}`, `six-${n}`, mates[n % mates.length]!);
			expect(() => fanout.open('did:plc:sixmore', 'x', '2001:db8:1:2:9999::1')).toThrow();
			// The neighbouring /64 is someone else.
			expect(() => fanout.open('did:plc:neighbour', 'y', '2001:db8:1:3::1')).not.toThrow();
			// An IPv4 address written as IPv6 is that IPv4 address.
			fill(fanout, '192.0.2.10', 'four');
			expect(() => fanout.open('did:plc:mapped', 'z', '::ffff:192.0.2.10')).toThrow();
		} finally {
			fanout.stop();
		}
	});

	test('an unknown address is not capped by address; the per-person and total caps still are', () => {
		const fanout = new Fanout(db, silentLog, { connections: 300 });
		try {
			const { opened, refused } = fill(fanout, null, 'unknown', 400);
			expect(opened).toHaveLength(300);
			expect(refused?.message).toContain('busy');
			fanout.stop();
			const again = new Fanout(db, silentLog);
			try {
				for (let i = 0; i < again.limits.connectionsPerPerson; i++) again.open('did:plc:one', `one-${i}`, null);
				expect(() => again.open('did:plc:one', 'one-more', null)).toThrow('too many tabs');
			} finally {
				again.stop();
			}
		} finally {
			fanout.stop();
		}
	});
});

describe('streams of members of other deployments', () => {
	const fed = (fanout: Fanout, i: number, app: string, address: string | null) => fanout.open(`did:web:m${i}.evil.example`, `fed:${app}-${i}`, address, null, app);

	test('have totals of their own, per app and per app server, and never take this site’s members’ share', () => {
		const fanout = new Fanout(db, silentLog, { connections: 10, federatedConnections: 6, federatedPerApp: 3, federatedPerAddress: 4 });
		try {
			for (let i = 0; i < 3; i++) fed(fanout, i, 'did:web:a.example', null);
			// One app, under any number of addresses.
			expect(() => fed(fanout, 3, 'did:web:a.example', '198.51.100.9')).toThrow('other servers');
			// One address, under any number of made-up apps.
			fed(fanout, 4, 'did:web:b.example', '203.0.113.9');
			expect(() => fed(fanout, 5, 'did:web:c.example', '203.0.113.9')).not.toThrow();
			fed(fanout, 6, 'did:web:c.example', '203.0.113.10');
			// Full: 6 in all.
			expect(() => fed(fanout, 7, 'did:web:d.example', '203.0.113.11')).toThrow('other servers');
			// This site's members still have all ten, from the address the apps used too.
			for (let i = 0; i < 10; i++) fanout.open(`did:plc:own${i}`, `own-${i}`, '203.0.113.9');
			expect(() => fanout.open('did:plc:own10', 'own-10', null)).toThrow('busy');
			// A federated stream that closes frees its place.
			fanout.closeFor('did:web:m6.evil.example');
			expect(() => fed(fanout, 8, 'did:web:d.example', '203.0.113.11')).not.toThrow();
		} finally {
			fanout.stop();
		}
	});

	test('a federated session’s HEAD on the stream is refused and holds nothing', async () => {
		const s = serveHub(db);
		try {
			const res = await fetch(s.url + REALTIME_PATHS.stream, { method: 'HEAD', headers: { 'x-test-did': ann, 'x-test-session': 'fed:head' } });
			expect(res.status).toBe(405);
			const own = await fetch(s.url + REALTIME_PATHS.stream, { method: 'HEAD', headers: { 'x-test-did': ann, 'x-test-session': 'head' } });
			expect(own.status).toBe(405);
			expect(s.hub.stats().connections).toBe(0);
		} finally {
			await s.stop();
		}
	});
});

describe('a stream past its age', () => {
	test('is closed without a sign-out, so the client reconnects and its session is checked again', async () => {
		const fanout = new Fanout(db, silentLog);
		try {
			const enqueued: string[] = [];
			let closed = false;
			const controller = {
				desiredSize: 1024,
				enqueue: (chunk: Uint8Array) => void enqueued.push(new TextDecoder().decode(chunk)),
				close: () => void (closed = true),
				error: () => undefined
			} as unknown as ReadableStreamDefaultController<Uint8Array>;
			const conn = fanout.open(ann, 'aged', null);
			fanout.attach(conn, controller);
			const young = fanout.open(ben, 'young', null);
			fanout.closeAged(conn.openedAt + fanout.limits.connectionMaxAgeMs - 1);
			expect(closed).toBe(false);
			fanout.closeAged(conn.openedAt + fanout.limits.connectionMaxAgeMs);
			expect(closed).toBe(true);
			expect(conn.closed).toBe(true);
			expect(enqueued.some((e) => e.includes('signedOut'))).toBe(false);
			void young;
		} finally {
			fanout.stop();
		}
	});
});

// ---- Too many streams ---------------------------------------------------------------------------

describe('a refused stream', () => {
	test('is a 429 with Retry-After, and the transport waits that long instead of hammering', async () => {
		const s = serveHub(db, { limits: { connectionsPerPerson: 1 } });
		try {
			const first = await s.raw(ann, 'first');
			await first.next((e) => e.event === 'hello');
			const refused = await fetch(s.url + REALTIME_PATHS.stream, { headers: { 'x-test-did': ann, 'x-test-session': 'second' } });
			expect(refused.status).toBe(429);
			expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
			expect(((await refused.json()) as { error: string }).error).toBe('RateLimited');

			let attempts = 0;
			const c = connectRealtime({
				baseUrl: s.url,
				retryMinMs: 20,
				retryMaxMs: 100,
				fetch: (input, init) => {
					if (input.endsWith(REALTIME_PATHS.stream)) attempts++;
					const headers = new Headers(init.headers);
					headers.set('x-test-did', ann);
					headers.set('x-test-session', 'second');
					return fetch(input, { ...init, headers });
				}
			});
			// Several retry intervals pass: still one attempt, as Retry-After asked.
			await sleep(400);
			expect(attempts).toBe(1);
			expect(c.status()).toBe('disconnected');
			c.close();
			first.cancel();
		} finally {
			await s.stop();
		}
	});
});
