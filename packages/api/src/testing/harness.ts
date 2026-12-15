/**
 * A whole API in process for route tests: the memory gateway, the in-memory index, a fake media
 * service and a clock the test moves. Requests go through `app.request`, so no port is bound.
 *
 * Signing in is the site's, so a test person is an identity the harness hands the app with each
 * request, as the webapp does (`app.fetch(request, { identity })`). `user()` gives each person a
 * `token` that stands for their site session; a request made with it carries their identity.
 *
 * The same tests also run on the webapp's Postgres index: a `bun test --preload` file there puts a
 * `HarnessIndexFactory` under `HARNESS_INDEX_FACTORY` on `globalThis`, and every harness built
 * without an `index` of its own then asks it for one. (A global, because this package never imports
 * from the webapp, and the preload must reach the copy of this module the tests load.)
 */

import { BUILTIN_ROLES, normalizeHandle, type LatLng } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/index';
import type { Hono } from 'hono';
import { createApp } from '../app.ts';
import { createMemoryGateway, type MemoryGateway } from '../atproto/memory/index.ts';
import { loadConfig, type Config } from '../config.ts';
import type { AppEnv, Deps, RequestCommunity, RequestIdentity } from '../context.ts';
import { createFakeCommunities, type FakeCommunities } from './fake-communities.ts';
import { backgroundSettled } from '../domain/background.ts';
import { createLogger, createMemoryLogger } from '../logger.ts';
import type { MapTileOptions } from '../map/tiles.ts';
import { createSecrets } from '../secrets.ts';
import { createFakeMedia, type FakeMedia } from './fake-media.ts';
import { createMemoryIndex, type MemoryIndex } from './memory-index.ts';

export const TEST_ORIGIN = 'http://localhost:8787';
/** The community every request is for unless it names another. It has no home group, so anyone may start groups in it. */
export const TEST_COMMUNITY = 'test';

export interface TestUser {
  did: string;
  handle: string;
  /** Stands for the person's site session: a request made with it carries their identity. */
  token: string;
}

export interface RequestOptions {
  body?: unknown;
  token?: string;
  /** Who the site says is asking, in place of `token`'s identity (null: a signed-out visitor). */
  identity?: RequestIdentity | null;
  /** The community whose app the request came to, by ID; null for the platform's site. `TEST_COMMUNITY` by default. */
  community?: string | null;
  query?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface TestResponse<T = any> {
  status: number;
  // `any` keeps assertions in tests short; the API contract types the real clients.
  body: T;
  headers: Headers;
}

export interface Harness {
  config: Config;
  index: MemoryIndex;
  gateway: MemoryGateway;
  media: FakeMedia;
  communities: FakeCommunities;
  deps: Deps;
  app: Hono<AppEnv>;
  clock: { now: number };
  /**
   * DIDs the site keeps out of people search (members whose profile is private, or banned). The
   * site lists none of them either.
   */
  hiddenFromSearch: Set<string>;
  /**
   * DIDs the site does not list publicly though search may find them (an organiser, say). Every
   * other member not in `hiddenFromSearch` is listed (`PeopleDirectory.listed`).
   */
  unlisted: Set<string>;
  request<T = any>(method: string, path: string, options?: RequestOptions): Promise<TestResponse<T>>;
  /** The identity a request with `user`'s token carries, with another `access` if given. */
  identity(user: TestUser, access?: RequestIdentity['access']): RequestIdentity;
  /** The bindings for `app.request` / `app.fetch` as `user` (or a visitor). */
  env(user?: TestUser | null, community?: string | null): AppEnv['Bindings'];
  /** The binding for a request to a community's app. */
  communityOf(id: string | null): RequestCommunity | null;
  /**
   * Adds a community. With `owner`, it gets a home group they run (open unless `joinPolicy` says
   * otherwise), made in its own app as the site would make it.
   */
  community(id: string, options?: { owner?: TestUser; name?: string; joinPolicy?: 'open' | 'approval' | 'invite' }): Promise<{ id: string; homeGroupDid: string | null }>;
  /**
   * A member the site has signed in, with their user row as the site writes it (`displayName` is
   * `name`), and, unless `onboard` is false, onboarding finished (sharing `location` if given).
   */
  user(name: string, options?: { onboard?: boolean; location?: LatLng }): Promise<TestUser>;
  /** Creates a group as `owner`, in `community` (`TEST_COMMUNITY` by default), and answers its DID. */
  group(owner: TestUser, options?: Partial<{ name: string; address: string; visibility: 'public' | 'private'; joinPolicy: 'open' | 'approval' | 'invite'; listed: boolean; description: string; community: string }>): Promise<string>;
  /** Adds `user` to an open group, or through an invite from `admin` otherwise. */
  join(user: TestUser, groupDid: string, admin?: TestUser): Promise<void>;
}

/** Makes the index for a harness, in place of the in-memory one. `now` is the harness's clock. */
export type HarnessIndexFactory = (options: { now: () => number }) => Promise<MemoryIndex>;

/** Where a preload puts its `HarnessIndexFactory`. */
export const HARNESS_INDEX_FACTORY = Symbol.for('dogpark.social.harnessIndexFactory');

let addressCounter = 0;

export async function createHarness(options: { index?: ServiceIndex; env?: Record<string, string>; mapTiles?: MapTileOptions } = {}): Promise<Harness> {
  const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1', PUBLIC_URL: TEST_ORIGIN, CORS_ORIGINS: 'http://localhost:5173', ...options.env });
  const clock = { now: Date.UTC(2026, 5, 1, 12) };
  const now = () => clock.now;
  const factory = (globalThis as Record<symbol, unknown>)[HARNESS_INDEX_FACTORY] as HarnessIndexFactory | undefined;
  const index = (options.index ?? (factory ? await factory({ now }) : createMemoryIndex({ now }))) as MemoryIndex;
  const secrets = createSecrets(config.appSecret, now);
  const log = process.env.TEST_LOG ? createLogger() : createMemoryLogger();
  const gateway = createMemoryGateway({ config, index, secrets, log, now });
  const media = createFakeMedia(index, config.publicUrl);
  const hiddenFromSearch = new Set<string>();
  const unlisted = new Set<string>();
  const directory = {
    findable: (did: string) => !hiddenFromSearch.has(did),
    listed: (did: string) => !hiddenFromSearch.has(did) && !unlisted.has(did),
  };
  // Usage counted from the index, as the real directory counts it: members of the home group
  // leaving out the bot, groups beside it, and the bytes of every upload to its groups.
  const communities = createFakeCommunities({
    usage: (_id, home, groups) => ({
      members: home ? index.listMembers(home).filter((m) => !m.roles.includes(BUILTIN_ROLES.app)).length : 0,
      groups: groups.filter((g) => g !== home).length,
      storageBytes: groups.reduce((n, g) => n + index.listMediaIn('group', g).reduce((m, row) => m + row.size, 0), 0),
    }),
  });
  communities.add({ id: TEST_COMMUNITY, name: 'Test Park', origin: TEST_ORIGIN });
  const deps: Deps = { config, index, gateway, secrets, media, log, directory, communities, limits: communities.limits, now };
  // The tile provider is never called for real: a test that wants tiles passes its own fetch.
  const mapTiles: MapTileOptions = options.mapTiles ?? { fetch: () => Promise.reject(new Error('no network in tests')) };
  const { app } = createApp(deps, {
    mapTiles,
    rateLimits: { writes: { limit: 10_000, windowMs: 60_000 }, location: { limit: 10_000, windowMs: 60_000 } },
  });

  const sessions = new Map<string, RequestIdentity>();
  const identity = (user: TestUser, access: RequestIdentity['access'] = 'granted'): RequestIdentity => {
    const known = sessions.get(user.token);
    if (!known) throw new Error(`${user.handle} has no session in this harness`);
    return { ...known, access };
  };
  const communityOf = (id: string | null): RequestCommunity | null => (id ? { id, origin: communities.originOf(id) } : null);
  const env = (user?: TestUser | null, community: string | null = TEST_COMMUNITY): AppEnv['Bindings'] => ({
    identity: user ? identity(user) : null,
    community: communityOf(community),
  });

  const request = async (method: string, path: string, opts: RequestOptions = {}) => {
    await index.seeded?.();
    const url = new URL(path, TEST_ORIGIN);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    // As a browser marks a fetch from the site's own pages; a test of a request from elsewhere overrides it.
    const headers: Record<string, string> = { 'sec-fetch-site': 'same-origin', ...opts.headers };
    const who = opts.identity !== undefined ? opts.identity : opts.token ? (sessions.get(opts.token) ?? null) : null;
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['content-type'] = 'application/json';
    }
    const res = await app.request(url.toString(), { method, headers, ...(body !== undefined ? { body } : {}) }, {
      identity: who,
      community: communityOf(opts.community === undefined ? TEST_COMMUNITY : opts.community),
    });
    const text = await res.text();
    // What a request sent on its way (notifying a large group) has landed before a test looks.
    await backgroundSettled();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: keep the text.
    }
    return { status: res.status, body: parsed as any, headers: res.headers };
  };

  const harness: Harness = {
    config,
    index,
    gateway,
    media,
    communities,
    deps,
    app,
    clock,
    hiddenFromSearch,
    unlisted,
    request,
    identity,
    env,
    communityOf,
    async community(id, opts = {}) {
      communities.add({ id, name: opts.name ?? id });
      if (!opts.owner) return { id, homeGroupDid: null };
      const homeGroupDid = await harness.group(opts.owner, { community: id, name: opts.name ?? id, joinPolicy: opts.joinPolicy ?? 'open', address: `home-${id}` });
      communities.setHome(id, homeGroupDid);
      return { id, homeGroupDid };
    },
    async user(name, opts = {}) {
      const handle = normalizeHandle(name.includes('.') ? name : `${name}.test`);
      const { did } = gateway.account(handle);
      // The copy of the member's profile the site keeps in the index.
      if (!index.getUser(did)) {
        await index.putUser({ did, handle, displayName: name, avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: clock.now, updatedAt: clock.now });
      }
      const token = secrets.randomToken(16);
      sessions.set(token, { did, handle, sessionId: token, access: 'granted' });
      const me = await request('GET', '/api/me', { token });
      if (me.status !== 200) throw new Error(`signing in failed: ${JSON.stringify(me.body)}`);
      if (opts.onboard !== false) {
        const done = await request('POST', '/api/me/onboarding', { token, body: opts.location ? { location: opts.location } : {} });
        if (done.status !== 200) throw new Error(`onboarding failed: ${JSON.stringify(done.body)}`);
      }
      return { did, handle, token };
    },
    async group(owner, opts = {}) {
      const res = await request('POST', '/api/groups', {
        token: owner.token,
        community: opts.community ?? TEST_COMMUNITY,
        body: {
          name: opts.name ?? 'Bernal Dog Owners',
          address: opts.address ?? `group-${++addressCounter}-${Math.random().toString(36).slice(2, 8)}`,
          description: opts.description ?? 'Dogs of Bernal Heights',
          visibility: opts.visibility ?? 'public',
          joinPolicy: opts.joinPolicy ?? 'open',
          listed: opts.listed ?? true,
        },
      });
      if (res.status !== 200) throw new Error(`group create failed: ${JSON.stringify(res.body)}`);
      return res.body.group.did as string;
    },
    async join(user, groupDid, admin) {
      const group = index.getGroup(groupDid)!;
      if (group.joinPolicy !== 'open') {
        if (!admin) throw new Error('joining a closed group needs an admin');
        const invite = await request('POST', `/api/groups/${groupDid}/invites`, { token: admin.token, body: { did: user.did } });
        if (invite.status !== 200) throw new Error(`invite failed: ${JSON.stringify(invite.body)}`);
        const res = await request('POST', '/api/invites/respond', { token: user.token, body: { groupDid, accept: true } });
        if (res.status !== 200) throw new Error(`invite accept failed: ${JSON.stringify(res.body)}`);
        return;
      }
      const res = await request('POST', `/api/groups/${groupDid}/join`, { token: user.token, body: {} });
      if (res.status !== 200 || res.body.status !== 'admitted') throw new Error(`join failed: ${JSON.stringify(res.body)}`);
    },
  };
  return harness;
}
