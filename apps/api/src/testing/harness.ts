/**
 * A whole API in process for route tests: the memory gateway, the in-memory index, a fake media
 * service and a clock the test moves. Requests go through `app.request`, so no port is bound.
 */

import { generateKeyPair, exportJWK } from 'jose';
import type { LatLng } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/stdb';
import { createApp } from '../app.ts';
import { createMemoryGateway, type MemoryGateway } from '../atproto/memory/index.ts';
import { createMemoryPdsAdmin, type MemoryPdsAdmin } from '../atproto/memory/pds-admin.ts';
import { loadConfig, type Config } from '../config.ts';
import type { Deps } from '../context.ts';
import { createLogger, createMemoryLogger } from '../logger.ts';
import type { MapTileOptions } from '../map/tiles.ts';
import { createOidcIssuer, type OidcIssuer } from '../oidc.ts';
import { createSecrets } from '../secrets.ts';
import { createFakeMedia, type FakeMedia } from './fake-media.ts';
import { createMemoryIndex, type MemoryIndex } from './memory-index.ts';

export const TEST_ORIGIN = 'http://localhost:8787';

export interface TestUser {
  did: string;
  handle: string;
  token: string;
}

export interface RequestOptions {
  body?: unknown;
  token?: string;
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
  /** Invite codes on the stand-in PDS; null when the test asked for none (`pdsAdmin: null`). */
  pdsAdmin: MemoryPdsAdmin | null;
  oidc: OidcIssuer;
  deps: Deps;
  clock: { now: number };
  request<T = any>(method: string, path: string, options?: RequestOptions): Promise<TestResponse<T>>;
  /** Signs in through dev-login and, unless `onboard` is false, finishes onboarding (sharing `location` if given). */
  user(name: string, options?: { onboard?: boolean; location?: LatLng }): Promise<TestUser>;
  /** Creates a group as `owner` and answers its DID. */
  group(owner: TestUser, options?: Partial<{ name: string; address: string; visibility: 'public' | 'private'; joinPolicy: 'open' | 'approval' | 'invite'; listed: boolean; description: string }>): Promise<string>;
  /** Adds `user` to an open group, or through an invite from `admin` otherwise. */
  join(user: TestUser, groupDid: string, admin?: TestUser): Promise<void>;
}

let addressCounter = 0;

export async function createHarness(
  options: { index?: ServiceIndex; env?: Record<string, string>; mapTiles?: MapTileOptions; pdsAdmin?: null } = {},
): Promise<Harness> {
  const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1', PUBLIC_URL: TEST_ORIGIN, CORS_ORIGINS: 'http://localhost:5173', ...options.env });
  const clock = { now: Date.UTC(2026, 5, 1, 12) };
  const now = () => clock.now;
  const index = (options.index ?? createMemoryIndex()) as MemoryIndex;
  const secrets = createSecrets(config.appSecret, now);
  const log = process.env.TEST_LOG ? createLogger() : createMemoryLogger();
  const gateway = createMemoryGateway({ config, index, secrets, log, now });
  const media = createFakeMedia(index, config.publicUrl);
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const oidc = await createOidcIssuer(config, { log }, await exportJWK(privateKey));
  const deps: Deps = { config, index, gateway, secrets, media, log, now };
  // The tile provider is never called for real: a test that wants tiles passes its own fetch.
  const mapTiles: MapTileOptions = options.mapTiles ?? { fetch: () => Promise.reject(new Error('no network in tests')) };
  const pdsAdmin = options.pdsAdmin === null ? null : createMemoryPdsAdmin(now);
  const { app } = createApp(deps, {
    oidc,
    mapTiles,
    pdsAdmin,
    rateLimits: { writes: { limit: 10_000, windowMs: 60_000 }, signIn: { limit: 10_000, windowMs: 60_000 }, location: { limit: 10_000, windowMs: 60_000 } },
  });

  const request = async (method: string, path: string, opts: RequestOptions = {}) => {
    const url = new URL(path, TEST_ORIGIN);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['content-type'] = 'application/json';
    }
    const res = await app.request(url.toString(), { method, headers, ...(body !== undefined ? { body } : {}) });
    const text = await res.text();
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
    pdsAdmin,
    oidc,
    deps,
    clock,
    request,
    async user(name, opts = {}) {
      const res = await request('POST', '/api/auth/dev-login', { body: { handle: name } });
      if (res.status !== 200) throw new Error(`dev-login failed: ${JSON.stringify(res.body)}`);
      const token = res.body.sessionToken as string;
      const me = await request('GET', '/api/me', { token });
      if (opts.onboard !== false) {
        const done = await request('POST', '/api/me/onboarding', { token, body: { displayName: name, ...(opts.location ? { location: opts.location } : {}) } });
        if (done.status !== 200) throw new Error(`onboarding failed: ${JSON.stringify(done.body)}`);
      }
      return { did: me.body.did, handle: me.body.handle, token };
    },
    async group(owner, opts = {}) {
      const res = await request('POST', '/api/groups', {
        token: owner.token,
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
