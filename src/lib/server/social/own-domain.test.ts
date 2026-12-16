/**
 * A session made on a community's own domain (docs/custom-domains.md, "Sessions on a community's
 * own domain"), through the app as the site builds it: it reaches that community's groups and
 * nothing else of the person's, by HTTP and by the live hub, while the same person at the
 * community's platform address is unchanged. And every route and live view is named in the rules
 * (`packages/api/src/domain/own-domain.ts`), so one added later is decided on purpose.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type postgres from 'postgres';
import {
	OWN_DOMAIN_CALLS,
	OWN_DOMAIN_ROUTES,
	OWN_DOMAIN_VIEWS,
	callRefusal,
	loadConfig,
	routeKeyOf,
	viewRefusal,
	withinRows,
	type MemoryGateway,
	type RequestIdentity
} from '@dogpark/api';
import { createFakeCommunities } from '@dogpark/api/testing';
import { connectRealtime, type RealtimeClient, type ViewArgs, type ViewName, type ViewRow } from '@dogpark/index';
import { createSql } from '../db/client.ts';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { composeSocial, type ComposedSocial } from './compose.ts';
import { createHomeStore } from './federation/home-store.ts';
import { VIEW_ARGS, isReducerName } from './hub/args.ts';
import { keptLog } from './index/testing.ts';

const ORIGIN = 'http://localhost:8788';
const communities = createFakeCommunities();
communities.add({ id: 'a', name: 'Park A', origin: ORIGIN });
communities.add({ id: 'b', name: 'Park B' });

let t: TestDb;
let wide: postgres.Sql;
let social: ComposedSocial;
let server: ReturnType<typeof Bun.serve>;
let url: string;
let mediaDir: string;
const clients: RealtimeClient[] = [];
const sessions = new Map<string, RequestIdentity>();

beforeAll(async () => {
	t = await createTestDb('social_own_domain');
	wide = createSql(t.url, { max: 12 });
	mediaDir = await mkdtemp(join(tmpdir(), 'dogpark-own-domain-'));
	const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1', PUBLIC_URL: ORIGIN, MEDIA_DRIVER: 'fs', MEDIA_FS_DIR: mediaDir });
	social = await composeSocial({
		config,
		db: wide,
		sessions: { restore: () => Promise.resolve(null) },
		directory: { findable: () => true },
		communities,
		now: () => Date.now(),
		log: keptLog(),
		app: { rateLimits: { writes: { limit: 10_000, windowMs: 60_000 }, location: { limit: 10_000, windowMs: 60_000 } } },
		// With a home, so its routes are among those every one of which must be named.
		home: {
			store: createHomeStore(wide),
			resolveDid: () => Promise.resolve(null),
			name: 'Test',
			terms: null,
			communities: { all: () => [], iconUrl: () => '' }
		}
	});
	server = Bun.serve({
		port: 0,
		idleTimeout: 0,
		fetch: (request) => {
			const community = request.headers.get('x-test-community') ?? 'a';
			// What `mount.ts` sets from the host: here a header stands in for "came to its own domain".
			const own = request.headers.get('x-test-own') === '1';
			return social.fetch(request, sessions.get(request.headers.get('x-test-session') ?? '') ?? null, {
				id: community,
				origin: communities.originOf(community),
				ownDomain: own ? { platformOrigin: 'https://a.dogpark.test' } : null
			});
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

interface Where {
	community?: string;
	own?: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers of many shapes, read loosely by the tests
async function api<T = any>(who: Person | null, method: string, path: string, body?: unknown, where: Where = {}): Promise<{ status: number; body: T }> {
	const response = await fetch(url + path, {
		method,
		headers: {
			'x-test-session': who?.session ?? '',
			'x-test-community': where.community ?? 'a',
			'x-test-own': where.own ? '1' : '0',
			...(body === undefined ? {} : { 'content-type': 'application/json' })
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	const text = await response.text();
	let parsed: unknown = null;
	try {
		parsed = text ? JSON.parse(text) : null;
	} catch {
		parsed = text;
	}
	return { status: response.status, body: parsed as T };
}

const own: Where = { own: true };

async function person(name: string): Promise<Person> {
	const handle = `${name}.test`;
	const { did } = (social.gateway as MemoryGateway).account(handle);
	const now = Date.now();
	await social.index.putUser({ did, handle, displayName: name, avatarUrl: '', bio: '', e2eePublicKey: `pk-${name}`, createdAt: now, updatedAt: now });
	const who = { did, handle, session: `session-${name}` };
	sessions.set(who.session, { did, handle, sessionId: who.session, access: 'granted' });
	expect((await api(who, 'POST', '/api/me/onboarding', {})).status).toBe(200);
	return who;
}

async function group(who: Person, community: string, address: string, visibility: 'public' | 'private' = 'public'): Promise<string> {
	const res = await api(who, 'POST', '/api/groups', { name: address, address, visibility, joinPolicy: 'open', listed: true }, { community });
	expect(res.status).toBe(200);
	return res.body.group.did as string;
}

function client(who: Person, where: Where = {}): RealtimeClient {
	const c = connectRealtime({
		baseUrl: url,
		retryMinMs: 50,
		retryMaxMs: 200,
		fetch: (input, init) => {
			const headers = new Headers(init.headers);
			headers.set('x-test-session', who.session);
			headers.set('x-test-community', where.community ?? 'a');
			headers.set('x-test-own', where.own ? '1' : '0');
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
	let error: Error | null = null;
	c.subscribe(
		view,
		args,
		(r) => (rows = r),
		(e) => (error = e)
	);
	return {
		until: (ok: (rows: ViewRow<V>[]) => boolean, what: string = view) => until(() => rows, (r) => r !== null && ok(r), what) as Promise<ViewRow<V>[]>,
		refused: () => until(() => error, (e) => e !== null, `${view} refused`) as Promise<Error>
	};
}

// ----- Everything is named ----------------------------------------------------------------------

describe('every route, live view and call is named', () => {
	test('each route of the app is allowed or refused by name, and the table names no route that is not there', () => {
		// Middleware is listed by Hono as `ALL` on a wildcard; the remote prefix is a route of that shape too.
		const routes = social.routes.filter((r) => !(r.method === 'ALL' && (r.path === '/*' || r.path === '*') ) && !(r.method === 'ALL' && r.path.endsWith('/*') && !r.path.startsWith('/remote')));
		const keys = new Set(routes.map((r) => `${r.method} ${r.path}`));
		const unnamed = [...keys].filter((k) => !(k in OWN_DOMAIN_ROUTES));
		expect(unnamed).toEqual([]);
		const stale = Object.keys(OWN_DOMAIN_ROUTES).filter((k) => !keys.has(k));
		expect(stale).toEqual([]);
	});

	test('each live view and client call is named', () => {
		expect(Object.keys(OWN_DOMAIN_VIEWS).sort()).toEqual(Object.keys(VIEW_ARGS).sort());
		for (const name of Object.keys(OWN_DOMAIN_CALLS)) expect(isReducerName(name)).toBe(true);
		const reducers = ['mark_notifications_read', 'mark_channel_read', 'create_chat', 'send_chat_message', 'delete_chat_message', 'add_chat_members', 'remove_chat_member', 'leave_chat', 'rekey_chat', 'rename_chat', 'set_chat_member_role', 'mark_chat_read', 'set_chat_muted'];
		expect(Object.keys(OWN_DOMAIN_CALLS).sort()).toEqual(reducers.sort());
		for (const name of reducers) expect(isReducerName(name)).toBe(true);
	});

	test('a route, view or call nobody named is refused', () => {
		expect(routeKeyOf('GET', '/api/something-new')).toBeNull();
		expect(routeKeyOf('POST', '/api/me')).toBeNull();
		expect(viewRefusal('a_new_view', [], () => true)).not.toBeNull();
		expect(callRefusal('a_new_call', {}, () => true)).not.toBeNull();
	});

	test('a fixed path wins over a parameter', () => {
		expect(routeKeyOf('GET', '/api/groups/search')).toBe('GET /api/groups/search');
		expect(routeKeyOf('GET', '/api/groups/did:plc:x')).toBe('GET /api/groups/:did');
		expect(routeKeyOf('GET', '/remote/example.com/api/groups/x')).toBe('ALL /remote/*');
		expect(routeKeyOf('HEAD', '/media/abc')).toBe('GET /media/:id');
	});

	test('rows: groups by their own DID, chats never, the person’s location and key backup blanked', () => {
		const inside = (g: string) => g === 'did:in';
		expect(withinRows('my_groups', [{ did: 'did:in' }, { did: 'did:out' }], inside)).toEqual([{ did: 'did:in' }]);
		expect(withinRows('my_notifications', [{ groupDid: '' }, { groupDid: 'did:in' }, { groupDid: 'did:out' }], inside)).toEqual([{ groupDid: 'did:in' }]);
		expect(withinRows('my_notify_settings', [{ scope: 'chat', target: 'c1' }, { scope: 'group', target: 'did:in' }], inside)).toEqual([{ scope: 'group', target: 'did:in' }]);
		expect(withinRows('my_chats', [{ id: 'c1' }], inside)).toEqual([]);
		expect(withinRows('my_profile', [{ did: 'me', onboarded: true, keyBackup: '{"k":1}', location: '{"lat":1}' }], inside)).toEqual([
			{ did: 'me', onboarded: true, keyBackup: '', location: '' }
		]);
	});
});

// ----- HTTP -------------------------------------------------------------------------------------

describe('over HTTP, a session on the own domain', () => {
	let ann: Person;
	let ben: Person;
	let inA: string;
	let privateA: string;
	let inB: string;
	let postB: string;

	beforeAll(async () => {
		ann = await person('ann');
		ben = await person('ben');
		inA = await group(ann, 'a', 'walks-a');
		privateA = await group(ben, 'a', 'secret-a', 'private');
		inB = await group(ben, 'b', 'walks-b');
		postB = (await api(ben, 'POST', '/api/posts', { groupDid: inB, text: 'From B' }, { community: 'b' })).body.uri as string;
		expect((await api(ann, 'POST', `/api/groups/${inB}/join`, {}, { community: 'b' })).status).toBe(200);
		// Ann added B's group to A's app at A's platform address.
		expect((await api(ann, 'POST', '/api/community/added-groups', { groupDid: inB })).status).toBe(200);
	});

	test('reads and writes in the community’s own groups', async () => {
		expect((await api(ann, 'GET', `/api/groups/${inA}`, undefined, own)).status).toBe(200);
		const posted = await api(ann, 'POST', '/api/posts', { groupDid: inA, text: 'At home' }, own);
		expect(posted.status).toBe(200);
		expect((await api(ann, 'POST', '/api/comments', { postUri: posted.body.uri, text: 'Yes' }, own)).status).toBe(200);
	});

	test('reaches no group of another community, though the person is a member and added it', async () => {
		expect((await api(ann, 'GET', `/api/groups/${inB}`, undefined, own)).status).toBe(403);
		expect((await api(ann, 'GET', `/api/groups/${inB}/members`, undefined, own)).status).toBe(403);
		expect((await api(ann, 'POST', '/api/posts', { groupDid: inB, text: 'Sneaky' }, own)).status).toBe(403);
		expect((await api(ann, 'POST', '/api/comments', { postUri: postB, text: 'Sneaky' }, own)).status).toBe(403);
		expect((await api(ann, 'POST', `/api/groups/${inB}/leave`, {}, own)).status).toBe(403);
		expect((await api(ann, 'GET', '/api/community/added-groups', undefined, own)).status).toBe(403);
		const lookup = await api(ann, 'GET', `/api/groups/lookup?address=walks-b`, undefined, own);
		expect(lookup.body?.group ?? null).toBeNull();
		// At the platform address, all of it is as it was.
		expect((await api(ann, 'GET', `/api/groups/${inB}`)).status).toBe(200);
		expect((await api(ann, 'GET', '/api/community/added-groups')).body.groups.length).toBeGreaterThan(0);
	});

	test('lists only the community’s own groups, not added ones', async () => {
		const mine = await api(ann, 'GET', '/api/groups/search?q=walks', undefined, own);
		expect(mine.status).toBe(200);
		const dids = JSON.stringify(mine.body);
		expect(dids).toContain(inA);
		expect(dids).not.toContain(inB);
	});

	test('the person’s chats, chat key, location and push devices are not here', async () => {
		expect((await api(ann, 'GET', '/api/me/e2ee/backup', undefined, own)).status).toBe(403);
		expect((await api(ann, 'PUT', '/api/me/e2ee', { publicKey: 'x' }, own)).status).toBe(403);
		expect((await api(ann, 'PUT', '/api/me/location', { lat: 1, lng: 1 }, own)).status).toBe(403);
		expect((await api(ann, 'DELETE', '/api/me/location', undefined, own)).status).toBe(403);
		expect((await api(ann, 'POST', '/api/push/devices', { platform: 'web', token: 'x' }, own)).status).toBe(403);
		expect((await api(ann, 'POST', '/api/media/encrypted', {}, own)).status).toBe(403);
		expect((await api(ann, 'PUT', '/api/notify-settings', { scope: 'chat', target: 'c1', level: 'none' }, own)).status).toBe(403);
		expect((await api(ann, 'PUT', '/api/notify-settings', { scope: 'group', target: inB, level: 'none' }, own)).status).toBe(403);
		const me = await api(ann, 'GET', '/api/me', undefined, own);
		expect(me.status).toBe(200);
		expect(me.body.location ?? null).toBeNull();
		// Onboarding again here, with a location, is refused: onboarding is done.
		expect((await api(ann, 'POST', '/api/me/onboarding', { location: { lat: 1, lng: 1 } }, own)).status).toBe(403);
	});

	test('other deployments, and the federation’s session routes, are not reached', async () => {
		expect((await api(ann, 'GET', '/api/federation/groups', undefined, own)).status).toBe(403);
		expect((await api(ann, 'GET', '/remote/example.com/api/me', undefined, own)).status).toBe(403);
		expect((await api(ann, 'POST', '/xrpc/space.dogpark.federation.createSession', {}, own)).status).toBe(403);
		expect((await api(ann, 'GET', '/api/nothing-here', undefined, own)).status).toBe(403);
	});

	test('membership still decides inside: a non-member is not let into a private group, a member who left is out', async () => {
		expect((await api(ann, 'GET', `/api/groups/${privateA}/members`, undefined, own)).body.members).toEqual([]);
		expect((await api(ann, 'POST', '/api/posts', { groupDid: privateA, text: 'Hi' }, own)).status).toBe(403);
		expect((await api(ben, 'POST', `/api/groups/${inA}/join`, {}, own)).status).toBe(200);
		expect((await api(ben, 'POST', '/api/posts', { groupDid: inA, text: 'Member' }, own)).status).toBe(200);
		expect((await api(ben, 'POST', `/api/groups/${inA}/leave`, {}, own)).status).toBe(200);
		expect((await api(ben, 'POST', '/api/posts', { groupDid: inA, text: 'Gone' }, own)).status).toBe(403);
	});

	test('a moderator of a group elsewhere moderates nothing there from here', async () => {
		// Ben runs B's group; from A's own domain his powers there are gone.
		expect((await api(ben, 'GET', `/api/groups/${inB}/moderation/queue`, undefined, own)).status).toBe(403);
		expect((await api(ben, 'POST', '/api/moderation/hide', { uri: postB, hidden: true }, own)).status).toBe(403);
		expect((await api(ben, 'GET', `/api/groups/${inB}/moderation/queue`, undefined, { community: 'b' })).status).toBe(200);
	});

	test('signed out, a visitor gets nothing more than before', async () => {
		expect((await api(null, 'GET', `/api/groups/${inB}`, undefined, own)).status).toBe(403);
	});
});

// ----- Live -------------------------------------------------------------------------------------

describe('live, a stream on the own domain', () => {
	let cy: Person;
	let dee: Person;
	let inA: string;
	let inB: string;

	beforeAll(async () => {
		cy = await person('cy');
		dee = await person('dee');
		inA = await group(cy, 'a', 'live-a');
		inB = await group(dee, 'b', 'live-b');
		expect((await api(cy, 'POST', `/api/groups/${inB}/join`, {}, { community: 'b' })).status).toBe(200);
		expect((await api(cy, 'POST', '/api/community/added-groups', { groupDid: inB })).status).toBe(200);
	});

	test('lists the community’s own groups and posts, never added ones', async () => {
		await api(dee, 'POST', '/api/posts', { groupDid: inB, text: 'Elsewhere' }, { community: 'b' });
		await api(cy, 'POST', '/api/posts', { groupDid: inA, text: 'Here' });
		const here = client(cy, own);
		const groups = watch(here, 'my_groups', []);
		const feed = watch(here, 'home_posts', [20]);
		const memberships = watch(here, 'my_memberships', []);
		await groups.until((rows) => rows.map((g) => g.did).join() === inA, 'only A’s group');
		await feed.until((rows) => rows.length > 0 && rows.every((p) => p.groupDid === inA), 'only A’s posts');
		await memberships.until((rows) => rows.length > 0 && rows.every((m) => m.groupDid === inA), 'only A’s memberships');
		// The same person at the platform address sees the added group too.
		const there = watch(client(cy), 'my_groups', []);
		await there.until((rows) => rows.some((g) => g.did === inB), 'the added group at the platform address');
	});

	test('refuses an outside group’s views, and chats', async () => {
		const here = client(cy, own);
		await watch(here, 'group_posts', [inB, 20]).refused();
		await watch(here, 'group_by_did', [inB]).refused();
		await watch(here, 'my_chats', []).refused();
		await watch(here, 'my_chat_keys', []).refused();
		await watch(here, 'group_posts', [inA, 20]).until(() => true, 'A’s posts');
	});

	test('refuses chat calls, and marks read only the community’s notifications', async () => {
		const here = client(cy, own);
		await expect(here.call('create_chat', { chatId: 'g-1', kind: 'group', title: 'x', keys: [] })).rejects.toThrow();
		await expect(here.call('mark_chat_read', { chatId: 'g-1', seq: 1 })).rejects.toThrow();

		// One notification about each group: Dee joins both, and Cy is told of nothing here but A's.
		await wide`INSERT INTO social_notifications (recipient_did, kind, group_did, created_at)
			VALUES (${cy.did}, 'test', ${inA}, ${Date.now()}), (${cy.did}, 'test', ${inB}, ${Date.now()}), (${cy.did}, 'test', '', ${Date.now()})`;
		const notes = watch(here, 'my_notifications', [50]);
		const seen = await notes.until((rows) => rows.length > 0, 'notifications');
		expect(seen.every((n) => n.groupDid === inA)).toBe(true);
		const [{ max }] = await wide<{ max: string }[]>`SELECT max(id)::text AS max FROM social_notifications WHERE recipient_did = ${cy.did}`;
		await here.call('mark_notifications_read', { upToId: BigInt(max) });
		const unread = await wide<{ groupDid: string }[]>`SELECT group_did FROM social_notifications WHERE recipient_did = ${cy.did} AND read_at = 0 ORDER BY group_did`;
		expect(unread.map((r) => r.groupDid).sort()).toEqual(['', inB].sort());
	});
});
