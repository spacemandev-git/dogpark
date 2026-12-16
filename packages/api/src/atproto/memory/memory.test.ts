/** Tests that the memory gateway enforces what the real PDS and group host would. */

import { describe, expect, test } from 'bun:test';
import { NSID, SELF, type EventRecord } from '@dogpark/shared';
import { loadConfig } from '../../config.ts';
import { createMemoryLogger } from '../../logger.ts';
import { createSecrets } from '../../secrets.ts';
import { createMemoryIndex } from '../../testing/memory-index.ts';
import { createMemoryGateway, memoryDidFor } from './index.ts';
import { indexGroupState } from '../../domain/groups.ts';

function setup() {
  const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1' });
  const index = createMemoryIndex();
  const deps = { config, index, secrets: createSecrets(config.appSecret), log: createMemoryLogger(), now: () => 1_000 };
  const gateway = createMemoryGateway(deps);
  const admin = gateway.account('admin.test').did;
  const alice = gateway.account('alice.test').did;
  return { gateway, index, deps, admin, alice };
}

const settings = { $type: NSID.settings, visibility: 'public' as const, listed: true, updatedAt: '2026-01-01T00:00:00Z' };
const event: EventRecord = { $type: NSID.event, name: 'Walk', startsAt: '2026-01-01T00:00:00Z', timezone: 'UTC', showAttendees: true, shareable: false, createdAt: '2026-01-01T00:00:00Z' };

describe('memory gateway', () => {
  test('accounts: a stable DID per handle, and whatever DID the site vouches for', async () => {
    const { gateway } = setup();
    const account = gateway.account('@Alice.Test');
    expect(account).toEqual({ did: memoryDidFor('alice.test'), handle: 'alice.test' });
    expect(await gateway.resolveHandle('alice.test')).toBe(account.did);
    // A member from the site keeps the DID the site knows them by.
    await gateway.welcome({ did: 'did:plc:devaaaaaaaaaaaaaaaaaaaaa', handle: 'bob.dev.test' });
    expect(await gateway.handleOf('did:plc:devaaaaaaaaaaaaaaaaaaaaa')).toBe('bob.dev.test');
    await expect(gateway.welcome({ did: 'not-a-did', handle: 'x.test' })).rejects.toMatchObject({ code: 'InvalidRequest' });
  });

  test('group writes need the matching power; one membership per person', async () => {
    const { gateway, admin, alice } = setup();
    const group = await gateway.createGroup({ actor: admin, name: 'G', address: 'gee', description: '', joinPolicy: 'open', isPublic: true, settings });
    expect(group.members.map((m) => m.did)).toContain(gateway.serviceDid);
    await expect(gateway.createGroup({ actor: admin, name: 'G', address: 'gee', description: '', joinPolicy: 'open', isPublic: true, settings })).rejects.toMatchObject({ code: 'Conflict' });
    expect(await gateway.requestJoin({ actor: alice, groupDid: group.did })).toBe('admitted');
    await expect(gateway.requestJoin({ actor: alice, groupDid: group.did })).rejects.toMatchObject({ code: 'Conflict' });
    await expect(gateway.putEvent({ actor: alice, groupDid: group.did, rkey: 'e1', record: event })).rejects.toMatchObject({ code: 'Forbidden' });
    await expect(gateway.putSettings({ actor: alice, groupDid: group.did, record: settings })).rejects.toMatchObject({ code: 'Forbidden' });
    await expect(gateway.setMemberRoles({ actor: alice, groupDid: group.did, memberDid: alice, roles: ['admin'] })).rejects.toMatchObject({ code: 'Forbidden' });
    const written = await gateway.putEvent({ actor: admin, groupDid: group.did, rkey: 'e1', record: event });
    expect(written.uri).toBe(`at:space/${group.did}/${NSID.eventsSpace}/self/${group.did}/${NSID.event}/e1`);
  });

  test('members write only their own records, where they may read', async () => {
    const { gateway, admin, alice } = setup();
    const group = await gateway.createGroup({ actor: admin, name: 'G', address: 'gee', description: '', joinPolicy: 'open', isPublic: false, settings });
    const board = { authority: group.did, type: NSID.boardSpace, skey: SELF };
    await expect(gateway.putRecord({ actor: alice, space: board, collection: NSID.post, rkey: 'p1', record: {} })).rejects.toMatchObject({ code: 'Forbidden' });
    await gateway.requestJoin({ actor: alice, groupDid: group.did });
    const post = await gateway.putRecord({ actor: alice, space: board, collection: NSID.post, rkey: 'p1', record: { text: 'hi' } });
    await expect(gateway.putRecord({ actor: alice, space: board, collection: NSID.settings, rkey: 'self', record: {} })).rejects.toMatchObject({ code: 'Forbidden' });
    await expect(gateway.deleteRecord({ actor: admin, ref: { ...board, repo: alice, collection: NSID.post, rkey: 'p1' } })).rejects.toMatchObject({ code: 'Forbidden' });
    const channel = await gateway.createChannel({ actor: admin, groupDid: group.did, skey: 'c1', info: { $type: NSID.channelInfo, name: 'mods', createdAt: '' }, readRoles: ['admin'] });
    await expect(gateway.putRecord({ actor: alice, space: channel, collection: NSID.message, rkey: 'm1', record: {} })).rejects.toMatchObject({ code: 'Forbidden' });
    const records = [];
    for await (const record of gateway.readSpace(board)) records.push(record.uri);
    expect(records).toContain(post.uri);
  });

  test('approval and invite policies', async () => {
    const { gateway, admin, alice } = setup();
    const group = await gateway.createGroup({ actor: admin, name: 'G', address: 'gee', description: '', joinPolicy: 'approval', isPublic: false, settings });
    expect(await gateway.requestJoin({ actor: alice, groupDid: group.did, message: 'hi' })).toBe('pending');
    expect(await gateway.listJoinRequests({ actor: admin, groupDid: group.did })).toEqual([{ memberDid: alice, message: 'hi', createdAt: 1_000 }]);
    await expect(gateway.listJoinRequests({ actor: alice, groupDid: group.did })).rejects.toMatchObject({ code: 'Forbidden' });
    await gateway.decideJoinRequest({ actor: admin, groupDid: group.did, memberDid: alice, approve: false });
    await gateway.updateGroup({ actor: admin, groupDid: group.did, joinPolicy: 'invite' });
    await expect(gateway.requestJoin({ actor: alice, groupDid: group.did })).rejects.toMatchObject({ code: 'Forbidden' });
    await gateway.invite({ actor: admin, groupDid: group.did, memberDid: alice });
    expect(await gateway.respondToInvite({ actor: alice, groupDid: group.did, accept: true })).toBe('admitted');
  });

  test('a member whose own server cannot be read stays confirmed', async () => {
    const { gateway, index, deps, admin, alice } = setup();
    const group = await gateway.createGroup({ actor: admin, name: 'G', address: 'gee', description: '', joinPolicy: 'open', isPublic: true, settings });
    await gateway.requestJoin({ actor: alice, groupDid: group.did });
    const extra = { avatarUrl: '', bannerUrl: '', visibility: 'public', listed: true, area: '', createGroups: '' } as const;
    const state = (await gateway.readGroup(group.did))!;
    await indexGroupState(deps, state, extra, 1_000);
    const unconfirmed = state.members.map((m) => (m.did === alice ? { ...m, confirmed: false } : m));
    await indexGroupState(deps, { ...state, members: unconfirmed, unreadWriters: [alice] }, extra, 2_000);
    expect(index.getMembership(group.did, alice)?.confirmed).toBe(true);
    await indexGroupState(deps, { ...state, members: unconfirmed }, extra, 3_000);
    expect(index.getMembership(group.did, alice)?.confirmed).toBe(false);
  });

  test('a group the index knows is rebuilt after a restart', async () => {
    const { gateway, index, deps, admin, alice } = setup();
    const group = await gateway.createGroup({ actor: admin, name: 'G', address: 'gee', description: '', joinPolicy: 'open', isPublic: true, settings });
    await indexGroupState(deps, group, { avatarUrl: '', bannerUrl: '', visibility: 'public', listed: true, area: '', createGroups: '' }, 1_000);
    const restarted = createMemoryGateway({ ...deps, index });
    restarted.account('admin.test');
    const state = await restarted.readGroup(group.did);
    expect(state?.members.map((m) => m.did).sort()).toEqual([admin, gateway.serviceDid].sort());
    expect(await restarted.requestJoin({ actor: alice, groupDid: group.did })).toBe('admitted');
    await restarted.putEvent({ actor: admin, groupDid: group.did, rkey: 'e1', record: event });
  });
});
