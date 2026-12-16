/**
 * The home's side of groups across deployments, through the route harness: who gets a session,
 * what a session may ask, and that a write handed back to the member's app ends where the request
 * said and only once, whatever the app answers.
 */

import { beforeEach, describe, expect, jest, test } from 'bun:test';
import { FEDERATION_NSID, recordUri, NSID, SELF } from '@dogpark/shared';
import { Hono } from 'hono';
import { createApp } from '../../app.ts';
import { siteDidFor } from '../../atproto/admission.ts';
import { createHarness, TEST_ORIGIN, type Harness, type TestUser } from '../../testing/harness.ts';
import type { AppEnv } from '../../context.ts';
import { createFederationHome, createMemoryHomeStore, type FederationHome } from './index.ts';
import { SESSION_TTL_MS } from './sessions.ts';

const AUD = siteDidFor(TEST_ORIGIN);
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes: Uint8Array): string {
  let value = BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`);
  let out = '';
  while (value > 0n) {
    out = BASE58[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** A member of another deployment: a P-256 key in their DID document, and their account server. */
async function visitor(h: Harness, handle: string) {
  const { did } = h.gateway.account(handle);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const document = {
    id: did,
    verificationMethod: [{ id: `${did}#atproto`, type: 'Multikey', controller: did, publicKeyMultibase: `z${base58(Uint8Array.from([0x80, 0x24, ...raw]))}` }],
    service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.elsewhere.example' }],
  };
  /** A service-auth token as their account server signs it, low-S. */
  const token = async (claims: Record<string, unknown> = {}) => {
    const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${b64({ alg: 'ES256', typ: 'JWT' })}.${b64({ iss: did, aud: AUD, lxm: FEDERATION_NSID.createSession, exp: Math.floor(h.clock.now / 1000) + 60, jti: crypto.randomUUID(), ...claims })}`;
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(input)));
    let s = BigInt(`0x${Buffer.from(sig.slice(32)).toString('hex')}`);
    if (s > N / 2n) s = N - s;
    sig.set(Buffer.from(s.toString(16).padStart(64, '0'), 'hex'), 32);
    return `${input}.${Buffer.from(sig).toString('base64url')}`;
  };
  return { did, handle, document, token };
}

type Visitor = Awaited<ReturnType<typeof visitor>>;

let h: Harness;
let home: FederationHome;
let xrpc: ReturnType<typeof createApp>['app'];
let owner: TestUser;
const documents = new Map<string, object>();

let blocksChanged = 0;

beforeEach(async () => {
  h = await createHarness();
  documents.clear();
  blocksChanged = 0;
  home = createFederationHome(h.deps, {
    store: createMemoryHomeStore(),
    resolveDid: async (did) => documents.get(did) ?? null,
    name: 'Test Park',
    terms: null,
    communities: { all: () => [], iconUrl: () => '' },
    buildApp: (gateway) => createApp({ ...h.deps, gateway }).app,
    closeStreams: () => undefined,
    blocksChanged: () => void blocksChanged++,
  });
  xrpc = createApp(h.deps, { parts: [() => home.routes()] }).app;
  owner = await h.user('owner');
});

async function signIn(v: Visitor, token?: string, client = 'client-0123456789ab', options: { address?: string; avatarUrl?: string } = {}) {
  documents.set(v.did, v.document);
  const res = await xrpc.request(
    `/xrpc/${FEDERATION_NSID.createSession}`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token ?? (await v.token())}`, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, app: 'did:web:app.test', client, displayName: 'Ana\u0007 from afar', avatarUrl: options.avatarUrl ?? 'https://cdn.example/a.png', terms: null }),
    },
    { identity: null, community: null, address: options.address ?? '203.0.113.9' },
  );
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

async function ask(session: string, method: string, path: string, body?: unknown) {
  const res = await home.serve(
    new Request(`${TEST_ORIGIN}/federation${path}`, {
      method,
      headers: { authorization: `Bearer ${session}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
}

async function complete(session: string, answer: Record<string, unknown>) {
  const res = await xrpc.request(
    `/xrpc/${FEDERATION_NSID.completeWrite}`,
    { method: 'POST', headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' }, body: JSON.stringify(answer) },
    { identity: null, community: null, address: '203.0.113.9' },
  );
  return { status: res.status, body: (await res.json()) as any };
}

describe('a session', () => {
  test('is made for the member who signed, with plain rows of their own once they join or write', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const { status, body } = await signIn(ana);
    expect(status).toBe(200);
    expect(body).toMatchObject({ did: ana.did, handle: 'ana.elsewhere.test' });
    const picture = `/api/embed/image?url=${encodeURIComponent('https://cdn.example/a.png')}`;
    // Looking makes no rows: the index holds every one in memory.
    const group = await h.group(owner, { joinPolicy: 'open' });
    expect((await ask(body.token!, 'GET', `/api/groups/${group}`)).status).toBe(200);
    expect(await ask(body.token!, 'GET', '/api/me')).toMatchObject({ status: 200, body: { did: ana.did, displayName: 'Ana from afar', avatarUrl: picture, onboarded: true } });
    expect(h.index.getUser(ana.did)).toBeUndefined();
    expect(h.index.getUserPrivate(ana.did)).toBeUndefined();
    // Asking to join does.
    expect((await ask(body.token!, 'POST', `/api/groups/${group}/join`, {})).status).toBe(202);
    expect(h.index.getUser(ana.did)).toMatchObject({ displayName: 'Ana from afar', avatarUrl: picture });
    expect(h.index.getUserPrivate(ana.did)?.onboarded).toBe(true);
  });

  test('is refused for another server, another call, another signer, an old token or one used before', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const bea = await visitor(h, 'bea.elsewhere.test');
    expect((await signIn(ana, await ana.token({ aud: 'did:web:elsewhere.example' }))).status).toBe(401);
    expect((await signIn(ana, await ana.token({ lxm: FEDERATION_NSID.completeWrite }))).status).toBe(401);
    // Bea signs a token naming Ana.
    expect((await signIn(ana, await bea.token({ iss: ana.did }))).status).toBe(401);
    expect((await signIn(ana, await ana.token({ exp: Math.floor(h.clock.now / 1000) - 120 }))).status).toBe(401);
    expect((await signIn(ana, await ana.token({ exp: Math.floor(h.clock.now / 1000) + 3600 }))).status).toBe(401);
    const once = await ana.token();
    expect((await signIn(ana, once)).status).toBe(200);
    expect((await signIn(ana, once)).status).toBe(401);
  });

  test('without a jti is good once, however its signature is spelled', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const token = await ana.token({ jti: undefined });
    // The same 64 bytes of signature: the last character's two spare bits changed.
    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = B64.indexOf(token.at(-1)!);
    const respelled = token.slice(0, -1) + B64[(last & ~3) | ((last + 1) & 3)];
    expect(respelled).not.toBe(token);
    expect((await signIn(ana, token)).status).toBe(200);
    expect((await signIn(ana, respelled)).status).toBe(401);
  });
});

describe('strangers', () => {
  const describeFrom = async (address: string) => (await xrpc.request(`/xrpc/${FEDERATION_NSID.describe}`, {}, { identity: null, community: null, address })).status;

  test('are limited per IPv6 /64, not per address in it', async () => {
    for (let i = 1; i <= 120; i++) expect(await describeFrom(`2001:db8:1:2::${i.toString(16)}`)).toBe(200);
    expect(await describeFrom('2001:db8:1:2::ffff')).toBe(429);
    expect(await describeFrom('2001:db8:1:3::1')).toBe(200);
  });

  test('arriving for the first time are limited in all, and people seen before are not', async () => {
    const known = await visitor(h, 'known.elsewhere.test');
    expect((await signIn(known)).status).toBe(200);
    // Thirty in a minute, `known` among them.
    for (let i = 0; i < 29; i++) {
      const v = await visitor(h, `new${i}.elsewhere.test`);
      expect((await signIn(v, undefined, undefined, { address: `198.51.100.${i}` })).status).toBe(200);
    }
    const late = await visitor(h, 'late.elsewhere.test');
    expect((await signIn(late, undefined, undefined, { address: '192.0.2.200' })).status).toBe(429);
    expect((await signIn(known)).status).toBe(200);
    h.clock.now += 61_000;
    expect((await signIn(late, undefined, undefined, { address: '192.0.2.200' })).status).toBe(200);
  });

  test('keep a picture only if its path here is at most 1 KB', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const huge = (await signIn(ana, undefined, undefined, { avatarUrl: `https://cdn.example/${'中'.repeat(2000)}` })).body.token!;
    expect((await ask(huge, 'GET', '/api/me')).body.avatarUrl).toBe('');
    const fine = (await signIn(ana)).body.token!;
    expect((await ask(fine, 'GET', '/api/me')).body.avatarUrl).toBe(`/api/embed/image?url=${encodeURIComponent('https://cdn.example/a.png')}`);
  });

  test('who have nothing here lose their user rows after a week; members keep theirs', async () => {
    const asked = await visitor(h, 'asked.elsewhere.test');
    const joined = await visitor(h, 'joined.elsewhere.test');
    const closed = await h.group(owner, { joinPolicy: 'approval' });
    const open = await h.group(owner, { joinPolicy: 'open' });
    const a = (await signIn(asked)).body.token!;
    await ask(a, 'POST', `/api/groups/${closed}/join`, {});
    const j = (await signIn(joined)).body.token!;
    const join = await ask(j, 'POST', `/api/groups/${open}/join`, {});
    await h.gateway.requestJoin({ actor: joined.did, groupDid: open });
    await complete(j, { id: join.body.write.id, ok: true, result: 'admitted' });
    expect(h.index.getUser(asked.did)).toBeDefined();
    expect(await home.pruneVisitors()).toBe(0);
    h.clock.now += 8 * 86_400_000;
    expect(await home.pruneVisitors()).toBe(1);
    expect(h.index.getUser(asked.did)).toBeUndefined();
    expect(h.index.getUser(joined.did)).toBeDefined();
  });
});

test('a route outside the list is not there, and a request without a session is told so', async () => {
  const ana = await visitor(h, 'ana.elsewhere.test');
  const { token } = (await signIn(ana)).body as { token: string };
  const group = await h.group(owner);
  expect((await ask(token, 'GET', '/api/groups/search')).status).toBe(404);
  // The router decodes a path before it picks a route, so this names the search too.
  expect((await ask(token, 'GET', '/api/groups/%73earch')).status).toBe(404);
  expect((await ask(token, 'PATCH', `/api/groups/${group}`, { name: 'Mine now' })).status).toBe(404);
  expect((await ask(token, 'GET', '/api/chats')).status).toBe(404);
  expect((await ask('not-a-session', 'GET', `/api/groups/${group}`)).status).toBe(401);
  expect((await ask(token, 'GET', `/api/groups/${group}`)).status).toBe(200);
});

describe('a write handed back', () => {
  test('joins and posts with our own record URI, whatever the app says', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const { token } = (await signIn(ana)).body as { token: string };
    const group = await h.group(owner, { joinPolicy: 'open' });

    const join = await ask(token, 'POST', `/api/groups/${group}/join`, {});
    expect(join.status).toBe(202);
    expect(join.body.write).toMatchObject({ method: 'requestJoin', input: { groupDid: group } });
    // The member's app does it at the group host, as them.
    await h.gateway.requestJoin({ actor: ana.did, groupDid: group });
    expect(await complete(token, { id: join.body.write.id, ok: true, result: 'admitted' })).toEqual({ status: 200, body: { status: 'admitted' } });
    expect(h.index.getMembership(group, ana.did)).toBeDefined();

    const post = await ask(token, 'POST', '/api/posts', { groupDid: group, text: 'hello from afar' });
    expect(post.status).toBe(202);
    const { input } = post.body.write;
    await h.gateway.putRecord({ actor: ana.did, ...input });
    const done = await complete(token, { id: post.body.write.id, ok: true, result: { uri: 'at://did:plc:evil/x/y', cid: 'bafyfake' } });
    const uri = recordUri({ authority: group, type: NSID.boardSpace, skey: SELF, repo: ana.did, collection: NSID.post, rkey: input.rkey });
    expect(done).toEqual({ status: 200, body: { uri } });
    expect((await h.index.getPost(uri))?.authorDid).toBe(ana.did);
    // Once only.
    expect((await complete(token, { id: post.body.write.id, ok: true, result: null })).status).toBe(404);
  });

  test('an app that says "admitted" when the group did not let them in gets nothing', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const { token } = (await signIn(ana)).body as { token: string };
    const group = await h.group(owner, { joinPolicy: 'approval' });
    const join = await ask(token, 'POST', `/api/groups/${group}/join`, {});
    const done = await complete(token, { id: join.body.write.id, ok: true, result: 'admitted' });
    expect(done.status).toBe(502);
    expect(h.index.getMembership(group, ana.did)).toBeUndefined();
  });

  test('only the session that asked can complete it, and a refusal comes back as one', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const bea = await visitor(h, 'bea.elsewhere.test');
    const anas = (await signIn(ana)).body.token!;
    const beas = (await signIn(bea)).body.token!;
    const group = await h.group(owner, { joinPolicy: 'open' });
    const join = await ask(anas, 'POST', `/api/groups/${group}/join`, {});
    expect((await complete(beas, { id: join.body.write.id, ok: true, result: 'admitted' })).status).toBe(404);
    expect(await complete(anas, { id: join.body.write.id, ok: false, error: 'Forbidden', message: 'You are banned from this group.' })).toEqual({
      status: 403,
      body: { error: 'Forbidden', message: 'You are banned from this group.' },
    });
  });
});

test('a block ends the session and the write it waits on, and refuses the next', async () => {
  const ana = await visitor(h, 'ana.elsewhere.test');
  const { token } = (await signIn(ana)).body as { token: string };
  const group = await h.group(owner, { joinPolicy: 'open' });
  const join = await ask(token, 'POST', `/api/groups/${group}/join`, {});
  await home.blockPerson(ana.did, null);
  expect((await ask(token, 'GET', `/api/groups/${group}`)).status).toBe(401);
  expect((await complete(token, { id: join.body.write.id, ok: true, result: 'admitted' })).status).toBe(401);
  expect(await signIn(ana)).toMatchObject({ status: 403, body: { error: 'Blocked' } });
  await home.unblockPerson(ana.did);

  await home.blockHost('elsewhere.example', null);
  expect(await signIn(ana)).toMatchObject({ status: 403, body: { error: 'Blocked' } });
  // Each block and unblock has what they wrote here read again at once.
  await home.unblockHost('elsewhere.example');
  expect(blocksChanged).toBe(4);
});

describe('a live stream', () => {
  /** A home whose stream route answers `open`, and that notes which sign-ins' streams it was told to close. */
  function streaming(open: () => Response) {
    const closed: { sessionId: string; lapsed: boolean }[] = [];
    const seen: (string | null | undefined)[] = [];
    home = createFederationHome(h.deps, {
      store: createMemoryHomeStore(),
      resolveDid: async (did) => documents.get(did) ?? null,
      name: 'Test Park',
      terms: null,
      communities: { all: () => [], iconUrl: () => '' },
      buildApp: () =>
        new Hono<AppEnv>().get('/api/realtime/stream', (c) => {
          seen.push(c.env.address, c.env.app);
          return open();
        }),
      closeStreams: (_did, sessionId, lapsed) => void closed.push({ sessionId, lapsed: !!lapsed }),
    });
    xrpc = createApp(h.deps, { parts: [() => home.routes()] }).app;
    const stream = (token: string, method = 'GET') =>
      home.serve(new Request(`${TEST_ORIGIN}/federation/api/realtime/stream`, { method, headers: { authorization: `Bearer ${token}` } }), '198.51.100.4');
    return { closed, seen, stream };
  }

  test('lasts while its sign-in is renewed, and is closed with its last token, body or not', async () => {
    const { closed, seen, stream } = streaming(() => new Response(null, { status: 204 }));
    const ana = await visitor(h, 'ana.elsewhere.test');
    const first = (await signIn(ana)).body.token!;
    jest.useFakeTimers();
    try {
      const pass = (ms: number) => {
        h.clock.now += ms;
        jest.advanceTimersByTime(ms);
      };
      expect((await stream(first)).status).toBe(204);
      // The hub counts it by the app and the app server's address.
      expect(seen).toEqual(['198.51.100.4', 'did:web:app.test']);
      pass(SESSION_TTL_MS - 1000);
      expect((await signIn(ana)).status).toBe(200);
      pass(2000);
      expect(closed).toEqual([]);
      pass(SESSION_TTL_MS);
      // Ran out rather than ended: the app may come back with a new token.
      expect(closed).toEqual([{ sessionId: expect.stringMatching(/^fed:/), lapsed: true }]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('is closed at the next request here once the clock has passed its last token', async () => {
    const { closed, stream } = streaming(() => new Response(null, { status: 204 }));
    const ana = await visitor(h, 'ana.elsewhere.test');
    const token = (await signIn(ana)).body.token!;
    await stream(token);
    h.clock.now += SESSION_TTL_MS + 1;
    await home.serve(new Request(`${TEST_ORIGIN}/federation/api/groups/x`));
    expect(closed).toHaveLength(1);
  });

  test('is never opened by HEAD', async () => {
    let opened = 0;
    const { stream } = streaming(() => (opened++, new Response(null, { status: 204 })));
    const ana = await visitor(h, 'ana.elsewhere.test');
    const token = (await signIn(ana)).body.token!;
    expect((await stream(token, 'HEAD')).status).toBe(405);
    expect(opened).toBe(0);
  });
});
