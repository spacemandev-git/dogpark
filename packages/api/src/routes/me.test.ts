/** Tests for people search and public profiles: what of a person each viewer may see. */

import { describe, expect, test } from 'bun:test';
import { PROFILE_POSTS, type PublicProfile } from '@dogpark/shared';
import { createHarness, type Harness, type TestUser } from '../testing/harness.ts';

const EVENT = {
  name: 'Saturday pack walk',
  description: 'Meet at the top of the hill',
  startsAt: '2026-06-06T17:00:00.000Z',
  endsAt: '2026-06-06T19:00:00.000Z',
  timezone: 'America/Los_Angeles',
  showAttendees: true,
  shareable: true,
};

async function setup() {
  const h = await createHarness();
  const ana = await h.user('ana');
  const ben = await h.user('ben');
  const cat = await h.user('cat');
  return { h, ana, ben, cat };
}

async function profile(h: Harness, viewer: TestUser, named: string) {
  const res = await h.request('GET', `/api/users/${named}/profile`, { token: viewer.token });
  return { status: res.status, body: res.body as PublicProfile };
}

async function post(h: Harness, author: TestUser, groupDid: string, text: string): Promise<string> {
  const res = await h.request('POST', '/api/posts', { token: author.token, body: { groupDid, text } });
  expect(res.status).toBe(200);
  return res.body.uri as string;
}

async function event(h: Harness, host: TestUser, groupDid: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, ...overrides } });
  expect(res.status).toBe(200);
  return res.body.uri as string;
}

const going = async (h: Harness, u: TestUser, eventUri: string) =>
  expect((await h.request('POST', '/api/events/rsvp', { token: u.token, body: { eventUri, status: 'going' } })).status).toBe(200);

describe('public profiles', () => {
  test('show public groups and the posts in them, never a private group or what is in it', async () => {
    const { h, ana, ben } = await setup();
    const park = await h.group(ana, { name: 'Bernal Dog Owners' });
    const secret = await h.group(ana, { name: 'Night Walkers', visibility: 'private', joinPolicy: 'approval', listed: false });
    const inPark = await post(h, ana, park, 'Anyone at Holly Park today?');
    await post(h, ana, secret, 'Only for us');

    const seen = await profile(h, ben, ana.did);
    expect(seen.status).toBe(200);
    expect(seen.body.user).toMatchObject({ did: ana.did, handle: ana.handle, displayName: 'ana', bio: '' });
    expect(seen.body.groups.map((g) => g.name)).toEqual(['Bernal Dog Owners']);
    expect(seen.body.posts.map((p) => p.uri)).toEqual([inPark]);
    expect(seen.body.posts[0]).toMatchObject({ groupDid: park, text: 'Anyone at Holly Park today?', commentCount: 0, mediaCount: 0 });

    // Being a member of the private group too does not put it on a public profile.
    await h.join(ben, secret, ana);
    expect((await profile(h, ben, ana.did)).body.groups.map((g) => g.did)).toEqual([park]);
  });

  test('take a handle, with or without @, and answer 404 for nobody', async () => {
    const { h, ana, ben } = await setup();
    expect((await profile(h, ben, ana.handle)).body.user.did).toBe(ana.did);
    expect((await profile(h, ben, `@${ana.handle.toUpperCase()}`)).body.user.did).toBe(ana.did);
    expect((await profile(h, ben, 'nobody.dogpark.test')).status).toBe(404);
    expect((await profile(h, ben, 'did:plc:nobody')).status).toBe(404);
  });

  test('show an unlisted public group only to someone who belongs to it too', async () => {
    const { h, ana, ben, cat } = await setup();
    const hidden = await h.group(ana, { name: 'Quiet Corgis', listed: false });
    const hiddenPost = await post(h, ana, hidden, 'Shh');
    await h.join(ben, hidden);
    expect((await profile(h, cat, ana.did)).body).toMatchObject({ groups: [], posts: [] });
    const fellow = await profile(h, ben, ana.did);
    expect(fellow.body.groups.map((g) => g.did)).toEqual([hidden]);
    expect(fellow.body.posts.map((p) => p.uri)).toEqual([hiddenPost]);
  });

  test('leave hidden posts out and keep the newest few, newest first', async () => {
    const { h, ana, ben } = await setup();
    const park = await h.group(ana);
    const uris: string[] = [];
    for (let i = 0; i < PROFILE_POSTS + 2; i++) {
      h.clock.now += 60_000;
      uris.push(await post(h, ana, park, `Walk number ${i}`));
    }
    const newest = uris.at(-1)!;
    expect((await h.request('POST', '/api/moderation/hide', { token: ana.token, body: { uri: newest, hidden: true } })).status).toBe(200);
    const shown = (await profile(h, ben, ana.did)).body.posts.map((p) => p.uri);
    expect(shown).toEqual(uris.slice(0, -1).reverse().slice(0, PROFILE_POSTS));
  });

  test('show upcoming events they are going to, to people who share the group', async () => {
    const { h, ana, ben, cat } = await setup();
    const park = await h.group(ana, { name: 'Bernal Dog Owners' });
    await h.join(ben, park);
    const later = await event(h, ana, park, { name: 'Later', startsAt: '2026-07-01T17:00:00.000Z', endsAt: '2026-07-01T19:00:00.000Z' });
    const sooner = await event(h, ana, park, { name: 'Sooner' });
    const hiddenList = await event(h, ana, park, { name: 'No list', showAttendees: false });
    const past = await event(h, ana, park, { name: 'Past', startsAt: '2026-05-01T17:00:00.000Z', endsAt: '2026-05-01T19:00:00.000Z' });
    const cancelled = await event(h, ana, park, { name: 'Called off' });
    const maybe = await event(h, ana, park, { name: 'Maybe' });
    for (const uri of [later, sooner, hiddenList, past, cancelled]) await going(h, ben, uri);
    expect((await h.request('POST', '/api/events/rsvp', { token: ben.token, body: { eventUri: maybe, status: 'interested' } })).status).toBe(200);
    expect((await h.request('DELETE', '/api/events', { token: ana.token, query: { uri: cancelled } })).status).toBe(200);

    const fellow = await profile(h, ana, ben.did);
    expect(fellow.body.events.map((e) => e.name)).toEqual(['Sooner', 'Later']);
    expect(fellow.body.events[0]).toMatchObject({ uri: sooner, groupDid: park, groupName: 'Bernal Dog Owners' });
    // A group's events are for its members, public group or not.
    expect((await profile(h, cat, ben.did)).body.events).toEqual([]);
    // Ben sees his own.
    expect((await profile(h, ben, ben.did)).body.events.map((e) => e.uri)).toEqual([sooner, later]);
  });

  test('link the member page the site says the directory lists, and nothing for anyone else', async () => {
    const { h, ana, ben, cat } = await setup();
    // Without a member directory (as in the other tests) nobody has a member page.
    expect((await profile(h, ben, ana.did)).body.memberPage).toBeNull();

    // The site answers for listed members only; Cat keeps her profile private, so it gives nothing for her.
    const asked: string[] = [];
    h.deps.directory.memberPage = (did) => {
      asked.push(did);
      return did === ana.did ? '/members/ana' : null;
    };
    expect((await profile(h, ben, ana.handle)).body.memberPage).toBe('/members/ana');
    expect((await profile(h, ana, ana.did)).body.memberPage).toBe('/members/ana');
    expect((await profile(h, ben, cat.did)).body.memberPage).toBeNull();
    // Asked by DID, whichever way the profile was named.
    expect(asked).toEqual([ana.did, ana.did, cat.did]);
  });

  test('show no events from a private group, even to a fellow member', async () => {
    const { h, ana, ben } = await setup();
    const secret = await h.group(ana, { visibility: 'private', joinPolicy: 'approval', listed: false });
    await h.join(ben, secret, ana);
    await going(h, ben, await event(h, ana, secret));
    expect((await profile(h, ana, ben.did)).body).toMatchObject({ groups: [], events: [], posts: [] });
  });
});

describe('people search', () => {
  test('finds the community’s members by handle or name, never one the site keeps out of search', async () => {
    const h = await createHarness();
    const ana = await h.user('ana');
    const anabel = await h.user('anabel');
    const ben = await h.user('ben');
    const { id, homeGroupDid } = await h.community('park', { owner: ben });
    for (const u of [ana, anabel]) await h.request('POST', `/api/groups/${homeGroupDid}/join`, { token: u.token, community: id });
    const found = async () => ((await h.request('GET', '/api/users/search', { token: ben.token, community: id, query: { q: 'an' } })).body.users as { did: string }[]).map((u) => u.did);
    expect(await found()).toEqual(expect.arrayContaining([ana.did, anabel.did]));
    expect(await found()).not.toContain(ben.did);
    h.hiddenFromSearch.add(anabel.did);
    expect(await found()).not.toContain(anabel.did);
    // Still shown where they take part.
    expect((await h.request('GET', `/api/users/${anabel.did}/profile`, { token: ben.token, community: id })).status).toBe(200);
  });

  test('a private community’s members are found only by its members', async () => {
    const h = await createHarness();
    const runner = await h.user('runner');
    const amal = await h.user('amal');
    const stranger = await h.user('stranger');
    const { id, homeGroupDid } = await h.community('refuge', { owner: runner, joinPolicy: 'invite' });
    expect((await h.request('PATCH', `/api/groups/${homeGroupDid}`, { token: runner.token, community: id, body: { visibility: 'private', listed: false } })).status).toBe(200);
    await h.join(amal, homeGroupDid!, runner);
    const found = async (who: typeof stranger) =>
      ((await h.request('GET', '/api/users/search', { token: who.token, community: id, query: { q: 'r' } })).body.users as { did: string }[]).map((u) => u.did);
    expect(await found(stranger)).toEqual([]);
    expect(await found(amal)).toEqual([runner.did]);
  });
});
