/**
 * Tests for who the viewer is: the identity the site hands the app, what each kind of access
 * gets, the first request of a member the API has not seen, onboarding, and per-person limits.
 */

import { describe, expect, test } from 'bun:test';
import { createApp } from '../app.ts';
import { createHarness } from '../testing/harness.ts';

describe('the viewer comes from the site', () => {
  test('no identity is a signed-out visitor: 401 on every route that needs a viewer', async () => {
    const h = await createHarness();
    for (const [method, path] of [['GET', '/api/me'], ['POST', '/api/me/onboarding'], ['GET', '/api/groups/search'], ['PUT', '/api/me/location']] as const) {
      const res = await h.request(method, path, { body: method === 'GET' ? undefined : {} });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'AuthRequired', message: 'Sign in to continue.' });
    }
  });

  test('nothing the browser sends makes someone a viewer: no cookie, no bearer token', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const attempts: Record<string, string>[] = [{ authorization: `Bearer ${alice.token}` }, { cookie: `dp_session=${alice.token}` }, { cookie: `dp_session=${alice.token}` }];
    for (const headers of attempts) {
      expect((await h.request('GET', '/api/me', { headers })).status).toBe(401);
    }
    expect((await h.request('GET', '/api/me', { token: alice.token })).status).toBe(200);
  });

  test('a member whose grant lacks the social permissions gets one of two 403s, never their data', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const consent = await h.request('GET', '/api/me', { identity: h.identity(alice, 'consent') });
    expect(consent.status).toBe(403);
    expect(consent.body).toEqual(expect.objectContaining({ error: 'SocialConsentNeeded' }));
    const unsupported = await h.request('POST', '/api/posts', { identity: h.identity(alice, 'unsupported'), body: { groupDid: 'did:plc:x', text: 'hi' } });
    expect(unsupported.status).toBe(403);
    expect(unsupported.body.error).toBe('SocialUnsupported');
  });

  test('where a visitor may look, a member without the permissions looks as a visitor', async () => {
    const h = await createHarness();
    const host = await h.user('host');
    const groupDid = await h.group(host);
    const event = await h.request('POST', '/api/events', {
      token: host.token,
      body: { groupDid, name: 'Walk', startsAt: '2026-06-06T17:00:00.000Z', timezone: 'UTC', showAttendees: true, shareable: true },
    });
    expect(event.status).toBe(200);
    const token = h.index.getEvent(event.body.uri)!.shareToken;
    const asVisitor = await h.request('GET', `/api/events/shared/${token}`);
    const asConsent = await h.request('GET', `/api/events/shared/${token}`, { identity: h.identity(host, 'consent') });
    expect(asVisitor.status).toBe(200);
    expect(asConsent.status).toBe(200);
    expect(asConsent.body).toEqual(asVisitor.body);
    expect((await h.request('GET', `/api/events/shared/${token}`, { token: host.token })).body).not.toEqual(asVisitor.body);
  });

  test('the first request of a member makes their rows and readies the gateway for them', async () => {
    const h = await createHarness();
    const identity = { did: 'did:plc:devaaaaaaaaaaaaaaaaaaaaa', handle: 'dana.dev.test', sessionId: 's1', access: 'granted' as const };
    expect(h.index.getUser(identity.did)).toBeUndefined();
    const me = await h.request('GET', '/api/me', { identity });
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ did: identity.did, handle: 'dana.dev.test', displayName: 'dana', onboarded: false, location: null });
    expect(h.index.getUserPrivate(identity.did)).toEqual({ did: identity.did, onboarded: false, keyBackup: '', location: '' });
    // The memory gateway now knows the account the site vouched for.
    expect(await h.gateway.handleOf(identity.did)).toBe('dana.dev.test');
    // The site's copy of the member is left as the site wrote it.
    await h.index.putUser({ ...h.index.getUser(identity.did)!, displayName: 'Dana Scully', bio: 'Truth seeker' });
    expect((await h.request('GET', '/api/me', { identity })).body).toMatchObject({ displayName: 'Dana Scully', bio: 'Truth seeker' });
  });

  test('two site sessions of one member are one person', async () => {
    const h = await createHarness();
    const laptop = await h.user('alice');
    const phone = await h.user('alice', { onboard: false });
    expect(phone.did).toBe(laptop.did);
    expect(h.identity(phone).sessionId).not.toBe(h.identity(laptop).sessionId);
    expect((await h.request('GET', '/api/me', { token: phone.token })).body.onboarded).toBe(true);
  });

  test('writes are limited per person, reads are not', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const bob = await h.user('bob');
    const { app } = createApp(h.deps, { rateLimits: { writes: { limit: 2, windowMs: 60_000 } } });
    const write = (who = alice) =>
      app.request('/api/me/location', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"latitude":37.76,"longitude":-122.42}' }, h.env(who));
    expect((await write()).status).toBe(200);
    expect((await write()).status).toBe(200);
    const limited = await write();
    expect(limited.status).toBe(429);
    expect((await limited.json()).error).toBe('RateLimited');
    expect((await write(bob)).status).toBe(200);
    expect((await app.request('/api/me', {}, h.env(alice))).status).toBe(200);
    h.clock.now += 60_000;
    expect((await write()).status).toBe(200);
  });
});

describe('the profile record', () => {
  test('is written after onboarding and again when the site changes the name, never before', async () => {
    const h = await createHarness();
    const written: { did: string; displayName: string; bio?: string }[] = [];
    const putProfile = h.gateway.putProfile.bind(h.gateway);
    h.gateway.putProfile = async (actor, record) => {
      written.push({ did: actor, displayName: record.displayName, ...(record.bio ? { bio: record.bio } : {}) });
      return putProfile(actor, record);
    };
    const alice = await h.user('alice', { onboard: false });
    h.clock.now += 1000;
    await h.request('GET', '/api/me', { token: alice.token });
    expect(written).toEqual([]);

    h.clock.now += 1000;
    expect((await h.request('POST', '/api/me/onboarding', { token: alice.token, body: {} })).status).toBe(200);
    await h.request('GET', '/api/me', { token: alice.token });
    await Bun.sleep(0);
    expect(written).toEqual([{ did: alice.did, displayName: 'alice' }]);

    // Nothing changed: nothing written.
    await h.request('GET', '/api/me', { token: alice.token });
    await Bun.sleep(0);
    expect(written).toHaveLength(1);

    h.clock.now += 1000;
    await h.index.putUser({ ...h.index.getUser(alice.did)!, displayName: 'Alice Liddell', bio: 'Down the hole', updatedAt: h.clock.now });
    await h.request('GET', '/api/me', { token: alice.token });
    await Bun.sleep(0);
    expect(written.at(-1)).toEqual({ did: alice.did, displayName: 'Alice Liddell', bio: 'Down the hole' });
  });

  /** Every write to the profile record, as it reaches the gateway. Never a name in a log. */
  function recordWrites(h: Awaited<ReturnType<typeof createHarness>>) {
    const writes: ({ put: string; displayName: string; bio?: string } | { deleted: string })[] = [];
    const put = h.gateway.putProfile.bind(h.gateway);
    const del = h.gateway.deleteProfile.bind(h.gateway);
    h.gateway.putProfile = async (actor, record) => {
      writes.push({ put: actor, displayName: record.displayName, ...(record.bio ? { bio: record.bio } : {}) });
      return put(actor, record);
    };
    h.gateway.deleteProfile = async (actor) => {
      writes.push({ deleted: actor });
      return del(actor);
    };
    return writes;
  }

  /** What `identity/profile.ts` does on the member's next request after they edit /profile. */
  async function siteCopies(h: Awaited<ReturnType<typeof createHarness>>, did: string, displayName: string, bio: string) {
    h.clock.now += 1000;
    await h.index.putUser({ ...h.index.getUser(did)!, displayName, bio, updatedAt: h.clock.now });
  }

  async function visit(h: Awaited<ReturnType<typeof createHarness>>, token: string, headers?: Record<string, string>) {
    expect((await h.request('GET', '/api/me', { token, ...(headers ? { headers } : {}) })).status).toBe(200);
    await Bun.sleep(0);
  }

  test('a member the site hides has nothing identifying written to their public repo', async () => {
    const h = await createHarness();
    const writes = recordWrites(h);
    const alice = await h.user('alice', { onboard: false });
    // What the site's directory says for a member whose profile is private.
    h.hiddenFromSearch.add(alice.did);
    h.clock.now += 1000;
    await h.request('POST', '/api/me/onboarding', { token: alice.token, body: {} });
    await siteCopies(h, alice.did, 'Alice Real-Name', 'Private bio');
    await visit(h, alice.token);
    expect(writes.filter((w) => 'put' in w)).toEqual([]);
    expect(h.gateway.profileOf(alice.did)).toBeUndefined();

    // An organiser: findable by people search, but the site does not list them, so neither does the record.
    const olga = await h.user('olga', { onboard: false });
    h.unlisted.add(olga.did);
    await h.request('POST', '/api/me/onboarding', { token: olga.token, body: {} });
    await siteCopies(h, olga.did, 'Olga Organiser', 'Runs the space');
    await visit(h, olga.token);
    expect(writes.filter((w) => 'put' in w)).toEqual([]);
    expect(h.gateway.profileOf(olga.did)).toBeUndefined();
  });

  test('inside the social space a hidden member still shows by name; people search still leaves them out', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const bob = await h.user('bob');
    h.hiddenFromSearch.add(alice.did);
    await siteCopies(h, alice.did, 'Alice Real-Name', 'Private bio');
    await visit(h, alice.token);
    const profile = await h.request('GET', `/api/users/${alice.did}/profile`, { token: bob.token });
    expect(profile.status).toBe(200);
    expect(profile.body.user).toMatchObject({ displayName: 'Alice Real-Name', bio: 'Private bio' });
    const search = await h.request('GET', '/api/users/search', { token: bob.token, query: { q: 'alice' } });
    expect((search.body.users as { did: string }[]).map((u) => u.did)).not.toContain(alice.did);
    expect(h.gateway.profileOf(alice.did)).toBeUndefined();
  });

  test('turning hidden removes the published name and bio; turning listed again publishes them', async () => {
    const h = await createHarness();
    const writes = recordWrites(h);
    const alice = await h.user('alice');
    await siteCopies(h, alice.did, 'Alice Liddell', 'Down the hole');
    await visit(h, alice.token);
    expect(h.gateway.profileOf(alice.did)).toMatchObject({ displayName: 'Alice Liddell', bio: 'Down the hole' });

    // She makes her profile private on the site. Nothing about her row changed, only the listing.
    h.hiddenFromSearch.add(alice.did);
    await visit(h, alice.token);
    expect(writes.at(-1)).toEqual({ deleted: alice.did });
    expect(h.gateway.profileOf(alice.did)).toBeUndefined();
    // Once is enough, and a later name change while hidden is not published.
    const count = writes.length;
    await siteCopies(h, alice.did, 'Alice Pleasance Liddell', 'Still private');
    await visit(h, alice.token);
    expect(writes).toHaveLength(count);
    expect(h.gateway.profileOf(alice.did)).toBeUndefined();

    // Public again: the record comes back with the name and bio she has now.
    h.hiddenFromSearch.delete(alice.did);
    await visit(h, alice.token);
    expect(writes.at(-1)).toEqual({ put: alice.did, displayName: 'Alice Pleasance Liddell', bio: 'Still private' });
    expect(h.gateway.profileOf(alice.did)).toMatchObject({ displayName: 'Alice Pleasance Liddell', bio: 'Still private' });
  });

  test('a process that starts after a member turned hidden removes what an earlier one published', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    await siteCopies(h, alice.did, 'Alice Liddell', 'Down the hole');
    await visit(h, alice.token);
    expect(h.gateway.profileOf(alice.did)).toBeDefined();
    h.hiddenFromSearch.add(alice.did);
    // A new app on the same index and gateway: a restart, which remembers nothing of what it wrote.
    const { app } = createApp(h.deps);
    const res = await app.request('/api/me', { headers: { 'sec-fetch-site': 'same-origin' } }, h.env(alice));
    expect(res.status).toBe(200);
    await Bun.sleep(0);
    expect(h.gateway.profileOf(alice.did)).toBeUndefined();
  });

  test('before the site has read its members, the record is neither written nor removed', async () => {
    const h = await createHarness();
    const writes = recordWrites(h);
    const alice = await h.user('alice');
    await visit(h, alice.token);
    const before = writes.length;
    const listed = h.deps.directory.listed;
    h.deps.directory.listed = () => null;
    const { app } = createApp(h.deps);
    await siteCopies(h, alice.did, 'Alice Liddell', 'Down the hole');
    await app.request('/api/me', { headers: { 'sec-fetch-site': 'same-origin' } }, h.env(alice));
    await Bun.sleep(0);
    expect(writes).toHaveLength(before);
    h.deps.directory.listed = listed;
  });

  test('a GET another site sent the member to reads, but writes nothing to their PDS', async () => {
    const h = await createHarness();
    const writes = recordWrites(h);
    const welcomed: string[] = [];
    const welcome = h.gateway.welcome.bind(h.gateway);
    h.gateway.welcome = async (person) => {
      welcomed.push(person.did);
      return welcome(person);
    };
    const identity = { did: 'did:plc:devaaaaaaaaaaaaaaaaaaaaa', handle: 'dana.dev.test', sessionId: 's1', access: 'granted' as const };
    h.gateway.account(identity.handle);
    const crossSite = { 'sec-fetch-site': 'cross-site' };
    const first = await h.request('GET', '/api/me', { identity, headers: crossSite });
    expect(first.status).toBe(200);
    // Her rows here are made (no one outside sees them); her PDS is not touched.
    expect(h.index.getUserPrivate(identity.did)).toBeDefined();
    expect(welcomed).toEqual([]);
    // Onboarded already, with her name copied in: a cross-site GET still publishes nothing.
    await h.request('POST', '/api/me/onboarding', { identity, body: {} });
    expect(welcomed).toEqual([identity.did]);
    await Bun.sleep(0);
    const afterOnboarding = writes.length;
    await siteCopies(h, identity.did, 'Dana Scully', 'Truth seeker');
    for (const headers of [crossSite, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': '' }]) {
      await h.request('GET', '/api/me', { identity, headers });
      await Bun.sleep(0);
    }
    expect(writes).toHaveLength(afterOnboarding);
    // The app's own fetch from the site's pages brings it in line.
    await h.request('GET', '/api/me', { identity });
    await Bun.sleep(0);
    expect(writes.at(-1)).toEqual({ put: identity.did, displayName: 'Dana Scully', bio: 'Truth seeker' });
  });

  test('there is no route to change a name: the member edits it on the site', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    expect((await h.request('PATCH', '/api/me/profile', { token: alice.token, body: { displayName: 'Mallory' } })).status).toBe(404);
    const again = await h.request('POST', '/api/me/onboarding', { token: alice.token, body: { displayName: 'Mallory' } });
    expect(again.status).toBe(200);
    expect(again.body.displayName).toBe('alice');
  });
});

describe('onboarding', () => {
  test('gates everything but the profile until finished', async () => {
    const h = await createHarness();
    const alice = await h.user('alice', { onboard: false });
    const search = await h.request('GET', '/api/groups/search', { token: alice.token });
    expect(search.status).toBe(403);
    expect(search.body.error).toBe('NotOnboarded');
    const bad = await h.request('POST', '/api/me/onboarding', { token: alice.token, body: { location: { latitude: 120, longitude: 0 } } });
    expect(bad.status).toBe(400);
    const done = await h.request('POST', '/api/me/onboarding', { token: alice.token, body: { location: { latitude: 37.761234, longitude: -122.419876 } } });
    expect(done.status).toBe(200);
    // Kept to about 100 metres.
    expect(done.body).toMatchObject({ onboarded: true, location: { latitude: 37.761, longitude: -122.42, at: h.clock.now }, displayName: 'alice' });
    expect(done.body.map).toEqual({ tileUrl: '/map/tiles/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxZoom: 19 });
    expect((await h.request('GET', '/api/groups/search', { token: alice.token })).status).toBe(200);
  });

  test('onboarding without a location is fine, and keeps one already shared', async () => {
    const h = await createHarness();
    const bob = await h.user('bob');
    expect((await h.request('GET', '/api/me', { token: bob.token })).body.location).toBeNull();
    expect((await h.request('PUT', '/api/me/location', { token: bob.token, body: { latitude: 37.8, longitude: -122.27 } })).status).toBe(200);
    const again = await h.request('POST', '/api/me/onboarding', { token: bob.token, body: {} });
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

  test('the encrypted key backup', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const b = (n: number) => Buffer.alloc(n, 1).toString('base64url');
    const keyBackup = { v: 1, kdf: 'scrypt', n: 32768, r: 8, p: 1, salt: b(16), nonce: b(24), ciphertext: b(48) };
    expect((await h.request('PUT', '/api/me/e2ee', { token: alice.token, body: { publicKey: b(32), keyBackup } })).status).toBe(200);
    expect((await h.request('PUT', '/api/me/e2ee', { token: alice.token, body: { publicKey: b(31), keyBackup } })).status).toBe(400);
    const backup = await h.request('GET', '/api/me/e2ee/backup', { token: alice.token });
    expect(backup.body.keyBackup).toEqual(keyBackup);
    expect((await h.request('GET', '/api/me', { token: alice.token })).body.e2ee).toEqual({ publicKey: b(32), hasBackup: true });
  });
});
