/**
 * The whole social space as the app builds it (`composeSocial`), on a real Postgres and a real
 * socket. The index and the hub are each tested on their own with a stand-in for the other; this
 * is the two together: a write through the API's routes reaches an open client, a client's own
 * call reaches the tables the index holds in memory, the index's copy still equals the database
 * afterwards, and signing out reaches the push devices.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type postgres from 'postgres';
import { loadConfig, type MemoryGateway, type RequestIdentity } from '@dogpark/api';
import { createFakeCommunities } from '@dogpark/api/testing';
import { dmChatId } from '@dogpark/crypto';
import { connectRealtime, type RealtimeClient, type ViewArgs, type ViewName, type ViewRow } from '@dogpark/index';
import { createSql } from '../db/client.ts';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { composeSocial, type ComposedSocial } from './compose.ts';
import { onSignedOut, signedOut } from './identity/signed-out.ts';
import { expectCopyMatches, keptLog } from './index/testing.ts';

const ORIGIN = 'http://localhost:8787';
/** Two communities in one process. Requests go to `a`'s app unless they say otherwise. */
const communities = createFakeCommunities();
communities.add({ id: 'a', name: 'Park A', origin: ORIGIN });
communities.add({ id: 'b', name: 'Park B' });

let t: TestDb;
let wide: postgres.Sql;
let social: ComposedSocial;
let server: ReturnType<typeof Bun.serve>;
let url: string;
let mediaDir: string;
const log = keptLog();
const clients: RealtimeClient[] = [];
/** Who each test session is: stands in for the site's cookie. */
const sessions = new Map<string, RequestIdentity>();

beforeAll(async () => {
	t = await createTestDb('social_compose');
	wide = createSql(t.url, { max: 12 });
	mediaDir = await mkdtemp(join(tmpdir(), 'dogpark-compose-'));
	const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1', PUBLIC_URL: ORIGIN, MEDIA_DRIVER: 'fs', MEDIA_FS_DIR: mediaDir });
	social = await composeSocial({
		config,
		db: wide,
		// The memory gateway never asks for a member's OAuth session.
		sessions: { restore: () => Promise.resolve(null) },
		directory: { findable: () => true },
		communities,
		now: () => Date.now(),
		log,
		app: { rateLimits: { writes: { limit: 10_000, windowMs: 60_000 }, location: { limit: 10_000, windowMs: 60_000 } } }
	});
	server = Bun.serve({
		port: 0,
		idleTimeout: 0,
		fetch: (request) => {
			const community = request.headers.get('x-test-community') ?? 'a';
			return social.fetch(request, sessions.get(request.headers.get('x-test-session') ?? '') ?? null, { id: community, origin: communities.originOf(community) });
		}
	});
	url = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
	for (const c of clients) c.close();
	await social?.stop();
	await server?.stop(true);
	await wide?.end({ timeout: 2 });
	await t?.drop();
	if (mediaDir) await rm(mediaDir, { recursive: true, force: true });
});

interface Person {
	did: string;
	handle: string;
	session: string;
}

async function api<T = any>(who: Person, method: string, path: string, body?: unknown, community = 'a'): Promise<{ status: number; body: T }> {
	const response = await fetch(url + path, {
		method,
		headers: { 'x-test-session': who.session, 'x-test-community': community, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	const text = await response.text();
	return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

/** A member as the site makes one: an account, the copy of their profile, a session, onboarding. */
async function person(name: string): Promise<Person> {
	const handle = `${name}.test`;
	const { did } = (social.gateway as MemoryGateway).account(handle);
	const now = Date.now();
	await social.index.putUser({ did, handle, displayName: name, avatarUrl: '', bio: '', e2eePublicKey: `pk-${name}`, createdAt: now, updatedAt: now });
	const who = { did, handle, session: `session-${name}` };
	sessions.set(who.session, { did, handle, sessionId: who.session, access: 'granted' });
	expect((await api(who, 'GET', '/api/me')).status).toBe(200);
	expect((await api(who, 'POST', '/api/me/onboarding', {})).status).toBe(200);
	return who;
}

function client(who: Person, community = 'a'): RealtimeClient {
	const c = connectRealtime({
		baseUrl: url,
		retryMinMs: 50,
		retryMaxMs: 200,
		fetch: (input, init) => {
			const headers = new Headers(init.headers);
			headers.set('x-test-session', who.session);
			headers.set('x-test-community', community);
			return fetch(input, { ...init, headers });
		}
	});
	clients.push(c);
	return c;
}

async function until<T>(read: () => T, ok: (value: T) => boolean, what: string, ms = 5000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const value = read();
		if (ok(value)) return value;
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 10));
	}
}

function watch<V extends ViewName>(c: RealtimeClient, view: V, args: ViewArgs<V>) {
	let rows: ViewRow<V>[] | null = null;
	c.subscribe(view, args, (r) => (rows = r));
	return {
		until: (ok: (rows: ViewRow<V>[]) => boolean, what: string = view) =>
			until(() => rows, (r) => r !== null && ok(r), what) as Promise<ViewRow<V>[]>
	};
}

test('a post made through the API reaches a member who has the group open', async () => {
	const ann = await person('ann');
	const ben = await person('ben');

	const made = await api(ann, 'POST', '/api/groups', {
		name: 'Onion Growers',
		address: 'onion-growers',
		description: 'Layers, mostly.',
		visibility: 'public',
		joinPolicy: 'open',
		listed: true
	});
	expect(made.status).toBe(200);
	const groupDid = made.body.group.did as string;
	expect((await api(ben, 'POST', `/api/groups/${groupDid}/join`, {})).body.status).toBe('admitted');

	const bens = client(ben);
	const posts = watch(bens, 'group_posts', [groupDid, 20]);
	const groups = watch(bens, 'my_groups', []);
	await posts.until((rows) => rows.length === 0, 'the empty group');
	await groups.until((rows) => rows.some((g) => g.did === groupDid), 'the group in my_groups');

	const posted = await api(ann, 'POST', '/api/posts', { groupDid, text: 'First harvest is in.' });
	expect(posted.status).toBe(200);
	const seen = await posts.until((rows) => rows.some((p) => p.uri === posted.body.uri), 'the post');
	expect(seen).toHaveLength(1);

	expect((await social.index.getPost(posted.body.uri))?.groupDid).toBe(groupDid);
	// Membership is one of the tables the index holds in memory; the join above is already in it.
	expect(social.index.getMembership(groupDid, ben.did)).toBeDefined();
});

test('live views list what the stream’s own community shows, follow added groups, and never pass the access rules', async () => {
	const ida = await person('ida');
	const jo = await person('jo');
	const make = async (who: Person, community: string, address: string, visibility: 'public' | 'private') => {
		const res = await api(who, 'POST', '/api/groups', { name: address, address, visibility, joinPolicy: 'open', listed: true }, community);
		expect(res.status).toBe(200);
		return res.body.group.did as string;
	};
	const inA = await make(ida, 'a', 'walks-a', 'public');
	const inB = await make(ida, 'b', 'walks-b', 'public');
	const secretB = await make(ida, 'b', 'secret-b', 'private');
	await api(ida, 'POST', '/api/posts', { groupDid: inB, text: 'From B' }, 'b');
	const secretPost = (await api(ida, 'POST', '/api/posts', { groupDid: secretB, text: 'Members only' }, 'b')).body.uri as string;
	expect((await api(jo, 'POST', `/api/groups/${inA}/join`, {})).status).toBe(200);
	expect((await api(jo, 'POST', `/api/groups/${inB}/join`, {}, 'b')).status).toBe(200);

	const inAppA = client(jo, 'a');
	const inAppB = client(jo, 'b');
	const groupsA = watch(inAppA, 'my_groups', []);
	const feedA = watch(inAppA, 'home_posts', [20]);
	const groupsB = watch(inAppB, 'my_groups', []);
	await groupsA.until((rows) => rows.map((g) => g.did).join() === inA, 'A lists only its own group');
	await groupsB.until((rows) => rows.map((g) => g.did).join() === inB, 'B lists only its own group');
	await feedA.until((rows) => rows.length === 0, 'nothing from B in A’s feed');

	// Added to A's app, B's group shows there live; removed, it goes.
	expect((await api(jo, 'POST', '/api/community/added-groups', { groupDid: inB })).status).toBe(200);
	await groupsA.until((rows) => rows.some((g) => g.did === inB), 'the added group in A');
	await feedA.until((rows) => rows.some((p) => p.text === 'From B'), 'its posts in A’s feed');

	// A private group of B: whichever app asks, a non-member reads nothing of it, even directly.
	expect((await api(jo, 'POST', '/api/community/added-groups', { groupDid: secretB })).status).toBe(404);
	const secretA = watch(inAppA, 'post_by_uri', [secretPost]);
	const secretFromB = watch(inAppB, 'group_posts', [secretB, 20]);
	await secretA.until((rows) => rows.length === 0, 'nothing of the private group in A');
	await secretFromB.until((rows) => rows.length === 0, 'nothing of the private group in B');

	// Leaving B's group ends it in both apps at once.
	expect((await api(jo, 'POST', `/api/groups/${inB}/leave`, {}, 'b')).status).toBe(200);
	await groupsB.until((rows) => rows.length === 0, 'gone from B');
	await groupsA.until((rows) => !rows.some((g) => g.did === inB), 'gone from A');

	expect((await api(jo, 'DELETE', `/api/community/added-groups?groupDid=${encodeURIComponent(inB)}`)).status).toBe(200);
	expect((await api(jo, 'POST', `/api/groups/${inB}/join`, {}, 'b')).status).toBe(200);
	await groupsB.until((rows) => rows.some((g) => g.did === inB), 'back in B');
	await groupsA.until((rows) => rows.map((g) => g.did).join() === inA, 'not back in A, which no longer lists it');
});

test('a chat started by a client reaches the other person and the index', async () => {
	const cat = await person('cat');
	const dan = await person('dan');
	const cats = client(cat);
	const dans = client(dan);
	await until(() => cats.status(), (s) => s === 'connected', 'cat connecting');
	const chats = watch(dans, 'my_chats', []);
	await chats.until((rows) => rows.length === 0, 'no chats yet');

	const chatId = dmChatId(cat.did, dan.did);
	await cats.call('create_chat', {
		chatId,
		kind: 'dm',
		title: '',
		keys: [
			{ did: cat.did, wrappedKey: 'k1-cat' },
			{ did: dan.did, wrappedKey: 'k1-dan' }
		]
	});
	await chats.until((rows) => rows.some((c) => c.id === chatId), 'the chat');

	// The call answered only after the index took its changes: the API checks a chat upload against
	// these held rows, and a client may upload as soon as its call returns.
	expect(social.index.getChatMember(chatId, dan.did)?.memberDid).toBe(dan.did);
	expect(social.index.listChatMembers(chatId)).toHaveLength(2);
});

test('after both kinds of write, what the index holds is what the database holds', async () => {
	await social.hub.settled();
	await expectCopyMatches(social.index, t.sql);
});

test('signing out everywhere (or a ban) forgets every push device of the member; one browser signing out does not', async () => {
	// As `runtime.ts` wires it: the site's sign-out hook reaches the composed social space.
	const stop = onSignedOut((event) => social.signedOut(event));
	try {
		const gus = await person('gus');
		const hal = await person('hal');
		const token = (id: string) =>
			JSON.stringify({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: 'B'.repeat(87), auth: 'c'.repeat(22) } });
		for (const [who, id] of [[gus, 'gus-laptop'], [gus, 'gus-phone'], [hal, 'hal-phone']] as const) {
			expect((await api(who, 'POST', '/api/push/devices', { platform: 'web', token: token(id) })).status).toBe(200);
		}
		const stored = async (did: string) =>
			(await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM social_push_devices WHERE did = ${did}`)[0]!.n;
		expect(await stored(gus.did)).toBe(2);

		// One browser of two signing out: the server cannot tell which device was that browser's, so
		// it keeps both (that browser unregistered its own before posting /logout).
		await signedOut({ did: gus.did, sessionId: gus.session });
		expect(social.index.listPushDevices(gus.did)).toHaveLength(2);

		// Every session ended: nothing of theirs is pushed to again, and someone else's stay.
		await signedOut({ did: gus.did, sessionId: null });
		expect(social.index.listPushDevices(gus.did)).toEqual([]);
		expect(await stored(gus.did)).toBe(0);
		expect(social.index.listPushDevices(hal.did)).toHaveLength(1);
		expect(await stored(hal.did)).toBe(1);
	} finally {
		stop();
	}
});

test('the address the site reads reaches the hub through fetch: streams from one address are capped across accounts', async () => {
	const address = '203.0.113.50';
	const before = social.hub.stats().connections;
	const people = [];
	for (let i = 0; i < 9; i++) people.push(await person(`addr${i}`));
	const stream = (who: Person, n: number, from: string | null) =>
		social.fetch(new Request(`${url}/api/realtime/stream`), { did: who.did, handle: who.handle, sessionId: `${who.session}-${n}`, access: 'granted' }, null, from);
	const open: Response[] = [];
	let refused: Response | null = null;
	try {
		// Eight streams each (the per-person cap), from one address, until the address cap answers.
		outer: for (const who of people) {
			for (let n = 0; n < 8; n++) {
				const response = await stream(who, n, address);
				if (response.status !== 200) {
					refused = response;
					break outer;
				}
				open.push(response);
			}
		}
		expect(refused?.status).toBe(429);
		expect(refused?.headers.get('retry-after')).toBeTruthy();
		expect(open.length).toBeLessThan(9 * 8);
		// The same person from elsewhere, and from an address the site could not read, still gets in.
		const last = people.at(-1)!;
		const elsewhere = await stream(last, 100, '198.51.100.50');
		const unknown = await stream(last, 101, null);
		expect([elsewhere.status, unknown.status]).toEqual([200, 200]);
		open.push(elsewhere, unknown);
	} finally {
		for (const response of open) await response.body?.cancel();
		await refused?.body?.cancel();
	}
	// Closing them frees the address again.
	await until(() => social.hub.stats().connections, (n) => n <= before, 'the streams closed');
});

test('suspending a community closes its groups in open views of every app at once; restoring opens them', async () => {
	const kay = await person('kay');
	const made = await api(kay, 'POST', '/api/groups', { name: 'Shut', address: 'shut-a', visibility: 'public', joinPolicy: 'open', listed: true });
	const groupDid = made.body.group.did as string;
	await api(kay, 'POST', '/api/posts', { groupDid, text: 'Still here' });
	// The community as the database holds it, which the views read; the directory tells the hub.
	const id = '00000000-0000-4000-8000-0000000000aa';
	await wide`INSERT INTO community_slugs (slug, community_id, taken_at) VALUES ('shut-a', ${id}, now())`;
	await wide`INSERT INTO communities (id, slug, name, accent, status, provision_step, provision_key, created_by, created_at, updated_at)
		VALUES (${id}, 'shut-a', 'Shut', '#88aaff', 'provisioning', 'active', 'k', ${kay.did}, now(), now())`;
	await wide`INSERT INTO community_groups (group_did, community_id, claimed_at) VALUES (${groupDid}, ${id}, now())`;
	const fromB = watch(client(kay, 'b'), 'group_posts', [groupDid, 20]);
	await fromB.until((rows) => rows.length === 1, 'the post, before');
	try {
		await wide`UPDATE communities SET status = 'suspended' WHERE id = ${id}`;
		communities.setStatus('a', 'suspended');
		await fromB.until((rows) => rows.length === 0, 'closed in another community’s app');
	} finally {
		await wide`UPDATE communities SET status = 'provisioning' WHERE id = ${id}`;
		communities.setStatus('a', 'active');
	}
	await fromB.until((rows) => rows.length === 1, 'open again');
});

test('nothing was logged as an error along the way', () => {
	expect(log.lines.filter((line) => line.level === 'error')).toEqual([]);
});
