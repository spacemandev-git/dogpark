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

beforeEach(async () => {
  h = await createHarness();
  documents.clear();
  home = createFederationHome(h.deps, {
    store: createMemoryHomeStore(),
    resolveDid: async (did) => documents.get(did) ?? null,
    name: 'Test Park',
    terms: null,
    communities: { all: () => [], iconUrl: () => '' },
    buildApp: (gateway) => createApp({ ...h.deps, gateway }).app,
    closeStreams: () => undefined,
  });
  xrpc = createApp(h.deps, { parts: [() => home.routes()] }).app;
  owner = await h.user('owner');
});

async function signIn(v: Visitor, token?: string, client = 'client-0123456789ab') {
  documents.set(v.did, v.document);
  const res = await xrpc.request(
    `/xrpc/${FEDERATION_NSID.createSession}`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token ?? (await v.token())}`, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, app: 'did:web:app.test', client, displayName: 'Ana\u0007 from afar', avatarUrl: 'https://cdn.example/a.png', terms: null }),
    },
    { identity: null, community: null, address: '203.0.113.9' },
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
  test('is made for the member who signed, with plain rows of their own', async () => {
    const ana = await visitor(h, 'ana.elsewhere.test');
    const { status, body } = await signIn(ana);
    expect(status).toBe(200);
    expect(body).toMatchObject({ did: ana.did, handle: 'ana.elsewhere.test' });
    expect(h.index.getUser(ana.did)).toMatchObject({ displayName: 'Ana from afar', avatarUrl: `/api/embed/image?url=${encodeURIComponent('https://cdn.example/a.png')}` });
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
});

test('a live stream lasts while its sign-in is renewed, and ends with its last token', async () => {
  let dropped = false;
  const open = () => new Response(new ReadableStream({ cancel: () => void (dropped = true) }), { headers: { 'content-type': 'text/event-stream' } });
  home = createFederationHome(h.deps, {
    store: createMemoryHomeStore(),
    resolveDid: async (did) => documents.get(did) ?? null,
    name: 'Test Park',
    terms: null,
    communities: { all: () => [], iconUrl: () => '' },
    buildApp: () => new Hono<AppEnv>().get('/api/realtime/stream', open),
    closeStreams: () => undefined,
  });
  xrpc = createApp(h.deps, { parts: [() => home.routes()] }).app;
  const ana = await visitor(h, 'ana.elsewhere.test');
  const first = (await signIn(ana)).body.token!;
  jest.useFakeTimers();
  try {
    const pass = (ms: number) => {
      h.clock.now += ms;
      jest.advanceTimersByTime(ms);
    };
    const stream = await home.serve(new Request(`${TEST_ORIGIN}/federation/api/realtime/stream`, { headers: { authorization: `Bearer ${first}` } }));
    const ended = stream.body!.getReader().read();
    pass(SESSION_TTL_MS - 1000);
    expect((await signIn(ana)).status).toBe(200);
    pass(2000);
    expect(dropped).toBe(false);
    pass(SESSION_TTL_MS);
    expect((await ended).done).toBe(true);
    expect(dropped).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
