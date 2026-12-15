/** Tests for group search, settings, joining, invites, member roles and role editing. */

import { describe, expect, test } from 'bun:test';
import { NSID, SELF } from '@dogpark/shared';
import { createHarness, type Harness, type TestUser } from '../testing/harness.ts';

async function setup() {
  const h = await createHarness();
  const owner = await h.user('owner');
  const member = await h.user('member');
  const outsider = await h.user('outsider');
  return { h, owner, member, outsider };
}

const role = (name: string, powers: string[], canAssign: string[] = []) => ({ name, color: 'green', powers, canAssign });

async function giveRole(h: Harness, admin: TestUser, groupDid: string, user: TestUser, roles: string[]) {
  const res = await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: admin.token, body: { memberDid: user.did, roles } });
  expect(res.status).toBe(200);
}

describe('group search', () => {
  test('ranks name matches above description matches and hides unlisted groups', async () => {
    const { h, owner, member } = await setup();
    await h.group(owner, { name: 'Corgi Walkers of Oakland', description: 'Short legs, long walks' });
    await h.group(owner, { name: 'Bay Area Dog Walkers', description: 'Every corgi welcome' });
    await h.group(owner, { name: 'Corgi', description: 'Exactly corgis' });
    await h.group(owner, { name: 'Secret Corgi Club', listed: false });
    const res = await h.request('GET', '/api/groups/search', { token: member.token, query: { q: 'corgi' } });
    expect(res.status).toBe(200);
    expect(res.body.groups.map((g: { name: string }) => g.name)).toEqual(['Corgi', 'Corgi Walkers of Oakland', 'Bay Area Dog Walkers']);
    const multi = await h.request('GET', '/api/groups/search', { token: member.token, query: { q: 'corgi oak' } });
    expect(multi.body.groups.map((g: { name: string }) => g.name)).toEqual(['Corgi Walkers of Oakland']);
    const limited = await h.request('GET', '/api/groups/search', { token: member.token, query: { q: 'corgi', limit: '1' } });
    expect(limited.body.groups).toHaveLength(1);
    expect((await h.request('GET', '/api/groups/search', { token: member.token, query: { limit: '500' } })).status).toBe(400);
  });

  test('check-address answers availability', async () => {
    const { h, owner } = await setup();
    await h.group(owner, { address: 'corgis' });
    expect((await h.request('GET', '/api/groups/check-address', { token: owner.token, query: { address: 'corgis' } })).body.available).toBe(false);
    expect((await h.request('GET', '/api/groups/check-address', { token: owner.token, query: { address: 'beagles' } })).body).toEqual({ available: true, handle: 'beagles.groups.dogpark.space' });
    expect((await h.request('GET', '/api/groups/check-address', { token: owner.token, query: { address: 'Bad Name' } })).status).toBe(400);
  });
});

describe('creating and managing a group', () => {
  test('the founder is an admin with every power', async () => {
    const { h, owner } = await setup();
    const did = await h.group(owner);
    const preview = await h.request('GET', `/api/groups/${did}`, { token: owner.token });
    expect(preview.body.viewer).toEqual({ canDelete: true, inCommunity: 'own', status: 'member', roles: ['member', 'admin'], powers: ['manageGroup', 'manageMembers', 'moderate', 'manageChannels', 'manageEvents'] });
    expect(h.index.getRole(did, 'dogpark-app')?.isBot).toBe(true);
  });

  test('a private unlisted group is not found by outsiders', async () => {
    const { h, owner, outsider } = await setup();
    const did = await h.group(owner, { visibility: 'private', listed: false, joinPolicy: 'approval' });
    expect((await h.request('GET', `/api/groups/${did}`, { token: outsider.token })).status).toBe(404);
    // By its handle neither, which is what a link to the group carries.
    const handle = h.index.getGroup(did)!.handle;
    expect((await h.request('GET', `/api/groups/${handle}`, { token: outsider.token })).status).toBe(404);
    expect((await h.request('GET', `/api/groups/${handle}`, { token: owner.token })).body.group.did).toBe(did);
  });

  test('a group is found by its handle, listed or not, by whoever may see it', async () => {
    const { h, owner, outsider } = await setup();
    const did = await h.group(owner, { visibility: 'public', listed: false });
    const handle = h.index.getGroup(did)!.handle;
    // Search leaves an unlisted group out, so a link by handle is the only way to it.
    expect((await h.request('GET', '/api/groups/search', { token: outsider.token, query: { q: 'Bernal' } })).body.groups).toEqual([]);
    const byHandle = await h.request('GET', `/api/groups/${handle.toUpperCase()}`, { token: outsider.token });
    expect(byHandle.status).toBe(200);
    expect(byHandle.body).toMatchObject({ group: { did, handle }, viewer: { status: 'none' } });
    expect((await h.request('GET', '/api/groups/nobody-here.groups.test', { token: outsider.token })).status).toBe(404);
    // The other group routes take a DID only.
    expect((await h.request('POST', `/api/groups/${handle}/join`, { token: outsider.token, body: {} })).status).toBe(404);
  });

  test('the member count is the people, not the app’s service account', async () => {
    const { h, owner, outsider } = await setup();
    const did = await h.group(owner);
    // The service account holds the bot role in every group so the reconciler can read its spaces.
    expect(h.index.listMembers(did).length).toBe(2);
    expect(h.index.getGroup(did)!.memberCount).toBe(1);
    await h.join(outsider, did);
    expect(h.index.getGroup(did)!.memberCount).toBe(2);
    expect((await h.request('GET', `/api/groups/${did}`, { token: outsider.token })).body.group.memberCount).toBe(2);
    await h.request('POST', `/api/groups/${did}/leave`, { token: outsider.token, body: {} });
    expect(h.index.getGroup(did)!.memberCount).toBe(1);
  });

  test('only holders of manageGroup can change settings or delete', async () => {
    const { h, owner, member } = await setup();
    const did = await h.group(owner);
    await h.join(member, did);
    expect((await h.request('PATCH', `/api/groups/${did}`, { token: member.token, body: { name: 'Mine now' } })).status).toBe(403);
    expect((await h.request('DELETE', `/api/groups/${did}`, { token: member.token })).status).toBe(403);
    const ok = await h.request('PATCH', `/api/groups/${did}`, { token: owner.token, body: { name: 'Renamed', listed: false } });
    expect(ok.status).toBe(200);
    expect(h.index.getGroup(did)).toMatchObject({ name: 'Renamed', listed: false, area: '' });
    expect((await h.request('DELETE', `/api/groups/${did}`, { token: owner.token })).status).toBe(200);
    expect(h.index.getGroup(did)).toBeUndefined();
  });

  test('the area goes into the group row and the settings record, and null removes it', async () => {
    const { h, owner } = await setup();
    const did = await h.group(owner);
    const settings = async () => {
      for await (const rec of h.gateway.readSpace({ authority: did, type: NSID.boardSpace, skey: SELF })) {
        if (rec.ref.collection === NSID.settings && rec.ref.repo === did) return rec.value as Record<string, unknown>;
      }
      return undefined;
    };
    expect((await settings())?.area).toBeUndefined();
    // More precision than a metre is dropped, and the radius is whole metres.
    const ok = await h.request('PATCH', `/api/groups/${did}`, { token: owner.token, body: { area: { center: { latitude: 37.7612345, longitude: -122.4198765 }, radiusMeters: 8046.72, unit: 'mi' } } });
    expect(ok.status).toBe(200);
    const area = { center: { latitude: 37.76123, longitude: -122.41988 }, radiusMeters: 8047, unit: 'mi' };
    expect(JSON.parse(h.index.getGroup(did)!.area)).toEqual(area);
    expect((await settings())?.area).toEqual({ latitude: '37.76123', longitude: '-122.41988', radiusMeters: 8047, unit: 'mi' });

    for (const bad of [{ center: { latitude: 91, longitude: 0 }, radiusMeters: 5000, unit: 'km' }, { center: area.center, radiusMeters: 10, unit: 'km' }, { center: area.center, radiusMeters: 5000, unit: 'ft' }, 'here']) {
      const res = await h.request('PATCH', `/api/groups/${did}`, { token: owner.token, body: { area: bad } });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('InvalidRequest');
    }
    expect(JSON.parse(h.index.getGroup(did)!.area)).toEqual(area);
    // Other changes leave the area as it was.
    expect((await h.request('PATCH', `/api/groups/${did}`, { token: owner.token, body: { listed: false } })).status).toBe(200);
    expect((await settings())?.area).toBeDefined();

    expect((await h.request('PATCH', `/api/groups/${did}`, { token: owner.token, body: { area: null } })).status).toBe(200);
    expect(h.index.getGroup(did)!.area).toBe('');
    expect((await settings())?.area).toBeUndefined();
  });

  test('deleting a group deletes every file uploaded to it, and nothing else', async () => {
    const { h, owner, member } = await setup();
    const did = await h.group(owner);
    const other = await h.group(owner, { name: 'Another park' });
    await h.join(member, did);
    const posted = await h.media.upload({ ownerDid: member.did, scope: { kind: 'group', id: did } });
    const neverPosted = await h.media.upload({ ownerDid: owner.did, scope: { kind: 'group', id: did } });
    const inOtherGroup = await h.media.upload({ ownerDid: owner.did, scope: { kind: 'group', id: other } });
    const avatar = await h.media.upload({ ownerDid: member.did, scope: { kind: 'profile', id: '' } });
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid: did, text: '', mediaIds: [posted] } })).status).toBe(200);

    expect((await h.request('DELETE', `/api/groups/${did}`, { token: owner.token })).status).toBe(200);
    expect(h.index.getMedia(posted)).toBeUndefined();
    expect(h.index.getMedia(neverPosted)).toBeUndefined();
    expect(h.index.getMedia(inOtherGroup)).toBeDefined();
    expect(h.index.getMedia(avatar)).toBeDefined();
  });
});

describe('joining', () => {
  test('approval groups queue a request, notify member managers, and admit on approval', async () => {
    const { h, owner, member, outsider } = await setup();
    const did = await h.group(owner, { joinPolicy: 'approval' });
    const join = await h.request('POST', `/api/groups/${did}/join`, { token: member.token, body: { message: 'I have a beagle' } });
    expect(join.body).toEqual({ status: 'pending' });
    expect(h.index.notifications.filter((n) => n.kind === 'joinRequest').map((n) => n.recipientDid)).toEqual([owner.did]);
    expect((await h.request('GET', `/api/groups/${did}`, { token: member.token })).body.viewer.status).toBe('pending');

    expect((await h.request('GET', `/api/groups/${did}/join-requests`, { token: outsider.token })).status).toBe(403);
    const list = await h.request('GET', `/api/groups/${did}/join-requests`, { token: owner.token });
    expect(list.body.requests).toEqual([{ member: expect.objectContaining({ did: member.did }), message: 'I have a beagle', createdAt: h.clock.now }]);
    const forbidden = await h.request('POST', `/api/groups/${did}/join-requests/decide`, { token: outsider.token, body: { memberDid: member.did, approve: true } });
    expect(forbidden.status).toBe(403);
    const decide = await h.request('POST', `/api/groups/${did}/join-requests/decide`, { token: owner.token, body: { memberDid: member.did, approve: true } });
    expect(decide.status).toBe(200);
    expect(h.index.getMembership(did, member.did)).toBeDefined();
    expect(h.index.getJoinRequest(did, member.did)).toBeUndefined();
    expect(h.index.notifications.some((n) => n.kind === 'joinApproved' && n.recipientDid === member.did)).toBe(true);
    expect((await h.request('POST', `/api/groups/${did}/join`, { token: member.token, body: {} })).status).toBe(409);
  });

  test('nobody is approved into a group they never asked to join', async () => {
    const { h, owner, outsider } = await setup();
    const did = await h.group(owner, { joinPolicy: 'approval' });
    const decide = await h.request('POST', `/api/groups/${did}/join-requests/decide`, { token: owner.token, body: { memberDid: outsider.did, approve: true } });
    expect(decide.status).toBe(404);
    expect(h.index.getMembership(did, outsider.did)).toBeUndefined();
    expect(h.index.notifications.some((n) => n.kind === 'joinApproved')).toBe(false);
  });

  test('invite-only groups refuse requests but accept invitees', async () => {
    const { h, owner, member } = await setup();
    const did = await h.group(owner, { joinPolicy: 'invite' });
    expect((await h.request('POST', `/api/groups/${did}/join`, { token: member.token, body: {} })).status).toBe(403);
    expect((await h.request('POST', `/api/groups/${did}/invites`, { token: member.token, body: { did: owner.did } })).status).toBe(403);
    await h.request('POST', `/api/groups/${did}/invites`, { token: owner.token, body: { did: member.did, message: 'Come walk' } });
    expect(h.index.notifications.some((n) => n.kind === 'invite' && n.recipientDid === member.did)).toBe(true);
    expect((await h.request('GET', `/api/groups/${did}`, { token: member.token })).body.viewer.status).toBe('invited');
    const accept = await h.request('POST', '/api/invites/respond', { token: member.token, body: { groupDid: did, accept: true } });
    expect(accept.body).toEqual({ status: 'admitted' });
    expect(h.index.getInvite(did, member.did)).toBeUndefined();
  });

  test('leaving, and the last admin cannot leave', async () => {
    const { h, owner, member } = await setup();
    const did = await h.group(owner);
    await h.join(member, did);
    expect((await h.request('POST', `/api/groups/${did}/leave`, { token: member.token })).status).toBe(200);
    expect(h.index.getMembership(did, member.did)).toBeUndefined();
    expect((await h.request('POST', `/api/groups/${did}/leave`, { token: owner.token })).status).toBe(409);
  });
});

describe('roles and members', () => {
  test('role edits are limited to powers the editor holds', async () => {
    const { h, owner, member } = await setup();
    const did = await h.group(owner);
    await h.join(member, did);
    // Without manageGroup nothing can be edited.
    expect((await h.request('PUT', `/api/groups/${did}/roles`, { token: member.token, body: role('Rangers', ['moderate']) })).status).toBe(403);

    // A role that manages the group but holds nothing else.
    const steward = await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: role('Steward', ['manageGroup']) });
    expect(steward.body).toEqual({ roleId: 'steward' });
    await giveRole(h, owner, did, member, ['steward']);

    const tooMuch = await h.request('PUT', `/api/groups/${did}/roles`, { token: member.token, body: role('Rangers', ['moderate']) });
    expect(tooMuch.status).toBe(403);
    const fine = await h.request('PUT', `/api/groups/${did}/roles`, { token: member.token, body: role('Greeters', ['manageGroup']) });
    expect(fine.status).toBe(200);
    // `manageGroup` carries `authManageAdmin`, which the group host treats as including member management.
    expect(JSON.parse(h.index.getRole(did, 'greeters')!.powers)).toEqual(['manageGroup', 'manageMembers']);
    expect(h.index.getRole(did, 'greeters')!.color).toBe('green');
    // Admin's powers never change; the bot role is off limits.
    expect((await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: { ...role('Dog Park', []), roleId: 'dogpark-app' } })).status).toBe(403);
    expect((await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: role('Steward', []) })).status).toBe(409);
    expect((await h.request('DELETE', `/api/groups/${did}/roles`, { token: owner.token, query: { roleId: 'member' } })).status).toBe(403);
    expect((await h.request('DELETE', `/api/groups/${did}/roles`, { token: owner.token, query: { roleId: 'greeters' } })).status).toBe(200);
  });

  test('assigning roles follows canAssign, and members are told', async () => {
    const { h, owner, member, outsider } = await setup();
    const did = await h.group(owner);
    await h.join(member, did);
    await h.join(outsider, did);
    expect((await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: role('Greeter', ['manageMembers'], ['walker']) })).status).toBe(400);
    expect((await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: role('Walker', []) })).status).toBe(200);
    expect((await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: role('Greeter', ['manageMembers'], ['walker']) })).status).toBe(200);
    await giveRole(h, owner, did, member, ['greeter']);
    expect(h.index.notifications.some((n) => n.kind === 'roleChanged' && n.recipientDid === member.did)).toBe(true);

    // The greeter may hand out `walker`, not `admin`.
    const walker = await h.request('PUT', `/api/groups/${did}/members/roles`, { token: member.token, body: { memberDid: outsider.did, roles: ['walker'] } });
    expect(walker.status).toBe(200);
    expect(JSON.parse(h.index.getMembership(did, outsider.did)!.roles).sort()).toEqual(['member', 'walker']);
    const admin = await h.request('PUT', `/api/groups/${did}/members/roles`, { token: member.token, body: { memberDid: outsider.did, roles: ['admin'] } });
    expect(admin.status).toBe(403);
    const bot = await h.request('PUT', `/api/groups/${did}/members/roles`, { token: owner.token, body: { memberDid: outsider.did, roles: ['dogpark-app'] } });
    expect(bot.status).toBe(403);
  });

  test('removing members: managers may, not against admins, never the bot', async () => {
    const { h, owner, member, outsider } = await setup();
    const did = await h.group(owner);
    await h.join(member, did);
    await h.join(outsider, did);
    expect((await h.request('DELETE', `/api/groups/${did}/members`, { token: member.token, query: { memberDid: outsider.did } })).status).toBe(403);
    await h.request('PUT', `/api/groups/${did}/roles`, { token: owner.token, body: role('Mod', ['moderate']) });
    await giveRole(h, owner, did, member, ['mod']);
    expect((await h.request('DELETE', `/api/groups/${did}/members`, { token: member.token, query: { memberDid: owner.did } })).status).toBe(403);
    expect((await h.request('DELETE', `/api/groups/${did}/members`, { token: owner.token, query: { memberDid: h.gateway.serviceDid } })).status).toBe(403);
    expect((await h.request('DELETE', `/api/groups/${did}/members`, { token: member.token, query: { memberDid: outsider.did } })).status).toBe(200);
    expect(h.index.getMembership(did, outsider.did)).toBeUndefined();
  });
});

describe('member lists', () => {
  type Page = { members: { user: { did: string; displayName: string } }[]; next: string | null };

  test('pages in one order, admins first, and skip or repeat no one while people join and leave', async () => {
    const h = await createHarness();
    const zoe = await h.user('zoe');
    const groupDid = await h.group(zoe, { joinPolicy: 'open' });
    const people = new Map<string, TestUser>();
    for (const name of ['ann', 'bea', 'cal', 'dee', 'eli', 'fay', 'gus', 'hal']) {
      const user = await h.user(name);
      await h.join(user, groupDid);
      people.set(name, user);
    }
    const ann = people.get('ann')!;
    const page = (after?: string) =>
      h.request<Page>('GET', `/api/groups/${groupDid}/members`, { token: ann.token, query: { limit: '3', ...(after ? { after } : {}) } });
    const names = (p: Page) => p.members.map((m) => m.user.displayName);

    const first = await page();
    // The admin first, whatever their name; then everyone else by name.
    expect(names(first.body)).toEqual(['zoe', 'ann', 'bea']);
    const seen = [...names(first.body)];
    // Before the next page: one joins who sorts before it, one who sorts after, and its anchor leaves.
    for (const name of ['aaron', 'ivy']) {
      const user = await h.user(name);
      await h.join(user, groupDid);
    }
    expect((await h.request('POST', `/api/groups/${groupDid}/leave`, { token: people.get('bea')!.token })).status).toBe(200);
    expect((await page(first.body.next!)).status).toBe(409);
    // The client then continues after the row before the one that left.
    let next: string | null = people.get('ann')!.did;
    while (next) {
      const res = await page(next);
      expect(res.status).toBe(200);
      seen.push(...names(res.body));
      next = res.body.next;
    }
    expect(seen).toEqual(['zoe', 'ann', 'bea', 'cal', 'dee', 'eli', 'fay', 'gus', 'hal', 'ivy']);

    // Search by name or handle, in the same order.
    const found = await h.request<Page>('GET', `/api/groups/${groupDid}/members`, { token: ann.token, query: { q: '@Ca' } });
    expect(names(found.body)).toEqual(['cal']);
  });

  test('a hidden group’s members are found through no search, nor left out of one', async () => {
    const { h, owner, member, outsider } = await setup();
    const secret = await h.group(owner, { visibility: 'private', listed: false, joinPolicy: 'invite' });
    await h.join(member, secret, owner);
    const asOutsider = (path: string, query: Record<string, string>) => h.request('GET', path, { token: outsider.token, query });
    expect((await asOutsider(`/api/groups/${secret}/members`, {})).body.members).toEqual([]);
    expect((await asOutsider(`/api/groups/${secret}/members`, { q: 'member' })).body.members).toEqual([]);
    expect((await asOutsider('/api/users/search', { q: 'member', groupDid: secret })).body.users).toEqual([]);
    // Leaving the group's members out of a search would name them by their absence.
    const plain = (await asOutsider('/api/users/search', { q: 'member' })).body.users;
    expect(plain.map((u: { did: string }) => u.did)).toContain(member.did);
    expect((await asOutsider('/api/users/search', { q: 'member', notMemberOf: secret })).body.users).toEqual(plain);
    // Its own admin, inviting, does get them left out.
    const inviting = await h.request('GET', '/api/users/search', { token: owner.token, query: { q: 'member', notMemberOf: secret } });
    expect(inviting.body.users.map((u: { did: string }) => u.did)).not.toContain(member.did);
  });
});
