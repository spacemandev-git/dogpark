/**
 * The app's side against a fake home: what it writes in the member's name, what comes back to the
 * browser, a session that ends, a home at a private address, and which group host a group of
 * another deployment is called at.
 */

import { describe, expect, test } from 'bun:test';
import { FEDERATION_NSID, NSID, SELF, serviceDidOf, tid } from '@dogpark/shared';
import { createApp } from '../../app.ts';
import { createHarness } from '../../testing/harness.ts';
import { GroupHost } from '../../atproto/live/host.ts';
import { createGroupHosts } from '../../atproto/live/group-hosts.ts';
import { vetUrl } from '../../embed/ssrf.ts';
import { ApiError } from '../../errors.ts';
import { localNetworkGuard } from '../local-network.ts';
import { createHomeClient } from './client.ts';
import { proxyRemote, type ProxyDeps } from './proxy.ts';
import { createFederationApp } from './routes.ts';
import { createHomeSessions } from './sessions.ts';
import { createMemoryFederationStore } from './store.ts';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const HOME = 'oniondao.dev';
const MEMBER = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const GROUP = 'did:plc:cccccccccccccccccccccccc';
const ELSEWHERE = 'did:plc:dddddddddddddddddddddddd';
const silent = { info() {}, warn() {}, error() {} };

type Handler = (path: string, init: RequestInit & { headers: Headers }) => Response | Promise<Response>;

/** A home that describes itself, gives sessions, and answers the rest with `handle`. */
function fakeHome(handle: Handler, options: { sessions?: string[] } = {}) {
  const tokens = options.sessions ?? [];
  let made = 0;
  const seen: { path: string; headers: Headers; body: string }[] = [];
  const fetch: typeof globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? init.body : '';
    seen.push({ path: url.pathname + url.search, headers, body });
    if (url.pathname === `/xrpc/${FEDERATION_NSID.describe}`) {
      return Response.json({ version: 1, service: serviceDidOf(HOME), name: 'Onion DAO', terms: null, community: null });
    }
    if (url.pathname === `/xrpc/${FEDERATION_NSID.createSession}`) {
      const token = tokens[made++] ?? `session-${made}`;
      return Response.json({ token, expiresAt: new Date(NOW + 15 * 60_000).toISOString(), did: MEMBER, handle: 'ana.test' });
    }
    return handle(url.pathname + url.search, { ...init, headers });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

function setup(home: ReturnType<typeof fakeHome>, deployments: Record<string, string> = { [GROUP]: serviceDidOf(HOME) }) {
  const written: unknown[] = [];
  const client = createHomeClient({ local: false, now: () => NOW, fetch: home.fetch });
  const store = createMemoryFederationStore();
  const gateway: ProxyDeps['gateway'] & { serviceAuth(): Promise<string> } = {
    serviceAuth: async () => 'vouched',
    deploymentOf: async (did) => deployments[did] ?? null,
    putRecord: async (input) => {
      written.push(input);
      return { uri: `at://${input.actor}/${input.collection}/${input.rkey}`, cid: 'bafy' };
    },
    deleteRecord: async (input) => void written.push(input),
    requestJoin: async (input) => (written.push(input), 'admitted'),
    cancelJoinRequest: async (input) => void written.push(input),
    leaveGroup: async (input) => void written.push(input),
    respondToInvite: async (input) => (written.push(input), 'admitted'),
    submitReport: async (input) => void written.push(input),
  };
  const sessions = createHomeSessions({
    client,
    gateway,
    profileOf: () => ({ displayName: 'Ana', avatarUrl: '' }),
    termsOf: (did, h) => store.termsOf(did, h),
    app: serviceDidOf('dogpark.space'),
    secrets: { sign: (purpose, payload) => `${purpose}-${payload}`.replace(/[^\w-]/g, '').padEnd(16, 'x') },
    now: () => NOW,
    log: silent,
  });
  const deps: ProxyDeps = { client, sessions, store, gateway, own: 'dogpark.space', log: silent, now: () => NOW, browsing: () => undefined };
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    proxyRemote(deps, {
      member: { did: MEMBER, sessionId: 'site-session' },
      request: new Request(`https://dogpark.space/remote/${HOME}${path}`, {
        method,
        // As the app's own pages ask: the member has added no group of this home here.
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    });
  return { call, written, store, sessions };
}

const wants = (id: string, input: Record<string, unknown>) => Response.json({ write: { id, method: 'putRecord', input } }, { status: 202 });
const post = (text: string, group = GROUP) => ({
  space: { authority: group, type: NSID.boardSpace, skey: SELF },
  collection: NSID.post,
  rkey: tid(NOW),
  record: { $type: NSID.post, text, createdAt: new Date(NOW).toISOString() },
});

describe('writes a home hands back', () => {
  test('are made as the member asked, and the home finishes the request', async () => {
    const home = fakeHome((path) =>
      path === '/federation/api/posts' ? wants('w1', post('hello')) : Response.json({ post: { uri: 'at://made' } }),
    );
    const { call, written } = setup(home);
    const res = await call('POST', '/api/posts', { groupDid: GROUP, text: 'hello' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ post: { uri: 'at://made' } });
    expect(written).toHaveLength(1);
    const completed = home.seen.find((s) => s.path === `/xrpc/${FEDERATION_NSID.completeWrite}`)!;
    expect(JSON.parse(completed.body)).toMatchObject({ id: 'w1', ok: true });
  });

  for (const [name, wanted, deployments] of [
    ['other words', post('something else'), undefined],
    ['another group', post('hello', ELSEWHERE), { [GROUP]: serviceDidOf(HOME), [ELSEWHERE]: serviceDidOf('evil.example') }],
    ['a group that does not live there', post('hello'), { [GROUP]: serviceDidOf('elsewhere.example') }],
  ] as const) {
    test(`are refused when the home asks for ${name}`, async () => {
      const home = fakeHome((path) => (path === '/federation/api/posts' ? wants('w1', wanted) : Response.json({ ok: true })));
      const { call, written } = setup(home, deployments);
      const err = await call('POST', '/api/posts', { groupDid: GROUP, text: 'hello' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).message).toContain(HOME);
      expect(written).toEqual([]);
    });
  }

  test('stop at three for one request', async () => {
    let n = 0;
    const home = fakeHome(() => wants(`w${++n}`, post('hello')));
    const { call, written } = setup(home);
    const err = await call('POST', '/api/posts', { groupDid: GROUP, text: 'hello' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(written).toHaveLength(3);
  });
});

describe('answers', () => {
  test('never carry a cookie, and a home’s svg or html is a download', async () => {
    const home = fakeHome((path) => {
      const type = path.includes('page') ? 'text/html' : path.includes('pic') ? 'image/svg+xml' : 'image/png';
      return new Response('<svg onload=alert(1)>', { headers: { 'content-type': type, 'set-cookie': 'a=b', 'x-other': '1' } });
    });
    const { call } = setup(home);
    for (const [id, inline] of [['pic', false], ['page', false], ['photo', true]] as const) {
      const res = await call('GET', `/media/${id}`);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('x-other')).toBeNull();
      expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
      expect(res.headers.get('content-disposition')).toBe(inline ? 'inline' : 'attachment');
      expect(res.headers.get('content-type')).toBe(inline ? 'image/png' : 'application/octet-stream');
      await res.body?.cancel();
    }
    // A JSON route that answers HTML is not passed on.
    expect(await call('GET', '/api/groups/page').catch((e: unknown) => e)).toBeInstanceOf(ApiError);
    // Nor are routes outside the list, nor cookies on the way there.
    expect(await call('GET', '/api/admin').catch((e: unknown) => (e as ApiError).code)).toBe('NotFound');
    await call('GET', '/media/photo', undefined, { cookie: 'session=1', 'x-forwarded-for': '1.2.3.4' }).then((r) => r.body?.cancel());
    expect(home.seen.at(-1)!.headers.get('cookie')).toBeNull();
    expect(home.seen.at(-1)!.headers.get('x-forwarded-for')).toBeNull();
  });

  test('a home the member has no group of is told nothing on a link from elsewhere or a navigation', async () => {
    const home = fakeHome(() => new Response('GIF89a', { headers: { 'content-type': 'image/gif' } }));
    const { call, store } = setup(home);
    for (const headers of [
      { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-site': '', 'sec-fetch-mode': '' },
    ]) {
      expect(await call('GET', '/media/holiday', undefined, headers).catch((e: unknown) => (e as ApiError).code)).toBe('Forbidden');
    }
    expect(home.seen).toEqual([]);
    // The app's own page showing the picture does reach it.
    expect((await call('GET', '/media/holiday', undefined, { 'sec-fetch-mode': 'no-cors' })).status).toBe(200);
    // And once they added one of its groups, the home is theirs to open as they like.
    await store.putGroup({ memberDid: MEMBER, scope: '', home: HOME, groupDid: GROUP, handle: 'g', name: 'g', avatar: '', communityHost: null, communityName: null, addedAt: NOW });
    expect((await call('GET', '/media/holiday', undefined, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).status).toBe(200);
  });

  test('a live stream is opened by GET only', async () => {
    const home = fakeHome(() => new Response('', { headers: { 'content-type': 'text/event-stream' } }));
    const { call } = setup(home);
    expect(await call('HEAD', '/api/realtime/stream').catch((e: unknown) => (e as ApiError).code)).toBe('InvalidRequest');
    expect(home.seen).toEqual([]);
  });

  test('a home cannot say the member’s sign-in here needs consent or is unsupported', async () => {
    for (const error of ['SocialUnsupported', 'SocialConsentNeeded']) {
      const { call } = setup(fakeHome(() => Response.json({ error, message: 'Sign in again.' }, { status: 403 })));
      const err = (await call('GET', `/api/groups/${GROUP}`).catch((e: unknown) => e)) as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err.code).toBe('UpstreamFailure');
    }
  });

  test('a session the home ended is made again, once', async () => {
    const home = fakeHome(
      (_path, init) => (init.headers.get('authorization') === 'Bearer first' ? Response.json({ error: 'AuthRequired' }, { status: 401 }) : Response.json({ group: {} })),
      { sessions: ['first', 'second'] },
    );
    const { call } = setup(home);
    const res = await call('GET', `/api/groups/${GROUP}`);
    expect(res.status).toBe(200);
    expect(home.seen.filter((s) => s.path === `/xrpc/${FEDERATION_NSID.createSession}`)).toHaveLength(2);
  });
});

describe('a home that says it is another deployment', () => {
  for (const [name, other] of [
    ['another deployment', 'victim.example'],
    ['this app itself', 'dogpark.space'],
  ] as const) {
    test(`gets no token for ${name}, even after it was honest`, async () => {
      let flipped = false;
      const auds: string[] = [];
      const fetch = (async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.pathname === `/xrpc/${FEDERATION_NSID.describe}`) {
          // The other deployment answers for itself, as an honest one would.
          const service = url.host === HOME && !flipped ? serviceDidOf(HOME) : serviceDidOf(other);
          return Response.json({ version: 1, service, name: 'x', terms: null, community: null });
        }
        if (url.pathname === `/xrpc/${FEDERATION_NSID.createSession}`) {
          return Response.json({ token: 't', expiresAt: new Date(now + 15 * 60_000).toISOString(), did: MEMBER, handle: 'ana.test' });
        }
        return Response.json({ group: {} });
      }) as typeof globalThis.fetch;
      let now = NOW;
      const client = createHomeClient({ local: false, now: () => now, fetch });
      const sessions = createHomeSessions({
        client,
        gateway: { serviceAuth: async ({ aud }) => (auds.push(aud), 'vouched') },
        profileOf: () => ({ displayName: 'Ana', avatarUrl: '' }),
        termsOf: async () => null,
        app: serviceDidOf('dogpark.space'),
        secrets: { sign: (purpose, payload) => `${purpose}-${payload}`.replace(/[^\w-]/g, '').padEnd(16, 'x') },
        now: () => now,
        log: silent,
      });
      const member = { did: MEMBER, sessionId: 's' };
      await sessions.token(member, HOME);
      flipped = true;
      now += 20 * 60_000;
      expect(await sessions.token(member, HOME).catch((e: unknown) => (e as ApiError).code)).toBe('UpstreamFailure');
      expect(auds).toEqual([serviceDidOf(HOME)]);
    });
  }

  test('our own host is never a home', async () => {
    const auds: string[] = [];
    const sessions = createHomeSessions({
      client: createHomeClient({ local: false, now: () => NOW, fetch: fakeHome(() => Response.json({})).fetch }),
      gateway: { serviceAuth: async ({ aud }) => (auds.push(aud), 'vouched') },
      profileOf: () => ({ displayName: 'Ana', avatarUrl: '' }),
      termsOf: async () => null,
      app: serviceDidOf(HOME),
      secrets: { sign: (purpose, payload) => `${purpose}-${payload}`.replace(/[^\w-]/g, '').padEnd(16, 'x') },
      now: () => NOW,
      log: silent,
    });
    expect(await sessions.token({ did: MEMBER, sessionId: 's' }, HOME).catch((e: unknown) => (e as ApiError).code)).toBe('UpstreamFailure');
    expect(auds).toEqual([]);
  });
});

describe('where calls go', () => {
  test('a home at a private address is refused before anything is sent', async () => {
    const client = createHomeClient({ local: false, now: () => NOW, guard: { resolve: async () => ['10.0.0.7'] } });
    const err = await client.describe('evil.example').catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('UpstreamFailure');
  });

  test('development names reach this machine outside production only', async () => {
    const url = new URL('https://app.onion.internal:2453/xrpc/x');
    expect(await vetUrl(url, localNetworkGuard(true))).toBe('127.0.0.1');
    await expect(vetUrl(url, localNetworkGuard(false))).rejects.toThrow();
    await expect(vetUrl(new URL('http://localhost:2610/'), localNetworkGuard(false))).rejects.toThrow();
  });

  test('a group of another deployment is called at the host its DID document names', async () => {
    const own = new GroupHost('https://groups.dogpark.space', 'did:web:groups.dogpark.space', () => NOW);
    let resolved = 0;
    const hosts = createGroupHosts({
      own,
      isOwn: (did) => did === GROUP,
      resolveDid: async () => {
        resolved++;
        return { service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://groups.oniondao.dev' }] };
      },
      fetch: (async () => Response.json({ value: { $type: NSID.groupHome, service: serviceDidOf(HOME) } })) as unknown as typeof fetch,
      now: () => NOW,
    });
    expect(await hosts.hostOf(GROUP)).toBe(own);
    expect(resolved).toBe(0);
    const theirs = await hosts.hostOf(ELSEWHERE);
    expect(theirs.did).toBe('did:web:groups.oniondao.dev');
    expect(await hosts.deploymentOf(ELSEWHERE)).toBe(serviceDidOf(HOME));
    expect(resolved).toBe(1);
  });
});

describe('a group a home describes', () => {
  test('keeps its handle only when the handle resolves to it', async () => {
    const h = await createHarness();
    const owner = await h.user('owner');
    const ours = await h.group(owner);
    const oursHandle = h.index.getGroup(ours)!.handle;
    // The home names its group after ours.
    const home = fakeHome((path) => {
      const asked = new URL(path, 'https://x').searchParams.get('group');
      return Response.json({ group: { did: asked === 'honest' ? ours : GROUP, handle: oursHandle, name: 'x', visibility: 'public', joinPolicy: 'open' } });
    });
    const fed = createFederationApp(h.deps, { store: createMemoryFederationStore(), fetch: home.fetch });
    const app = createApp(h.deps, { parts: [(auth) => fed.routes(auth)] }).app;
    const lookup = async (handle: string) => {
      const res = await app.request(`/api/federation/lookup?q=${encodeURIComponent(`https://${HOME}/g/${handle}`)}`, {}, h.env(owner));
      return ((await res.json()) as { groups: { did: string; handle: string }[] }).groups[0]!;
    };
    expect(await lookup('stolen')).toMatchObject({ did: GROUP, handle: GROUP });
    // A handle that is the group's own stays.
    expect(await lookup('honest')).toMatchObject({ did: ours, handle: oursHandle });
  });
});
