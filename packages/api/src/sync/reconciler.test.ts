/**
 * The reconciler against the in-memory gateway and index: what it indexes, what it leaves alone,
 * and that a pass which reads slowly never puts older state over what a route wrote meanwhile.
 * (`scripts/atproto-dev/check.ts` checks it against real servers.)
 */

import { describe, expect, test } from 'bun:test';
import { NSID, parsePoll, POLL_DURATION_MS, SELF, tid, type SpaceRef } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/index';
import type { Gateway } from '../atproto/gateway.ts';
import { createHarness, type Harness, type TestUser } from '../testing/harness.ts';
import { createMemoryHomeStore } from '../federation/home/store.ts';
import { blockedAuthors } from './blocks.ts';
import { createReconciler } from './reconciler.ts';

const board = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.boardSpace, skey: SELF });
const events = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.eventsSpace, skey: SELF });
const members = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.atgrpMembers, skey: SELF });

/** The Mission, San Francisco, with a 5 km area around it; Oakland is about 13 km away. */
const MISSION = { latitude: 37.76, longitude: -122.42 };
const OAKLAND = { latitude: 37.8, longitude: -122.27 };
const AREA = { center: MISSION, radiusMeters: 5000, unit: 'km' as const };

const EVENT = { name: 'Saturday pack walk', startsAt: '2026-06-06T17:00:00.000Z', timezone: 'America/Los_Angeles', showAttendees: true, shareable: true };

/** Counts the index writes made while `run` runs, but for the revisions the reconciler keeps for itself. */
async function writesDuring(h: Harness, run: () => Promise<void>): Promise<string[]> {
  const made: string[] = [];
  const index = h.index as unknown as Record<string, unknown>;
  const restore: [string, unknown][] = [];
  for (const name of Object.keys(index)) {
    const original = index[name];
    if (typeof original !== 'function' || !/^(put|delete|set|notify|checkIn|undo)/.test(name) || name.endsWith('SyncMarks')) continue;
    restore.push([name, original]);
    index[name] = (...args: unknown[]) => {
      made.push(name);
      return (original as (...a: unknown[]) => unknown).apply(h.index, args);
    };
  }
  try {
    await run();
  } finally {
    for (const [name, original] of restore) index[name] = original;
  }
  return made;
}

/**
 * A gateway whose first read of one kind waits until `release` is called: the window in which a
 * route can write the rows the pass is about to write. With `stale` the read has already looked
 * at the source when it waits, so it answers with what was there before; without, it looks after.
 */
function slowGateway(h: Harness, what: 'group' | 'space', stale = true, index: ServiceIndex = h.index) {
  let reached!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => (reached = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  let used = false;
  let reads = 0;
  const once = async () => {
    if (used) return;
    used = true;
    reached();
    await held;
  };
  const gateway: Gateway = Object.create(h.gateway) as Gateway;
  if (what === 'group') {
    gateway.readGroup = async (groupDid) => {
      reads++;
      if (!stale) await once();
      const state = await h.gateway.readGroup(groupDid);
      await once();
      return state;
    };
  } else {
    gateway.readSpace = async function* (space) {
      reads++;
      if (!stale) await once();
      const records = [];
      for await (const record of h.gateway.readSpace(space)) records.push(record);
      await once();
      yield* records;
    };
  }
  return { reconciler: createReconciler({ ...h.deps, gateway, index }), reading, release, reads: () => reads };
}

/**
 * The index as the real one behaves: a write is sent when it is called and shows in the reads a
 * moment later, and `whenSettled` waits for the writes on their way. (The in-memory index applies
 * a write as it is called, so it has no such moment.) `sent` names the writes made through it.
 */
function lagging(index: ServiceIndex) {
  let inFlight = 0;
  const waiters: (() => void)[] = [];
  const sent: string[] = [];
  const lagged = Object.create(index) as ServiceIndex;
  const methods = index as unknown as Record<string, unknown>;
  for (const name of Object.keys(methods)) {
    const original = methods[name];
    if (typeof original !== 'function' || !/^(put|delete|set|notify|checkIn|undo)/.test(name)) continue;
    (lagged as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      sent.push(name);
      inFlight++;
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        await (original as (...a: unknown[]) => Promise<void>).apply(index, args);
      } finally {
        inFlight--;
        if (inFlight === 0) for (const waiter of waiters.splice(0)) waiter();
      }
    };
  }
  lagged.whenSettled = <T>(step: () => T | Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const attempt = () => {
        if (inFlight > 0) {
          waiters.push(attempt);
          return;
        }
        try {
          resolve(step());
        } catch (error) {
          reject(error);
        }
      };
      attempt();
    });
  return { index: lagged, sent };
}

async function setup(): Promise<{ h: Harness; owner: TestUser; member: TestUser; groupDid: string }> {
  const h = await createHarness();
  const owner = await h.user('olive');
  const member = await h.user('milo', { location: MISSION });
  const groupDid = await h.group(owner);
  await h.join(member, groupDid);
  return { h, owner, member, groupDid };
}

describe('what a pass writes', () => {
  test('nothing, when routes wrote everything the group holds', async () => {
    const { h, owner, member, groupDid } = await setup();
    const role = await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Greeter', color: 'mint', emoji: '👋', powers: ['moderate'], canAssign: [] } });
    expect(role.status).toBe(200);
    expect((await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: member.did, roles: [role.body.roleId] } })).status).toBe(200);
    expect((await h.request('PATCH', `/api/groups/${groupDid}`, { token: owner.token, body: { area: AREA } })).status).toBe(200);
    const post = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Anyone at Holly Park today?' } });
    expect((await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post.body.uri, text: 'On my way.' } })).status).toBe(200);
    const poll = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Which park?', poll: { options: ['Holly', 'Dolores'] } } });
    expect((await h.request('POST', '/api/posts/vote', { token: owner.token, body: { uri: poll.body.uri, option: 1 } })).status).toBe(200);
    h.clock.now += 1000;
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri: poll.body.uri, text: 'Which park on Sunday?' } })).status).toBe(200);
    const channel = await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'lost-and-found' } });
    expect((await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: channel.body.channelId, text: 'Found a red leash.' } })).status).toBe(200);
    expect((await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } })).status).toBe(200);

    const reconciler = createReconciler(h.deps);
    const channelSpace: SpaceRef = { authority: groupDid, type: NSID.channelSpace, skey: (channel.body.channelId as string).split('/').pop()! };
    const writes = await writesDuring(h, async () => {
      await reconciler.reconcileGroup(groupDid);
      for (const space of [board(groupDid), events(groupDid), channelSpace, members(groupDid)]) await reconciler.reconcileSpace(space);
    });
    // The reconciler and the routes must agree on every column, or each pass would rewrite rows
    // and every subscriber would be sent them again.
    expect(writes).toEqual([]);
  });

  test('what another app wrote, edited and deleted', async () => {
    const { h, member, groupDid } = await setup();
    const reconciler = createReconciler(h.deps);
    const rkey = tid();
    const record = { $type: NSID.post, text: 'Written by another app', createdAt: new Date(h.clock.now).toISOString() };
    const written = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey, record });
    expect(await h.index.getPost(written.uri)).toBeUndefined();

    await reconciler.reconcileSpace(board(groupDid));
    expect((await h.index.getPost(written.uri))?.text).toBe('Written by another app');

    await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey, record: { ...record, text: 'Edited by another app' } });
    await reconciler.reconcileSpace(board(groupDid));
    const edited = await h.index.getPost(written.uri);
    expect(edited?.text).toBe('Edited by another app');
    expect(edited?.editedAt).toBeGreaterThan(0);

    await h.gateway.deleteRecord({ actor: member.did, ref: { ...board(groupDid), repo: member.did, collection: NSID.post, rkey } });
    await reconciler.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(written.uri)).toBeUndefined();
  });

  test('a poll another app wrote: options checked, closing time fixed a day after the post, votes kept across edits', async () => {
    const { h, owner, member, groupDid } = await setup();
    const reconciler = createReconciler(h.deps);
    const rkey = tid();
    const createdAt = h.clock.now;
    const record = { $type: NSID.post, text: 'Which park?', poll: { options: ['Holly', 'Dolores'], endsAt: new Date(createdAt + 30 * POLL_DURATION_MS).toISOString() }, createdAt: new Date(createdAt).toISOString() };
    const written = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey, record });
    await reconciler.reconcileSpace(board(groupDid));
    expect(parsePoll((await h.index.getPost(written.uri))!.poll)).toEqual({ options: ['Holly', 'Dolores'], endsAt: createdAt + POLL_DURATION_MS });

    expect((await h.request('POST', '/api/posts/vote', { token: owner.token, body: { uri: written.uri, option: 0 } })).status).toBe(200);
    await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey, record: { ...record, text: 'Which park, again?' } });
    await reconciler.reconcileSpace(board(groupDid));
    expect((await h.index.getPost(written.uri))!.pollTally).toBe('[1,0]');

    // Changed options make the old votes meaningless, so they go.
    await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey, record: { ...record, poll: { ...record.poll, options: ['Holly', 'Alamo'] } } });
    await reconciler.reconcileSpace(board(groupDid));
    expect((await h.index.getPost(written.uri))!.pollTally).toBe('[0,0]');

    // A malformed poll is dropped; the post stays.
    const bad = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey: tid(), record: { ...record, poll: { options: Array.from({ length: 9 }, (_, i) => `o${i}`) } } });
    await reconciler.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(bad.uri)).toMatchObject({ text: 'Which park?', poll: '', pollTally: '' });
  });

  test('what an author outside the area wrote elsewhere is not indexed, and the group\'s managers are exempt', async () => {
    const { h, owner, member, groupDid } = await setup();
    const reconciler = createReconciler(h.deps);
    // Indexed before the area was set, and kept after: the area is checked on first sight only.
    const early = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey: tid(), record: { $type: NSID.post, text: 'Before the area', createdAt: new Date(h.clock.now).toISOString() } });
    await reconciler.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(early.uri)).toBeDefined();

    expect((await h.request('PATCH', `/api/groups/${groupDid}`, { token: owner.token, body: { area: AREA } })).status).toBe(200);
    expect((await h.request('PUT', '/api/me/location', { token: member.token, body: OAKLAND })).status).toBe(200);
    const channel = await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'walks' } });
    const channelSpace: SpaceRef = { authority: groupDid, type: NSID.channelSpace, skey: (channel.body.channelId as string).split('/').pop()! };
    const at = new Date(h.clock.now).toISOString();
    const post = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey: tid(), record: { $type: NSID.post, text: 'From Oakland', createdAt: at } });
    const comment = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.comment, rkey: tid(), record: { $type: NSID.comment, text: 'Me too', post: early.uri, createdAt: at } });
    const message = await h.gateway.putRecord({ actor: member.did, space: channelSpace, collection: NSID.message, rkey: tid(), record: { $type: NSID.message, text: 'Hi', createdAt: at } });
    // The owner holds manageGroup and has shared no location at all.
    const owners = await h.gateway.putRecord({ actor: owner.did, space: board(groupDid), collection: NSID.post, rkey: tid(), record: { $type: NSID.post, text: 'From the owner', createdAt: at } });
    await reconciler.reconcileSpace(board(groupDid));
    await reconciler.reconcileSpace(channelSpace);
    expect(await h.index.getPost(post.uri)).toBeUndefined();
    expect(await h.index.getComment(comment.uri)).toBeUndefined();
    expect(await h.index.getChannelMessage(message.uri)).toBeUndefined();
    expect(await h.index.getPost(owners.uri)).toBeDefined();
    expect(await h.index.getPost(early.uri)).toBeDefined();

    // Back inside the area, the same records are indexed on the next pass.
    expect((await h.request('PUT', '/api/me/location', { token: member.token, body: MISSION })).status).toBe(200);
    await reconciler.reconcileSpace(board(groupDid));
    await reconciler.reconcileSpace(channelSpace);
    expect(await h.index.getPost(post.uri)).toBeDefined();
    expect(await h.index.getComment(comment.uri)).toBeDefined();
    expect(await h.index.getChannelMessage(message.uri)).toBeDefined();
  });

  test('an area in a settings record another app wrote reaches the group row', async () => {
    const { h, owner, groupDid } = await setup();
    const reconciler = createReconciler(h.deps);
    const record = { $type: NSID.settings, visibility: 'public', listed: true, area: { latitude: '37.76', longitude: '-122.42', radiusMeters: 8000, unit: 'mi' }, updatedAt: new Date(h.clock.now).toISOString() };
    await h.gateway.putSettings({ actor: owner.did, groupDid, record: record as never });
    await reconciler.reconcileSpace(board(groupDid));
    expect(JSON.parse(h.index.getGroup(groupDid)!.area)).toEqual({ center: MISSION, radiusMeters: 8000, unit: 'mi' });
    await h.gateway.putSettings({ actor: owner.did, groupDid, record: { ...record, area: { latitude: 'x' } } as never });
    await reconciler.reconcileSpace(board(groupDid));
    expect(h.index.getGroup(groupDid)!.area).toBe('');
  });

  test('a member removed and a role changed at the host', async () => {
    const { h, owner, member, groupDid } = await setup();
    const reconciler = createReconciler(h.deps);
    await h.gateway.putRole({ actor: owner.did, groupDid, role: { roleId: 'walker', displayName: 'Walker', description: '', permissions: [], canAssign: [] } });
    await h.gateway.setMemberRoles({ actor: owner.did, groupDid, memberDid: member.did, roles: ['walker'] });
    await reconciler.reconcileGroup(groupDid);
    expect(h.index.getRole(groupDid, 'walker')?.name).toBe('Walker');
    expect(JSON.parse(h.index.getMembership(groupDid, member.did)!.roles)).toContain('walker');

    await h.gateway.removeMember({ actor: owner.did, groupDid, memberDid: member.did });
    await h.gateway.deleteRole({ actor: owner.did, groupDid, roleId: 'walker' });
    await reconciler.reconcileGroup(groupDid);
    expect(h.index.getMembership(groupDid, member.did)).toBeUndefined();
    expect(h.index.getRole(groupDid, 'walker')).toBeUndefined();
    expect(h.index.getMembership(groupDid, owner.did)).toBeDefined();
  });
});

describe('a route writing while a pass reads', () => {
  test('roles given to a member are not taken back by what the pass read before', async () => {
    const { h, owner, member, groupDid } = await setup();
    const role = await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Greeter', color: 'mint', powers: ['moderate'], canAssign: [] } });
    const { reconciler, reading, release } = slowGateway(h, 'group');

    const pass = reconciler.reconcileGroup(groupDid);
    await reading; // the pass has the group's state from before the change
    expect((await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: member.did, roles: [role.body.roleId] } })).status).toBe(200);
    release();
    await pass;

    expect(JSON.parse(h.index.getMembership(groupDid, member.did)!.roles)).toContain(role.body.roleId);
  });

  test('someone who joined is not removed by what the pass read before', async () => {
    const { h, groupDid } = await setup();
    const late = await h.user('pepper');
    const { reconciler, reading, release } = slowGateway(h, 'group');

    const pass = reconciler.reconcileGroup(groupDid);
    await reading;
    await h.join(late, groupDid);
    release();
    await pass;

    expect(h.index.getMembership(groupDid, late.did)).toBeDefined();
  });

  test('someone who joined and was removed while the pass read is not put back', async () => {
    // Found against real servers: the host's notice of a join starts a pass before
    // the join route writes the index, and the admin removes the member before the pass writes.
    // The index is then as the pass noted it (no row), so the row it read could be put back.
    const { h, owner, groupDid } = await setup();
    const late = await h.user('pepper');
    await h.gateway.requestJoin({ actor: late.did, groupDid }); // at the host; the route has not indexed it yet
    const { reconciler, reading, release, reads } = slowGateway(h, 'group');

    const pass = reconciler.reconcileGroup(groupDid);
    await reading; // noted without Pepper, read the host with them
    await h.index.putMembership({ groupDid, memberDid: late.did, roles: '["member"]', joinedAt: Date.now(), confirmed: true });
    const removed = await h.request('DELETE', `/api/groups/${groupDid}/members?memberDid=${encodeURIComponent(late.did)}`, { token: owner.token });
    expect(removed.status).toBe(200);
    release();
    await pass;

    expect(h.index.getMembership(groupDid, late.did)).toBeUndefined();
    expect(reads()).toBe(2);
  });

  test('a post made and deleted through the API while the pass read is not put back', async () => {
    const { h, member, groupDid } = await setup();
    const { reconciler, reading, release } = slowGateway(h, 'space');
    const post = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Gone in a moment' } });
    const row = (await h.index.getPost(post.body.uri))!;
    // Unindexed, as if the notice of the write had started this pass before the route indexed it.
    await h.index.deletePost(post.body.uri);

    const pass = reconciler.reconcileSpace(board(groupDid));
    await reading; // noted without the post, read the space with it
    const { seq: _s, commentCount: _c, pollTally: _t, ...input } = row;
    await h.index.putPost(input);
    expect((await h.request('DELETE', `/api/posts?uri=${encodeURIComponent(post.body.uri)}`, { token: member.token })).status).toBe(200);
    release();
    await pass;

    expect(await h.index.getPost(post.body.uri)).toBeUndefined();
  });

  test('an area set meanwhile is not put back to the old one', async () => {
    const { h, owner, groupDid } = await setup();
    const { reconciler, reading, release } = slowGateway(h, 'space');

    const pass = reconciler.reconcileSpace(board(groupDid));
    await reading; // the pass has the settings record from before the change
    expect((await h.request('PATCH', `/api/groups/${groupDid}`, { token: owner.token, body: { area: AREA } })).status).toBe(200);
    release();
    await pass;

    expect(JSON.parse(h.index.getGroup(groupDid)!.area)).toEqual(AREA);
  });

  test('an event made meanwhile is not deleted, and keeps its RSVPs', async () => {
    const { h, owner, member, groupDid } = await setup();
    const { reconciler, reading, release } = slowGateway(h, 'space');

    const pass = reconciler.reconcileSpace(events(groupDid));
    await reading; // the pass has an events space with nothing in it
    const created = await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } });
    expect(created.status).toBe(200);
    expect((await h.request('POST', '/api/events/rsvp', { token: member.token, body: { eventUri: created.body.uri, status: 'going' } })).status).toBe(200);
    release();
    await pass;

    expect(h.index.getEvent(created.body.uri)).toBeDefined();
    expect(h.index.getRsvp(created.body.uri, member.did)?.status).toBe('going');
    expect(h.index.getTicket(created.body.uri, member.did)).toBeDefined();
  });

  test('an edit made through the API meanwhile is not undone', async () => {
    const { h, member, groupDid } = await setup();
    const post = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Frist post' } });
    const { reconciler, reading, release } = slowGateway(h, 'space');

    const pass = reconciler.reconcileSpace(board(groupDid));
    await reading;
    expect((await h.request('PATCH', '/api/posts', { token: member.token, body: { uri: post.body.uri, text: 'First post' } })).status).toBe(200);
    release();
    await pass;

    expect((await h.index.getPost(post.body.uri))?.text).toBe('First post');
  });

  test('a moderator who hides a post while the pass brings in an edit from another app keeps it hidden', async () => {
    const { h, owner, member, groupDid } = await setup();
    const post = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Frist post' } });
    const rkey = (post.body.uri as string).split('/').pop()!;
    await h.gateway.putRecord({
      actor: member.did,
      space: board(groupDid),
      collection: NSID.post,
      rkey,
      record: { $type: NSID.post, text: 'Buy my coins', createdAt: new Date().toISOString() },
    });
    const { reconciler, reading, release } = slowGateway(h, 'space');

    const pass = reconciler.reconcileSpace(board(groupDid));
    await reading; // the pass has the edit, and no label
    expect((await h.request('POST', '/api/moderation/hide', { token: owner.token, body: { uri: post.body.uri, hidden: true } })).status).toBe(200);
    release();
    await pass;

    expect(await h.index.getPost(post.body.uri)).toMatchObject({ text: 'Buy my coins', hidden: true });
  });

  test('a row both a route and the host changed is left to the route, and the pass runs again', async () => {
    const { h, owner, member, groupDid } = await setup();
    const role = await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Greeter', color: 'mint', powers: [], canAssign: [] } });
    // This pass notes the index, waits, and only then reads the host: it reads the newest state.
    const { reconciler, reading, release, reads } = slowGateway(h, 'group', false);

    const pass = reconciler.reconcileGroup(groupDid);
    await reading;
    // A route gives Milo a role, and another app renames the group, both while the pass waits.
    await h.request('PUT', `/api/groups/${groupDid}/members/roles`, { token: owner.token, body: { memberDid: member.did, roles: [role.body.roleId] } });
    await h.gateway.updateGroup({ actor: owner.did, groupDid, name: 'Renamed elsewhere' });
    release();
    await pass;

    // Milo's row differed from what the pass noted and from what it read, so it went round again.
    expect(reads()).toBe(2);
    expect(JSON.parse(h.index.getMembership(groupDid, member.did)!.roles)).toContain(role.body.roleId);
    expect(h.index.getGroup(groupDid)?.name).toBe('Renamed elsewhere');
  });

  test('a write a route has sent, which the index does not show yet, is not written over', async () => {
    const { h, owner, groupDid } = await setup();
    const made = await h.request('PUT', `/api/groups/${groupDid}/roles`, { token: owner.token, body: { name: 'Greeter', color: 'mint', emoji: '👋', powers: ['moderate'], canAssign: [] } });
    const roleId: string = made.body.roleId;
    const { id: _id, ...row } = h.index.getRole(groupDid, roleId)!;
    // The role as it stands between a route's write to the group host and its write to the index.
    await h.index.deleteRole(groupDid, roleId);
    const { index, sent } = lagging(h.index);
    const { reconciler, reading, release, reads } = slowGateway(h, 'group', true, index);

    const pass = reconciler.reconcileGroup(groupDid);
    await reading;
    // The pass has noted an index without the role and read a host with it. Now the route's own
    // write goes out, flair and all, and the pass moves on before the index shows it.
    const routeWrite = index.putRole(row);
    expect(h.index.getRole(groupDid, roleId)).toBeUndefined();
    release();
    await Promise.all([pass, routeWrite]);

    // The pass waited for that write, saw the row was no longer as noted, and wrote nothing of its own.
    expect(sent.filter((name) => name === 'putRole')).toHaveLength(1);
    expect(h.index.getRole(groupDid, roleId)).toMatchObject({ color: 'mint', emoji: '👋' });
    expect(reads()).toBe(2);
  });
});

describe('the sweep', () => {
  /** The gateway, counting the reads a sweep makes and the revisions it asks. */
  function counting(h: Harness) {
    const calls = { readGroup: 0, readSpace: 0, spaceRevision: 0 };
    const spacesRead = new Set<string>();
    const gateway = Object.create(h.gateway) as Gateway;
    gateway.readGroup = (did) => (calls.readGroup++, h.gateway.readGroup(did));
    gateway.readSpace = (space) => (calls.readSpace++, spacesRead.add(space.type), h.gateway.readSpace(space));
    gateway.spaceRevision = (space, since) => (calls.spaceRevision++, h.gateway.spaceRevision(space, since));
    const reset = () => (Object.assign(calls, { readGroup: 0, readSpace: 0, spaceRevision: 0 }), spacesRead.clear());
    return { gateway, calls, spacesRead, reset };
  }

  test('reads only what moved: nothing when nothing did, a write whose notice was lost, and so after a restart too; a full read daily', async () => {
    const { h, member, groupDid } = await setup();
    const { gateway, calls, spacesRead, reset } = counting(h);
    const first = createReconciler({ ...h.deps, gateway });
    await first.sweepOnce();
    expect(calls.readGroup).toBeGreaterThan(0);

    reset();
    await first.sweepOnce();
    expect(calls).toMatchObject({ readGroup: 0, readSpace: 0 });
    expect(calls.spaceRevision).toBeGreaterThan(0);

    // Another app posts, and no notice arrives: the next sweep reads the board, and nothing else.
    const record = { $type: NSID.post, text: 'Nobody told the app', createdAt: new Date(h.clock.now).toISOString() };
    const written = await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey: tid(), record });
    reset();
    await first.sweepOnce();
    expect(await h.index.getPost(written.uri)).toBeDefined();
    expect(calls.readGroup).toBe(0);
    // (Twice: a pass that made a row runs once more, `Pass.created`.)
    expect([...spacesRead]).toEqual([NSID.boardSpace]);

    // A new process starts from the revisions the index kept.
    const restarted = createReconciler({ ...h.deps, gateway });
    reset();
    await restarted.sweepOnce();
    expect(calls).toMatchObject({ readGroup: 0, readSpace: 0 });

    // A day on, every group is read in full whatever its revisions say.
    h.clock.now += 24 * 60 * 60_000;
    reset();
    await restarted.sweepOnce();
    expect(calls.readGroup).toBeGreaterThan(0);
  });
});

describe('a member whose own server fails', () => {
  /**
   * The gateway, with `failing` as their server would be while it is down: their repo is left out
   * of every read and named unread, and their confirmation is unknown.
   */
  function failingFor(h: Harness, failing: Set<string>) {
    const gateway = Object.create(h.gateway) as Gateway;
    let spaceReads = 0;
    gateway.readSpace = async function* (space, unread) {
      spaceReads++;
      for await (const rec of h.gateway.readSpace(space)) {
        if (failing.has(rec.ref.repo)) unread?.add(rec.ref.repo);
        else yield rec;
      }
    };
    gateway.readGroup = async (did) => {
      const state = await h.gateway.readGroup(did);
      if (!state || failing.size === 0) return state;
      const members = state.members.map((m) => (failing.has(m.did) ? { ...m, confirmed: false } : m));
      return { ...state, members, unreadWriters: state.members.filter((m) => failing.has(m.did)).map((m) => m.did) };
    };
    return { gateway, spaceReads: () => spaceReads };
  }

  test('keeps what they wrote and their place in the group, while everyone else is brought up to date', async () => {
    const { h, owner, member, groupDid } = await setup();
    const post = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Holly Park at nine.' } });
    const comment = await h.request('POST', '/api/comments', { token: member.token, body: { postUri: post.body.uri, text: 'Bring water.' } });
    // Under what cannot be read now, by someone whose server is fine.
    const answer = await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post.body.uri, text: 'See you there.' } });
    const reply = await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post.body.uri, parentUri: comment.body.uri, text: 'Will do.' } });
    const channel = await h.request('POST', '/api/channels', { token: owner.token, body: { groupDid, name: 'lost-and-found' } });
    const message = await h.request('POST', '/api/channels/messages', { token: member.token, body: { channelId: channel.body.channelId, text: 'Found a red leash.' } });
    // The owner's own post, deleted at their server by another app while the member's is down.
    const ownerPost = await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text: 'Rain plan?' } });
    await h.gateway.deleteRecord({ actor: owner.did, ref: { ...board(groupDid), repo: owner.did, collection: NSID.post, rkey: (ownerPost.body.uri as string).split('/').pop()! } });
    expect(h.index.getMembership(groupDid, member.did)?.confirmed).toBe(true);

    const failing = new Set([member.did]);
    const { gateway } = failingFor(h, failing);
    const reconciler = createReconciler({ ...h.deps, gateway });
    const channelSpace: SpaceRef = { authority: groupDid, type: NSID.channelSpace, skey: (channel.body.channelId as string).split('/').pop()! };
    await reconciler.reconcileGroup(groupDid);
    for (const space of [board(groupDid), channelSpace]) await reconciler.reconcileSpace(space);

    expect((await h.index.getPost(post.body.uri))?.text).toBe('Holly Park at nine.');
    for (const { body } of [comment, answer, reply]) expect(await h.index.getComment(body.uri)).toBeDefined();
    expect(await h.index.getChannelMessage(message.body.uri)).toBeDefined();
    expect(h.index.getMembership(groupDid, member.did)?.confirmed).toBe(true);
    expect(await h.index.getPost(ownerPost.body.uri)).toBeUndefined();

    // Back up, and they did delete their post meanwhile: now that is believed.
    await h.gateway.deleteRecord({ actor: member.did, ref: { ...board(groupDid), repo: member.did, collection: NSID.post, rkey: (post.body.uri as string).split('/').pop()! } });
    failing.clear();
    await reconciler.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(post.body.uri)).toBeUndefined();
  });

  test('a role change still reaches the index, and a removal still removes', async () => {
    const { h, owner, member, groupDid } = await setup();
    const { gateway } = failingFor(h, new Set([member.did]));
    const reconciler = createReconciler({ ...h.deps, gateway });
    await h.gateway.putRole({ actor: owner.did, groupDid, role: { roleId: 'walker', displayName: 'Walker', description: '', permissions: [], canAssign: [] } });
    await h.gateway.setMemberRoles({ actor: owner.did, groupDid, memberDid: member.did, roles: ['walker'] });
    await reconciler.reconcileGroup(groupDid);
    expect(JSON.parse(h.index.getMembership(groupDid, member.did)!.roles)).toContain('walker');
    await h.gateway.removeMember({ actor: owner.did, groupDid, memberDid: member.did });
    await reconciler.reconcileGroup(groupDid);
    expect(h.index.getMembership(groupDid, member.did)).toBeUndefined();
  });

  test('the sweep reads the space again next time, not only once it moves', async () => {
    const { h, member, groupDid } = await setup();
    await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Holly Park at nine.' } });
    const failing = new Set([member.did]);
    const { gateway, spaceReads } = failingFor(h, failing);
    const reconciler = createReconciler({ ...h.deps, gateway });
    await reconciler.sweepOnce();
    const first = spaceReads();
    await reconciler.sweepOnce();
    expect(spaceReads()).toBeGreaterThan(first);
    failing.clear();
    await reconciler.sweepOnce();
    const settled = spaceReads();
    await reconciler.sweepOnce();
    expect(spaceReads()).toBe(settled);
  });
});

describe('blocked authors', () => {
  async function blocking() {
    const { h, owner, member, groupDid } = await setup();
    const store = createMemoryHomeStore();
    const documents = new Map<string, object>();
    const shutOut = blockedAuthors(store, async (did) => documents.get(did) ?? null);
    const reconciler = createReconciler(h.deps, { shutOut });
    const write = async (text: string) =>
      (await h.gateway.putRecord({ actor: member.did, space: board(groupDid), collection: NSID.post, rkey: tid(), record: { $type: NSID.post, text, createdAt: new Date(h.clock.now).toISOString() } })).uri;
    return { h, owner, member, groupDid, store, documents, reconciler, write };
  }

  test('a blocked person: nothing new is indexed, what was is hidden, and an unblock brings it back but not what a moderator hid', async () => {
    const { h, owner, member, groupDid, store, reconciler, write } = await blocking();
    const shown = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Hello pack' } })).body.uri as string;
    const hiddenByMod = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Buy my stuff' } })).body.uri as string;
    expect((await h.request('POST', '/api/moderation/hide', { token: owner.token, body: { uri: hiddenByMod, hidden: true } })).status).toBe(200);

    await store.block(member.did, null, h.clock.now);
    const spam = await write('spam from a blocked person');
    await reconciler.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(spam)).toBeUndefined();
    expect((await h.index.getPost(shown))?.hidden).toBe(true);

    await store.unblock(member.did);
    await reconciler.reconcileSpace(board(groupDid));
    expect((await h.index.getPost(shown))?.hidden).toBe(false);
    expect((await h.index.getPost(hiddenByMod))?.hidden).toBe(true);
    expect((await h.index.getPost(spam))?.hidden).toBe(false);
  });

  test('a blocked account server, from the DID document, and a suspended local account', async () => {
    const { h, member, groupDid, store, documents, reconciler, write } = await blocking();
    documents.set(member.did, { id: member.did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.spam.example' }] });
    await store.blockHost('spam.example', null, h.clock.now);
    const first = await write('from a blocked host');
    await reconciler.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(first)).toBeUndefined();

    await store.unblockHost('spam.example');
    const suspended = createMemoryHomeStore(new Map([[member.did, true]]));
    const again = createReconciler(h.deps, { shutOut: blockedAuthors(suspended, async () => null) });
    await again.reconcileSpace(board(groupDid));
    expect(await h.index.getPost(first)).toBeUndefined();
  });

  test('a block hides what is there at once, not at the daily full read, also when it lands during a sweep', async () => {
    const { h, member, groupDid, store } = await blocking();
    const shown = (await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'Hello pack' } })).body.uri as string;
    const hidden = async () => (await h.index.getPost(shown))?.hidden;
    const until = async (want: boolean) => {
      for (let i = 0; i < 200 && (await hidden()) !== want; i++) await Bun.sleep(5);
      return hidden();
    };
    // Held inside the sweep, after it asked who is shut out.
    let hold: Promise<void> | null = null;
    let held = () => {};
    const blocked = blockedAuthors(store, async () => null);
    const reconciler = createReconciler(h.deps, {
      shutOut: async (dids) => {
        const out = await blocked(dids);
        if (hold) {
          held();
          await hold;
        }
        return out;
      },
    });
    await reconciler.sweepOnce();
    await store.block(member.did, null, h.clock.now);
    // Nothing moved at the group host, so an ordinary sweep reads nothing.
    await reconciler.sweepOnce();
    expect(await hidden()).toBe(false);

    reconciler.shutOutChanged();
    await reconciler.sweepOnce();
    expect(await hidden()).toBe(true);

    reconciler.start();
    try {
      await store.unblock(member.did);
      reconciler.shutOutChanged();
      expect(await until(false)).toBe(false);

      let release = () => {};
      const reached = new Promise<void>((resolve) => (held = resolve));
      hold = new Promise<void>((resolve) => (release = resolve));
      reconciler.shutOutChanged();
      await reached;
      await store.block(member.did, null, h.clock.now);
      reconciler.shutOutChanged();
      hold = null;
      release();
      expect(await until(true)).toBe(true);
    } finally {
      reconciler.stop();
    }
  });
});
