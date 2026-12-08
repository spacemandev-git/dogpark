/** Tests for sign-in, code exchange, sessions, the cookie Origin check, onboarding and SpacetimeDB tokens. */

import { describe, expect, test } from 'bun:test';
import { STDB_AUDIENCE, STDB_SERVICE_SUBJECT } from '@dogpark/shared';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createHarness, TEST_ORIGIN } from '../testing/harness.ts';

type H = Awaited<ReturnType<typeof createHarness>>;

/** The secret a phone app keeps while it signs in, and its hash, which goes out with the sign-in. */
const VERIFIER = 'a-secret-only-the-app-that-started-knows';
const CHALLENGE = new Bun.CryptoHasher('sha256').update(VERIFIER).digest('hex');

/** One cookie a response sets, as `name=value`. */
function cookieOf(headers: Headers, name: RegExp): string | undefined {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0]!)
    .find((pair) => name.test(pair));
}
const sessionCookie = (headers: Headers) => cookieOf(headers, /^(__Host-)?dp_session=./);

/** Opens `/auth/login` as a browser does: the way to the memory gateway's callback, and the cookie that goes with it. */
async function startSignIn(h: H, query: Record<string, string>) {
  const login = await h.request('GET', '/auth/login', { query: query.client === 'mobile' ? { challenge: CHALLENGE, ...query } : query });
  expect(login.status).toBe(302);
  const callback = new URL(login.headers.get('location')!);
  expect(callback.pathname).toBe('/auth/callback');
  return { path: callback.pathname + callback.search, cookie: cookieOf(login.headers, /^(__Host-)?dp_login=./)! };
}

/** A whole sign-in in one browser. Returns the callback response. */
async function browserSignIn(h: H, query: Record<string, string>) {
  const { path, cookie } = await startSignIn(h, query);
  return h.request('GET', path, { headers: { cookie } });
}

describe('sign-in', () => {
  test('web sign-in sets the session cookie and redirects to a same-origin returnTo', async () => {
    const h = await createHarness();
    const res = await browserSignIn(h, { identifier: 'alice.test', client: 'web', returnTo: '/groups/x' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/groups/x');
    const cookie = res.headers.getSetCookie().find((value) => value.startsWith('dp_session='))!;
    expect(cookie).toMatch(/^dp_session=[A-Za-z0-9_-]+;/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    const token = /dp_session=([^;]+)/.exec(cookie)![1]!;
    const me = await h.request('GET', '/api/me', { headers: { cookie: `dp_session=${token}` } });
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ handle: 'alice.test', displayName: 'alice', onboarded: false, location: null });
    // Only the hash is stored.
    expect(h.index.getSession(token)).toBeUndefined();
    expect(h.index.getSession(h.deps.secrets.hash(token))?.did).toBe(me.body.did);
  });

  test('an off-site returnTo is replaced with /', async () => {
    const h = await createHarness();
    for (const returnTo of ['https://evil.example/', '//evil.example', '/\\evil.example']) {
      const res = await browserSignIn(h, { identifier: 'alice.test', returnTo });
      expect(res.headers.get('location')).toBe('/');
    }
  });

  test('secure origins use the __Host- cookie', async () => {
    const h = await createHarness({ env: { PUBLIC_URL: 'https://dogpark.example' } });
    const login = await h.request('GET', '/auth/login', { query: { identifier: 'alice.test' } });
    const started = login.headers.getSetCookie().find((value) => value.startsWith('__Host-dp_login='))!;
    expect(started).toContain('Secure');
    expect(started).toContain('HttpOnly');
    const callback = new URL(login.headers.get('location')!);
    const res = await h.request('GET', callback.pathname + callback.search, { headers: { cookie: started.split(';')[0]! } });
    const cookie = res.headers.getSetCookie().find((value) => value.startsWith('__Host-dp_session='))!;
    expect(cookie).toContain('Secure');
  });

  test('a sign-in finishes only in the browser that started it', async () => {
    const h = await createHarness();
    // Mallory starts a sign-in with her own account and sends the way back to someone else.
    const mallory = await startSignIn(h, { identifier: 'mallory.test' });
    const victim = await h.request('GET', mallory.path);
    expect(victim.headers.get('location')).toStartWith('/?authError=');
    expect(sessionCookie(victim.headers)).toBeUndefined();
    // Nor with the cookie of a different sign-in in the victim's own browser.
    const again = await startSignIn(h, { identifier: 'mallory.test' });
    const own = await startSignIn(h, { identifier: 'alice.test' });
    const crossed = await h.request('GET', again.path, { headers: { cookie: own.cookie } });
    expect(sessionCookie(crossed.headers)).toBeUndefined();
    // The state is spent either way, so the link is no use to Mallory's own browser afterwards.
    const late = await h.request('GET', again.path, { headers: { cookie: again.cookie } });
    expect(sessionCookie(late.headers)).toBeUndefined();
  });

  test('a callback with a forgotten state does not sign in', async () => {
    const h = await createHarness();
    const res = await h.request('GET', '/auth/callback', { query: { state: 'made-up', handle: 'mallory.test', iss: 'memory' } });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toStartWith('/?authError=');
    expect(sessionCookie(res.headers)).toBeUndefined();
  });

  test('mobile gets a one-time code that exchanges once for a bearer token', async () => {
    const h = await createHarness();
    const res = await browserSignIn(h, { identifier: 'bob.test', client: 'mobile' });
    const location = new URL(res.headers.get('location')!);
    expect(location.protocol).toBe('dogpark:');
    const code = location.searchParams.get('code')!;
    expect(code.length).toBeGreaterThan(20);
    const exchanged = await h.request('POST', '/api/auth/exchange', { body: { code, verifier: VERIFIER } });
    expect(exchanged.status).toBe(200);
    const me = await h.request('GET', '/api/me', { token: exchanged.body.sessionToken });
    expect(me.body.handle).toBe('bob.test');
    expect(h.index.getSession(h.deps.secrets.hash(exchanged.body.sessionToken))?.client).toBe('mobile');
    const again = await h.request('POST', '/api/auth/exchange', { body: { code, verifier: VERIFIER } });
    expect(again.status).toBe(401);
    expect(again.body.error).toBe('AuthRequired');
  });

  test('a code is no use without the secret of the app that started the sign-in', async () => {
    const h = await createHarness();
    const res = await browserSignIn(h, { identifier: 'bob.test', client: 'mobile' });
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    // Another app that saw the `dogpark://` link has the code, and at best the challenge.
    expect((await h.request('POST', '/api/auth/exchange', { body: { code } })).status).toBe(400);
    const guess = await h.request('POST', '/api/auth/exchange', { body: { code, verifier: CHALLENGE } });
    expect(guess.status).toBe(401);
    // A wrong guess spends the code, so it cannot be tried again.
    expect((await h.request('POST', '/api/auth/exchange', { body: { code, verifier: VERIFIER } })).status).toBe(401);
  });

  test('a phone app that sends no challenge is turned away before sign-in starts', async () => {
    const h = await createHarness();
    const attempts: Record<string, string>[] = [{ identifier: 'bob.test', client: 'mobile' }, { identifier: 'bob.test', client: 'mobile', challenge: 'not-a-hash' }];
    for (const query of attempts) {
      const res = await h.request('GET', '/auth/login', { query });
      expect(res.headers.get('location')).toStartWith('dogpark://auth?error=');
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });

  test('an expired code is refused', async () => {
    const h = await createHarness();
    const res = await browserSignIn(h, { identifier: 'bob.test', client: 'mobile' });
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    h.clock.now += 3 * 60 * 1000;
    const exchanged = await h.request('POST', '/api/auth/exchange', { body: { code, verifier: VERIFIER } });
    expect(exchanged.status).toBe(401);
  });

  test('dev-login exists only with DEV_AUTH', async () => {
    const h = await createHarness({ env: { DEV_AUTH: '0', OAUTH_PRIVATE_JWK: '{}', SERVICE_ACCOUNT_HANDLE: 'app.test', SERVICE_ACCOUNT_PASSWORD: 'x', PDS_URL: 'http://pds', GROUP_HOST_URL: 'http://gh', GROUP_HOST_DID: 'did:web:gh' } });
    const res = await h.request('POST', '/api/auth/dev-login', { body: { handle: 'alice' } });
    expect(res.status).toBe(404);
  });

  test('logout ends the session', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    expect((await h.request('POST', '/api/auth/logout', { token: alice.token })).status).toBe(200);
    const me = await h.request('GET', '/api/me', { token: alice.token });
    expect(me.status).toBe(401);
    expect(me.body).toEqual({ error: 'AuthRequired', message: expect.any(String) });
  });

  test('signing out everywhere ends every session, every push device and the open realtime connections', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const bob = await h.user('bob');
    const phone = await h.request<{ sessionToken: string }>('POST', '/api/auth/dev-login', { body: { handle: 'alice' } });
    const phoneToken = phone.body.sessionToken;
    expect((await h.request('GET', '/api/me', { token: phoneToken })).status).toBe(200);
    for (const did of [alice.did, bob.did]) {
      await h.index.putPushDevice({ id: `device-of-${did}`, did, platform: 'android', token: `token-of-${did}`, createdAt: h.clock.now, lastSeenAt: h.clock.now });
    }

    const before = h.clock.now;
    expect((await h.request('POST', '/api/auth/logout-all', { token: alice.token })).status).toBe(200);
    for (const token of [alice.token, phoneToken]) expect((await h.request('GET', '/api/me', { token })).status).toBe(401);
    expect(h.index.listPushDevices(alice.did)).toEqual([]);
    // The database is told from when her tokens stop counting; a session alone would not close a connection.
    expect(h.index.revoked.get(alice.did)).toBeGreaterThanOrEqual(before);

    // Nobody else is touched.
    expect((await h.request('GET', '/api/me', { token: bob.token })).status).toBe(200);
    expect(h.index.listPushDevices(bob.did)).toHaveLength(1);
    expect(h.index.revoked.has(bob.did)).toBe(false);
    expect((await h.request('POST', '/api/auth/logout-all')).status).toBe(401);

    // To the database, Alice signing in again is someone new: her token names the sign-out, so
    // whatever was connected as her before stays cut off. Bob's token is for his DID as ever.
    const subjectOf = (token: string) => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string }).sub;
    const bobs = await h.request<{ token: string }>('GET', '/api/stdb/token', { token: bob.token });
    expect(subjectOf(bobs.body.token)).toBe(bob.did);
    const again = await h.request<{ sessionToken: string }>('POST', '/api/auth/dev-login', { body: { handle: 'alice' } });
    const alices = await h.request<{ token: string }>('GET', '/api/stdb/token', { token: again.body.sessionToken });
    expect(subjectOf(alices.body.token)).toBe(`${alice.did}#${h.index.revoked.get(alice.did)}`);
  });

  test('sessions slide forward when used and expire after 30 idle days', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const hash = h.deps.secrets.hash(alice.token);
    const first = h.index.getSession(hash)!.expiresAt;
    h.clock.now += 2 * 24 * 60 * 60 * 1000;
    await h.request('GET', '/api/me', { token: alice.token });
    expect(h.index.getSession(hash)!.expiresAt).toBe(first + 2 * 24 * 60 * 60 * 1000);
    h.clock.now += 31 * 24 * 60 * 60 * 1000;
    expect((await h.request('GET', '/api/me', { token: alice.token })).status).toBe(401);
  });
});

describe('cookie Origin check', () => {
  async function cookieUser() {
    const h = await createHarness();
    const res = await browserSignIn(h, { identifier: 'alice.test' });
    const cookie = sessionCookie(res.headers)!;
    return { h, cookie };
  }

  test('state-changing cookie requests need a trusted Origin', async () => {
    const { h, cookie } = await cookieUser();
    const body = { displayName: 'Alice' };
    const none = await h.request('POST', '/api/me/onboarding', { body, headers: { cookie } });
    expect(none.status).toBe(403);
    const evil = await h.request('POST', '/api/me/onboarding', { body, headers: { cookie, origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    const ok = await h.request('POST', '/api/me/onboarding', { body, headers: { cookie, origin: TEST_ORIGIN } });
    expect(ok.status).toBe(200);
    const vite = await h.request('PUT', '/api/me/location', { body: { latitude: 37.76, longitude: -122.42 }, headers: { cookie, origin: 'http://localhost:5173' } });
    expect(vite.status).toBe(200);
  });

  test('GET with a cookie needs no Origin, and bearer requests are exempt', async () => {
    const { h, cookie } = await cookieUser();
    expect((await h.request('GET', '/api/me', { headers: { cookie } })).status).toBe(200);
    const bob = await h.user('bob', { onboard: false });
    const res = await h.request('POST', '/api/me/onboarding', { token: bob.token, body: { displayName: 'Bob' } });
    expect(res.status).toBe(200);
  });

  test('CORS answers trusted origins with credentials', async () => {
    const h = await createHarness();
    const res = await h.request('OPTIONS', '/api/me', { headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' } });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    const evil = await h.request('OPTIONS', '/api/me', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('onboarding', () => {
  test('gates everything but the profile until finished', async () => {
    const h = await createHarness();
    const alice = await h.user('alice', { onboard: false });
    const search = await h.request('GET', '/api/groups/search', { token: alice.token });
    expect(search.status).toBe(403);
    expect(search.body.error).toBe('NotOnboarded');
    const bad = await h.request('POST', '/api/me/onboarding', { token: alice.token, body: { displayName: 'Alice', location: { latitude: 120, longitude: 0 } } });
    expect(bad.status).toBe(400);
    const blank = await h.request('POST', '/api/me/onboarding', { token: alice.token, body: { displayName: '   ' } });
    expect(blank.status).toBe(400);
    const done = await h.request('POST', '/api/me/onboarding', { token: alice.token, body: { displayName: 'Alice A', location: { latitude: 37.761234, longitude: -122.419876 } } });
    expect(done.status).toBe(200);
    // Kept to about 100 metres.
    expect(done.body).toMatchObject({ onboarded: true, location: { latitude: 37.761, longitude: -122.42, at: h.clock.now }, displayName: 'Alice A' });
    expect(done.body.map).toEqual({ tileUrl: '/map/tiles/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxZoom: 19 });
    expect(h.index.getUserPrivate(alice.did)).toMatchObject({ zip: '', zipUpdatedAt: 0 });
    expect((await h.request('GET', '/api/groups/search', { token: alice.token })).status).toBe(200);
  });

  test('onboarding without a location is fine, and keeps one already shared', async () => {
    const h = await createHarness();
    const bob = await h.user('bob');
    expect((await h.request('GET', '/api/me', { token: bob.token })).body.location).toBeNull();
    expect((await h.request('PUT', '/api/me/location', { token: bob.token, body: { latitude: 37.8, longitude: -122.27 } })).status).toBe(200);
    const again = await h.request('POST', '/api/me/onboarding', { token: bob.token, body: { displayName: 'Bob B' } });
    expect(again.body.location).toMatchObject({ latitude: 37.8, longitude: -122.27 });
  });

  test('the last location: only real coordinates, rounded, and forgotten on request', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const put = (body: unknown) => h.request('PUT', '/api/me/location', { token: alice.token, body });
    for (const bad of [{}, { latitude: 37.7 }, { latitude: '37.7', longitude: '-122.4' }, { latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 }, { latitude: null, longitude: 0 }, [37, -122]]) {
      const res = await put(bad);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('InvalidRequest');
    }
    expect(h.index.getUserPrivate(alice.did)!.location).toBe('');
    h.clock.now += 1000;
    const ok = await put({ latitude: -33.868819, longitude: 151.209295 });
    expect(ok.status).toBe(200);
    expect(ok.body.location).toEqual({ latitude: -33.869, longitude: 151.209, at: h.clock.now });
    expect(JSON.parse(h.index.getUserPrivate(alice.did)!.location)).toEqual({ latitude: -33.869, longitude: 151.209, at: h.clock.now });
    const gone = await h.request('DELETE', '/api/me/location', { token: alice.token });
    expect(gone.status).toBe(200);
    expect(gone.body.location).toBeNull();
    expect(h.index.getUserPrivate(alice.did)!.location).toBe('');
    // Signed out, nothing is kept.
    expect((await h.request('PUT', '/api/me/location', { body: { latitude: 1, longitude: 1 } })).status).toBe(401);
  });

  test('profile edits and the encrypted key backup', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const avatar = await h.media.upload({ ownerDid: alice.did, scope: { kind: 'profile', id: '' } });
    const res = await h.request('PATCH', '/api/me/profile', { token: alice.token, body: { bio: 'I have a corgi', avatarMediaId: avatar } });
    expect(res.status).toBe(200);
    expect(res.body.avatarUrl).toBe(`${TEST_ORIGIN}/media/${avatar}`);
    // Changing only the bio keeps the avatar.
    const again = await h.request('PATCH', '/api/me/profile', { token: alice.token, body: { bio: 'Two corgis' } });
    expect(again.body.avatarUrl).toBe(`${TEST_ORIGIN}/media/${avatar}`);
    const b = (n: number) => Buffer.alloc(n, 1).toString('base64url');
    const keyBackup = { v: 1, kdf: 'scrypt', n: 32768, r: 8, p: 1, salt: b(16), nonce: b(24), ciphertext: b(48) };
    expect((await h.request('PUT', '/api/me/e2ee', { token: alice.token, body: { publicKey: b(32), keyBackup } })).status).toBe(200);
    expect((await h.request('PUT', '/api/me/e2ee', { token: alice.token, body: { publicKey: b(31), keyBackup } })).status).toBe(400);
    const backup = await h.request('GET', '/api/me/e2ee/backup', { token: alice.token });
    expect(backup.body.keyBackup).toEqual(keyBackup);
    expect((await h.request('GET', '/api/me', { token: alice.token })).body.e2ee).toEqual({ publicKey: b(32), hasBackup: true });
  });
});

describe('SpacetimeDB identity', () => {
  test('discovery documents and tokens verify against our JWKS', async () => {
    const h = await createHarness();
    const discovery = await h.request('GET', '/.well-known/openid-configuration');
    expect(discovery.body.issuer).toBe(TEST_ORIGIN);
    const jwks = await h.request('GET', '/.well-known/jwks.json');
    expect(jwks.body.keys[0].d).toBeUndefined();
    const alice = await h.user('alice', { onboard: false });
    const minted = await h.request('GET', '/api/stdb/token', { token: alice.token });
    expect(minted.status).toBe(200);
    const verified = await jwtVerify(minted.body.token, createLocalJWKSet(jwks.body), { issuer: TEST_ORIGIN, audience: STDB_AUDIENCE, currentDate: new Date(h.clock.now) });
    expect(verified.payload.sub).toBe(alice.did);
    expect(minted.body.expiresAt).toBe(h.clock.now + 60 * 60 * 1000);
    const service = await jwtVerify(await h.oidc.mintServiceToken(), createLocalJWKSet(jwks.body), { audience: STDB_AUDIENCE });
    expect(service.payload.sub).toBe(STDB_SERVICE_SUBJECT);
    expect((await h.request('GET', '/api/stdb/token')).status).toBe(401);
  });
});
