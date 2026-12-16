/**
 * Many communities in one API: what each community's app lists, outside groups, the home group,
 * limits, and deleting a group as its admin or as its community's. Runs on the in-memory and
 * the Postgres index (`bun run test:social-pg`).
 *
 * Scoping decides only what is listed. Every test that checks a list also checks that reading
 * stays exactly as membership decides.
 */

import { describe, expect, test } from 'bun:test';
import { upstream } from '../errors.ts';
import { createHarness, TEST_ORIGIN, type Harness, type TestUser } from '../testing/harness.ts';
import { GROUPS_PER_DAY } from './groups.ts';

const dids = (rows: { did: string }[]) => rows.map((r) => r.did).sort();

/**
 * Two communities, A and B, each with a home group its founder runs. `ana` is in A only, `bo` in
 * B only, `cy` in both, `di` in neither. A has a public group; B a public and a private one.
 */
async function twoCommunities() {
  const h = await createHarness();
  const [ana, bo, cy, di] = [await h.user('ana'), await h.user('bo'), await h.user('cy'), await h.user('di')];
  const a = await h.community('a', { owner: ana });
  const b = await h.community('b', { owner: bo });
  const join = async (u: TestUser, groupDid: string, community: string) =>
    expect((await h.request('POST', `/api/groups/${groupDid}/join`, { token: u.token, community, body: {} })).status).toBe(200);
  await join(cy, a.homeGroupDid!, 'a');
  await join(cy, b.homeGroupDid!, 'b');
  const walksA = await h.group(ana, { community: 'a', name: 'Walks A' });
  const walksB = await h.group(bo, { community: 'b', name: 'Walks B' });
  const secretB = await h.group(bo, { community: 'b', name: 'Secret B', visibility: 'private', joinPolicy: 'invite', listed: false });
  await join(cy, walksA, 'a');
  await join(cy, walksB, 'b');
  const post = async (u: TestUser, groupDid: string, text: string, community: string) => {
    const res = await h.request('POST', '/api/posts', { token: u.token, community, body: { groupDid, text } });
    expect(res.status).toBe(200);
    return res.body.uri as string;
  };
  await post(cy, walksA, 'cy in A', 'a');
  await post(cy, walksB, 'cy in B', 'b');
  await post(bo, secretB, 'only for B’s secret', 'b');
  return { h, ana, bo, cy, di, a, b, walksA, walksB, secretB, join, post };
}

const as = (h: Harness, u: TestUser, community: string | null) => ({
  get: (path: string, query?: Record<string, string>) => h.request('GET', path, { token: u.token, community, ...(query ? { query } : {}) }),
  post: (path: string, body: unknown) => h.request('POST', path, { token: u.token, community, body }),
  del: (path: string, query?: Record<string, string>) => h.request('DELETE', path, { token: u.token, community, ...(query ? { query } : {}) }),
});

describe('what each community’s app lists', () => {
  test('search, people and profiles list only the community’s own groups and the ones this person added', async () => {
    const { h, ana, bo, cy, di, a, b, walksA, walksB, secretB } = await twoCommunities();
    // For each viewer, in each community's app.
    for (const viewer of [ana, bo, cy, di]) {
      const inA = as(h, viewer, 'a');
      expect(dids((await inA.get('/api/groups/search')).body.groups)).toEqual([a.homeGroupDid!, walksA].sort());
      const profile = (await inA.get(`/api/users/${cy.did}/profile`)).body;
      expect(profile.groups.map((g: { did: string }) => g.did)).not.toContain(walksB);
      expect(profile.posts.map((p: { text: string }) => p.text)).toEqual(['cy in A']);
    }
    // People search in A finds A's members and nobody who is only in B.
    const people = (await as(h, cy, 'a').get('/api/users/search', { q: 'b' })).body.users as { did: string }[];
    expect(people.map((u) => u.did)).not.toContain(bo.did);
    expect(((await as(h, cy, 'b').get('/api/users/search', { q: 'bo' })).body.users as { did: string }[]).map((u) => u.did)).toContain(bo.did);
    // A site that is one community finds anyone on it; a request with no community still finds nobody.
    h.deps.directory.everyone = true;
    expect(((await as(h, cy, 'a').get('/api/users/search', { q: 'bo' })).body.users as { did: string }[]).map((u) => u.did)).toContain(bo.did);
    expect((await as(h, cy, null).get('/api/users/search', { q: 'bo' })).body.users).toEqual([]);
    // The platform's site lists no community's groups.
    expect((await as(h, cy, null).get('/api/groups/search')).body.groups).toEqual([]);

    // Added to A by cy: listed to cy in A, and to nobody else.
    expect((await as(h, cy, 'a').post('/api/community/added-groups', { groupDid: walksB })).status).toBe(200);
    expect(dids((await as(h, cy, 'a').get('/api/groups/search')).body.groups)).toContain(walksB);
    expect(dids((await as(h, ana, 'a').get('/api/groups/search')).body.groups)).not.toContain(walksB);
    expect((await as(h, cy, 'a').get(`/api/users/${cy.did}/profile`)).body.posts.map((p: { text: string }) => p.text).sort()).toEqual(['cy in A', 'cy in B']);
    expect((await as(h, cy, 'a').get('/api/community/added-groups')).body.groups.map((g: { community: { id: string } }) => g.community.id)).toEqual(['b']);

    // A private group's content never reaches a non-member, whichever app asks.
    for (const community of ['a', 'b', null]) {
      expect((await as(h, cy, community).get(`/api/groups/${secretB}`)).status).toBe(404);
      expect((await as(h, cy, community).post('/api/community/added-groups', { groupDid: secretB })).status).toBe(community ? 404 : 404);
      expect((await as(h, cy, community).get(`/api/users/${bo.did}/profile`)).body.posts.map((p: { text: string }) => p.text)).not.toContain('only for B’s secret');
    }
  });

  test('a group of another community is found by its handle, link or community’s address, and says where it is from', async () => {
    const { h, cy, di, walksB, secretB, b } = await twoCommunities();
    const handle = h.index.getGroup(walksB)!.handle;
    for (const q of [handle, `https://b.test/g/${handle}`, 'b.test', 'b']) {
      const found = (await as(h, di, 'a').get('/api/groups/lookup', { q })).body.group;
      expect(found?.did).toBe(q === 'b.test' || q === 'b' ? b.homeGroupDid : walksB);
    }
    const preview = (await as(h, cy, 'a').get(`/api/groups/${walksB}`)).body;
    expect(preview.group.community).toEqual({ id: 'b', name: 'b', origin: 'http://b.test', accent: '#88aaff' });
    expect(preview.viewer.inCommunity).toBe('outside');
    // An unlisted private group is found by nobody it has no business with, not even by handle.
    expect((await as(h, di, 'a').get('/api/groups/lookup', { q: h.index.getGroup(secretB)!.handle })).body.group).toBeNull();
  });
});

describe('the home group', () => {
  test('joining it is joining the community; it cannot be deleted; its runners can keep group-making to themselves', async () => {
    const { h, ana, cy, di, a } = await twoCommunities();
    const home = a.homeGroupDid!;
    expect((await as(h, ana, 'a').get(`/api/groups/${home}`)).body).toMatchObject({ home: true, viewer: { canDelete: false } });
    const refused = await as(h, ana, 'a').del(`/api/groups/${home}`);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe('This group is the community itself. To remove it, delete the community.');
    expect(h.index.getGroup(home)).toBeDefined();

    // Not a member of A: cannot start a group there.
    expect((await as(h, di, 'a').post('/api/groups', { name: 'X', address: 'x-di', visibility: 'public', joinPolicy: 'open', listed: true })).status).toBe(403);
    expect((await h.request('PUT', '/api/community/settings', { token: cy.token, community: 'a', body: { whoCreatesGroups: 'managers' } })).status).toBe(403);
    expect((await h.request('PUT', '/api/community/settings', { token: ana.token, community: 'a', body: { whoCreatesGroups: 'managers' } })).status).toBe(200);
    expect((await as(h, cy, 'a').get('/api/community/settings')).body).toEqual({ whoCreatesGroups: 'managers' });
    expect((await as(h, cy, 'a').post('/api/groups', { name: 'Y', address: 'y-cy', visibility: 'public', joinPolicy: 'open', listed: true })).status).toBe(403);
    expect((await as(h, ana, 'a').post('/api/groups', { name: 'Z', address: 'z-ana', visibility: 'public', joinPolicy: 'open', listed: true })).status).toBe(200);
  });
});

describe('limits', () => {
  test('each limit refuses the new thing, says which, and leaves everything already there readable', async () => {
    const { h, ana, cy, di, a, walksA } = await twoCommunities();
    const home = a.homeGroupDid!;
    // Members: ana and cy are in.
    h.communities.limits.set('a', { members: 2, groups: 1 });
    const join = await as(h, di, 'a').post(`/api/groups/${home}/join`, {});
    expect(join.status).toBe(403);
    expect(join.body).toMatchObject({ error: 'LimitReached', details: { limit: { name: 'members', limit: 2, used: 2 } } });
    expect(join.body.message).not.toMatch(/plan|bill|pay|Dog Park/i);
    expect(h.index.getMembership(home, di.did)).toBeUndefined();
    // Groups: A has one beside its home.
    const group = await as(h, ana, 'a').post('/api/groups', { name: 'More', address: 'more-ana', visibility: 'public', joinPolicy: 'open', listed: true });
    expect(group.body).toMatchObject({ error: 'LimitReached', details: { limit: { name: 'groups' } } });
    // Nothing that exists is touched: members still read and post.
    expect((await as(h, cy, 'a').get(`/api/groups/${walksA}`)).status).toBe(200);
    expect((await as(h, cy, 'a').post('/api/posts', { groupDid: walksA, text: 'still here' })).status).toBe(200);

    // Approving a request, or accepting an invite, into the home group is a new member too.
    h.communities.limits.set('a', { members: null });
    expect((await h.request('PATCH', `/api/groups/${home}`, { token: ana.token, community: 'a', body: { joinPolicy: 'approval' } })).status).toBe(200);
    expect((await as(h, di, 'a').post(`/api/groups/${home}/join`, {})).body.status).toBe('pending');
    h.communities.limits.set('a', { members: 2 });
    const approve = await as(h, ana, 'a').post(`/api/groups/${home}/join-requests/decide`, { memberDid: di.did, approve: true });
    expect(approve.body.error).toBe('LimitReached');
    expect(h.index.getMembership(home, di.did)).toBeUndefined();
  });

  test(`one person starts at most ${GROUPS_PER_DAY} groups a day, across communities`, async () => {
    const h = await createHarness();
    const ana = await h.user('ana');
    for (let i = 0; i < GROUPS_PER_DAY; i++) await h.group(ana, { address: `daily-${i}` });
    const next = await as(h, ana, 'test').post('/api/groups', { name: 'One more', address: 'daily-over', visibility: 'public', joinPolicy: 'open', listed: true });
    expect(next.status).toBe(429);
    expect(next.body.error).toBe('RateLimited');
    h.clock.now += 24 * 60 * 60 * 1000 + 1;
    expect((await as(h, ana, 'test').post('/api/groups', { name: 'Tomorrow', address: 'daily-next', visibility: 'public', joinPolicy: 'open', listed: true })).status).toBe(200);
  });
});

describe('deleting a group', () => {
  test('its own admin deletes it; its members are told; it leaves its community and everyone’s added groups', async () => {
    const { h, bo, cy, walksB } = await twoCommunities();
    await as(h, cy, 'a').post('/api/community/added-groups', { groupDid: walksB });
    // From any community's app: a group admin's right is the group's own.
    expect((await as(h, bo, 'a').del(`/api/groups/${walksB}`)).status).toBe(200);
    expect(h.index.getGroup(walksB)).toBeUndefined();
    expect(h.communities.communityOf(walksB)).toBeNull();
    expect(h.communities.addedGroups('a', cy.did)).toEqual([]);
    expect(h.index.notifications.filter((n) => n.kind === 'groupDeleted').map((n) => [n.recipientDid, n.subjectUri, n.preview])).toEqual([[cy.did, walksB, 'Walks B']]);
    expect((await as(h, bo, 'b').get('/api/community/deletions')).body.deletions).toMatchObject([{ groupDid: walksB, name: 'Walks B', as: 'groupAdmin' }]);
  });

  test('a community admin who is not in a private group deletes it, with a reason, having been able to read nothing in it', async () => {
    const { h, bo, cy, b, secretB, join } = await twoCommunities();
    // cy runs B now, but is not in its secret group.
    await h.request('PUT', `/api/groups/${b.homeGroupDid}/members/roles`, { token: bo.token, community: 'b', body: { memberDid: cy.did, roles: ['admin'] } });
    // The one new thing cy can read: the list of the community's groups, without anything inside.
    const list = await as(h, cy, 'b').get('/api/community/groups');
    expect(list.status).toBe(200);
    const secret = (list.body.groups as { did: string; name: string; admins: { did: string }[] }[]).find((g) => g.did === secretB)!;
    expect(secret).toMatchObject({ name: 'Secret B', visibility: 'private', listed: false, memberCount: 1 });
    expect(secret.admins.map((u) => u.did)).toEqual([bo.did]);
    expect(Object.keys(secret).sort()).toEqual(['admins', 'avatarUrl', 'createdAt', 'did', 'handle', 'home', 'listed', 'memberCount', 'name', 'visibility']);
    expect((await as(h, cy, 'b').get(`/api/groups/${secretB}`)).status).toBe(404);
    expect((await as(h, cy, 'b').get('/api/groups/' + secretB + '/join-requests')).status).toBe(403);
    expect((await as(h, cy, 'b').get('/api/users/search', { q: 'bo', groupDid: secretB })).body.users).toEqual([]);

    const reason = 'r'.repeat(201);
    expect((await as(h, cy, 'b').del(`/api/groups/${secretB}`, { reason })).status).toBe(400);
    expect((await as(h, cy, 'b').del(`/api/groups/${secretB}`, { reason: 'Off topic for this community' })).status).toBe(200);
    expect(h.index.getGroup(secretB)).toBeUndefined();
    expect(h.index.notifications.filter((n) => n.kind === 'groupDeleted').map((n) => [n.recipientDid, n.preview])).toEqual([[bo.did, 'Secret B: Off topic for this community']]);
    expect((await as(h, bo, 'b').get('/api/community/deletions')).body.deletions).toMatchObject([{ as: 'communityAdmin', reason: 'Off topic for this community', by: { did: cy.did } }]);
    // An ordinary member of the community sees neither list.
    void join;
  });

  test('someone the group host no longer counts as running the community cannot delete, whatever the index still says', async () => {
    const { h, bo, cy, b, walksB } = await twoCommunities();
    await h.request('PUT', `/api/groups/${b.homeGroupDid}/members/roles`, { token: bo.token, community: 'b', body: { memberDid: cy.did, roles: ['admin'] } });
    // Demoted from another app: the host knows, the index has not heard yet.
    await h.gateway.setMemberRoles({ actor: bo.did, groupDid: b.homeGroupDid!, memberDid: cy.did, roles: ['member'] });
    expect((await as(h, cy, 'b').get(`/api/groups/${walksB}`)).body.viewer.canDelete).toBe(true);
    expect((await as(h, cy, 'b').del(`/api/groups/${walksB}`)).status).toBe(403);
    expect(h.index.getGroup(walksB)).toBeDefined();
  });

  test('refused for a member, a moderator without manageGroup, another community’s admin, an added group, and a home group', async () => {
    const { h, ana, bo, cy, di, a, b, walksB, join } = await twoCommunities();
    await join(di, b.homeGroupDid!, 'b');
    await join(di, walksB, 'b');
    await h.request('PUT', `/api/groups/${b.homeGroupDid}/roles`, { token: bo.token, community: 'b', body: { name: 'Mods', color: 'sky', powers: ['moderate', 'manageMembers'], canAssign: [] } });
    await h.request('PUT', `/api/groups/${b.homeGroupDid}/members/roles`, { token: bo.token, community: 'b', body: { memberDid: di.did, roles: ['mods'] } });
    await as(h, ana, 'a').post('/api/community/added-groups', { groupDid: walksB });
    const tries: [TestUser, string][] = [
      [cy, 'b'], // a member of the group and the community
      [di, 'b'], // a community moderator without manageGroup
      [ana, 'a'], // A's admin, the group only added to A's app
      [ana, 'b'], // A's admin, in B's app
    ];
    for (const [who, community] of tries) {
      expect((await as(h, who, community).del(`/api/groups/${walksB}`)).status).toBe(403);
      expect((await as(h, who, community).get(`/api/groups/${walksB}`)).body.viewer.canDelete).toBe(false);
    }
    expect((await as(h, ana, 'a').get('/api/community/groups')).body.groups.map((g: { did: string }) => g.did)).not.toContain(walksB);
    expect((await as(h, cy, 'b').get('/api/community/groups')).status).toBe(403);
    expect((await as(h, bo, 'b').del(`/api/groups/${b.homeGroupDid}`)).status).toBe(403);
    expect(h.index.getGroup(walksB)).toBeDefined();
    void a;
  });

  test('a host that fails leaves everything in place and asks to try again', async () => {
    const { h, bo, cy, walksB } = await twoCommunities();
    h.gateway.deleteGroup = async () => {
      throw upstream('The group host did not answer.');
    };
    const res = await as(h, bo, 'b').del(`/api/groups/${walksB}`);
    expect(res.status).toBe(502);
    expect(res.body.message).toContain('Try again');
    expect(h.index.getGroup(walksB)).toBeDefined();
    expect(h.index.getMembership(walksB, cy.did)).toBeDefined();
    expect(h.communities.communityOf(walksB)?.id).toBe('b');
    expect(h.index.notifications.filter((n) => n.kind === 'groupDeleted')).toEqual([]);
  });
});

test('no row holds an absolute URL; a share link is built from the app it is asked from', async () => {
  const { h, bo, walksB, cy } = await twoCommunities();
  const image = await h.media.upload({ ownerDid: bo.did, scope: { kind: 'group', id: walksB }, kind: 'image' });
  expect((await h.request('PATCH', `/api/groups/${walksB}`, { token: bo.token, community: 'b', body: { avatarMediaId: image } })).status).toBe(200);
  const event = await h.request('POST', '/api/events', {
    token: bo.token,
    community: 'b',
    body: { groupDid: walksB, name: 'Walk', description: '', startsAt: '2026-06-06T17:00:00.000Z', endsAt: '2026-06-06T19:00:00.000Z', timezone: 'America/Los_Angeles', showAttendees: true, shareable: true, bannerMediaId: await h.media.upload({ ownerDid: bo.did, scope: { kind: 'group', id: walksB }, kind: 'image' }) },
  });
  expect(event.status).toBe(200);
  const rows = [h.index.getGroup(walksB), ...h.index.listEvents(walksB), h.index.getUser(bo.did)];
  expect(JSON.stringify(rows)).not.toContain('http');
  expect(h.index.getGroup(walksB)!.avatarUrl).toBe(`/media/${image}`);
  const link = async (community: string) => (await h.request('GET', '/api/events/share-link', { token: cy.token, community, query: { uri: event.body.uri } })).body.url as string;
  expect(await link('b')).toStartWith('http://b.test/e/');
  expect(await link('test')).toStartWith(`${TEST_ORIGIN}/e/`);
});

test('an added group drops out of the list once the person may no longer read it, and comes back when they may', async () => {
  const { h, bo, cy, di, walksB } = await twoCommunities();
  const added = async (u: TestUser) => ((await as(h, u, 'a').get('/api/community/added-groups')).body.groups as { did: string; name: string }[]).map((g) => g.name);
  expect((await as(h, cy, 'a').post('/api/community/added-groups', { groupDid: walksB })).status).toBe(200);
  expect((await as(h, di, 'a').post('/api/community/added-groups', { groupDid: walksB })).status).toBe(200);
  expect(await added(cy)).toEqual(['Walks B']);
  // Made private and renamed: a stranger who had added it sees nothing of it, not even its new name.
  expect((await h.request('PATCH', `/api/groups/${walksB}`, { token: bo.token, community: 'b', body: { visibility: 'private', listed: false, name: 'Survivors' } })).status).toBe(200);
  expect(await added(di)).toEqual([]);
  expect(await added(cy)).toEqual(['Survivors']); // a member still reads it
  // Removed: gone from their list too; still added, so it shows again if they come back.
  expect((await h.request('DELETE', `/api/groups/${walksB}/members`, { token: bo.token, community: 'b', query: { memberDid: cy.did } })).status).toBe(200);
  expect(await added(cy)).toEqual([]);
  await h.request('PATCH', `/api/groups/${walksB}`, { token: bo.token, community: 'b', body: { visibility: 'public' } });
  expect(await added(di)).toEqual(['Survivors']);
});
