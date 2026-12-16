/**
 * Communities against a real Postgres: slug ownership, how many communities one person may make,
 * and limits that stop only what is new, including when two people take the last place at once.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, CommunityError, type CommunityService } from './communities.ts';
import { createProvisioner } from './provisioning.ts';
import { createTestDb, fakeClock, FakeGroupHost, type TestDb } from './testing.ts';

let t: TestDb;
const clock = fakeClock();
let svc: CommunityService;
const host = new FakeGroupHost();

beforeAll(async () => {
  t = await createTestDb('communities');
  svc = await createCommunities({ db: t.sql, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space', now: clock.now });
});
afterAll(() => t.drop());

let n = 0;
async function makeActive(slug: string, by = `did:plc:maker${++n}`) {
  const { community } = await svc.create({ slug, name: slug, accent: '#a0c4ff', createdBy: by });
  await svc.setAllowance(by, 10);
  const r = await createProvisioner(svc, { host, serviceDid: 'did:web:dogpark.space' }).advance(community.id);
  expect(r).toEqual({ state: 'active' });
  return svc.byId(community.id)!;
}

async function addMembers(groupDid: string, count: number, prefix: string) {
  await t.sql`
    INSERT INTO social_memberships (group_did, member_did)
    SELECT ${groupDid}, ${prefix} || g FROM generate_series(1, ${count}) g
  `;
}

describe('slugs', () => {
  test('two people taking one slug at once: one gets it, the other is told it is taken', async () => {
    const results = await Promise.allSettled([
      svc.create({ slug: 'racers', name: 'A', accent: '#ffffff', createdBy: 'did:plc:alice' }),
      svc.create({ slug: 'racers', name: 'B', accent: '#ffffff', createdBy: 'did:plc:bob' })
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0]!.reason as CommunityError).code).toBe('slug-taken');
  });

  test('a slug is never handed to another community, even after deletion', async () => {
    const { community } = await svc.create({ slug: 'gone-soon', name: 'G', accent: '#ffffff', createdBy: 'did:plc:carol' });
    await svc.remove(community.id);
    expect(svc.bySlug('gone-soon')).toBeNull();
    expect(svc.siteFor('gone-soon.dogpark.space')).toEqual({ kind: 'unknown' });
    expect(await svc.slugAvailable('gone-soon')).toEqual({ ok: false, reason: 'taken' });
    await expect(svc.create({ slug: 'gone-soon', name: 'H', accent: '#ffffff', createdBy: 'did:plc:dave' })).rejects.toMatchObject({
      code: 'slug-taken'
    });
  });
});

describe('communities per person', () => {
  test('three each, even when two are made at once; a site admin can allow more', async () => {
    const by = 'did:plc:eager';
    const make = (slug: string) => svc.create({ slug, name: slug, accent: '#ffffff', createdBy: by });
    await make('eager-one');
    await make('eager-two');
    const both = await Promise.allSettled([make('eager-three'), make('eager-four')]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: 'limit', detail: { name: 'communities', limit: 3, used: 3 } });
    // Nothing half-made is left behind by the refusal.
    expect(svc.madeBy(by)).toHaveLength(3);

    await svc.setAllowance(by, 1);
    expect(await svc.allowanceOf(by)).toEqual({ extra: 1, total: 4, made: 3 });
    await make('eager-five');
    // Deleting one gives its place back only later: its address stays taken for good.
    await svc.remove(svc.madeBy(by)[0]!.id);
    await expect(make('eager-six')).rejects.toMatchObject({ code: 'limit' });
    clock.advance(31 * 24 * 60 * 60 * 1000);
    await make('eager-seven');
  });

  test('deleting one\'s account data does not free places for three more at once', async () => {
    const by = 'did:plc:squatter';
    const make = (slug: string) => svc.create({ slug, name: slug, accent: '#ffffff', createdBy: by });
    for (const slug of ['squat-one', 'squat-two', 'squat-three']) await svc.remove((await make(slug)).community.id);
    await svc.forgetPerson(by);
    await expect(make('squat-four')).rejects.toMatchObject({ code: 'limit' });
    const kept = async () => (await t.sql`SELECT count(*)::int AS n FROM community_slugs WHERE taken_by = ${by}`)[0]!.n;
    await svc.forgetOldMakers();
    expect(await kept()).toBe(3);
    clock.advance(31 * 24 * 60 * 60 * 1000);
    // A month on they no longer count, and who took them is forgotten.
    await svc.forgetOldMakers();
    expect(await kept()).toBe(0);
    await make('squat-four');
  });

  test('self-hosted: no limits, and a site admin may make as many as they like', async () => {
    const own = await createCommunities({
      db: t.sql,
      platformHost: 'club.example',
      platformOrigin: 'https://club.example',
      now: clock.now,
      selfHosted: true
    });
    for (let i = 0; i < 4; i++) {
      await own.create({ slug: `own-${i}`, name: 'Own', accent: '#ffffff', createdBy: 'did:plc:operator', bySiteAdmin: true });
    }
    expect(own.limits.of(own.bySlug('own-0')!.id).storageBytes).toBeNull();
    // A person's own files still have a cap: the disk is shared with the database.
    expect(own.limits.personalStorageBytes).toBe(5 * 1024 ** 3);
    // Anyone else who signs in may not start one at all, unless the operator opens it.
    await expect(own.create({ slug: 'stranger', name: 'S', accent: '#ffffff', createdBy: 'did:plc:stranger' })).rejects.toMatchObject({
      code: 'forbidden'
    });
    const open = await createCommunities({
      db: t.sql,
      platformHost: 'club.example',
      platformOrigin: 'https://club.example',
      now: clock.now,
      selfHosted: true,
      anyoneMayStart: true
    });
    // Then they are held to the number, so a stranger cannot take every address.
    for (let i = 0; i < 3; i++) await open.create({ slug: `guest-${i}`, name: 'G', accent: '#ffffff', createdBy: 'did:plc:guest' });
    await expect(open.create({ slug: 'guest-3', name: 'G', accent: '#ffffff', createdBy: 'did:plc:guest' })).rejects.toMatchObject({
      code: 'limit'
    });
  });
});

describe('limits', () => {
  test('two joins at the last free place: exactly one gets in', async () => {
    const c = await makeActive('last-place');
    // Members have no limit unless a site admin sets one.
    await svc.setLimitOverrides(c.id, { members: 150 });
    await addMembers(c.homeGroupDid!, 149, 'did:plc:m');
    // The bot does not count.
    await t.sql`INSERT INTO social_roles (group_did, role_id, is_bot) VALUES (${c.homeGroupDid}, 'bot', true)`;
    await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${c.homeGroupDid}, 'did:plc:bot', '["bot"]')`;

    const join = (did: string) =>
      t.sql.begin(async (tx) => {
        const check = await svc.checkInTx(tx, c.id, 'members');
        if (!check.ok) return check;
        await tx`INSERT INTO social_memberships (group_did, member_did) VALUES (${c.homeGroupDid}, ${did})`;
        return check;
      });
    const [a, b] = await Promise.all([join('did:plc:x'), join('did:plc:y')]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((r) => !r.ok)).toEqual({ ok: false, name: 'members', limit: 150, used: 150 });
    expect((await svc.limits.usage(c.id)).members).toBe(150);
  });

  test('no member or group limit; under a lower override everything stays and only new things stop', async () => {
    const c = await makeActive('big-club');
    await addMembers(c.homeGroupDid!, 400, 'did:plc:big');
    for (let i = 0; i < 12; i++) await svc.claimGroup(c.id, `did:plc:biggroup${i}`);
    expect(await svc.limits.check(c.id, 'members')).toEqual({ ok: true });
    expect(await svc.limits.check(c.id, 'groups')).toEqual({ ok: true });

    await svc.setLimitOverrides(c.id, { members: 150, groups: 10 });
    expect(await svc.limits.check(c.id, 'members')).toEqual({ ok: false, name: 'members', limit: 150, used: 400 });
    expect(await svc.limits.check(c.id, 'groups')).toEqual({ ok: false, name: 'groups', limit: 10, used: 12 });
    expect(svc.groupsOf(c.id)).toHaveLength(13);
    expect(svc.byId(c.id)!.status).toBe('active');
    expect((await svc.limits.usage(c.id)).members).toBe(400);
    // Moving a group away is never limited, over or not.
    const heard: string[] = [];
    const stop = svc.onChange!((change) => heard.push(change.communityId));
    await svc.releaseGroup(c.id, 'did:plc:biggroup0');
    stop();
    expect(heard).toEqual([c.id]);
    expect(svc.communityOf('did:plc:biggroup0')).toBeNull();
  });

  test('a site admin can put a number on a community, and the warning comes at 80%', async () => {
    const c = await makeActive('watched');
    await addMembers(c.homeGroupDid!, 79, 'did:plc:w');
    await svc.setLimitOverrides(c.id, { members: 100 });
    expect(svc.limits.of(c.id).members).toBe(100);
    expect(await svc.limits.check(c.id, 'members')).toEqual({ ok: true, warning: { name: 'members', limit: 100, used: 80 } });
    expect(await svc.limits.check(c.id, 'members', 22)).toMatchObject({ ok: false, limit: 100, used: 79 });
    await svc.setLimitOverrides(c.id, {});
    expect(svc.limits.of(c.id).members).toBeNull();
  });

  test('storage counts the community\'s group media, not chats or failed uploads', async () => {
    const c = await makeActive('storage');
    await svc.claimGroup(c.id, 'did:plc:storage-g');
    await t.sql`
      INSERT INTO social_media (id, scope_kind, scope_id, size, status) VALUES
        ('m1', 'group', ${c.homeGroupDid}, 1000, 'ready'),
        ('m2', 'group', 'did:plc:storage-g', 500, 'processing'),
        ('m3', 'group', 'did:plc:storage-g', 9999, 'failed'),
        ('m4', 'chat', 'chat1', 7777, 'ready'),
        ('m5', 'group', 'did:plc:elsewhere', 8888, 'ready')
    `;
    expect((await svc.limits.usage(c.id)).storageBytes).toBe(1500);
    expect(await svc.limits.check(c.id, 'uploadBytes', 501 * 1024 * 1024)).toMatchObject({ ok: false, name: 'uploadBytes' });
  });
});

describe('groups', () => {
  test('a group belongs to at most one community', async () => {
    const a = await makeActive('owner-a');
    const b = await makeActive('owner-b');
    await svc.claimGroup(a.id, 'did:plc:contested');
    await expect(svc.claimGroup(b.id, 'did:plc:contested')).rejects.toMatchObject({ code: 'group-taken' });
    expect(svc.communityOf('did:plc:contested')!.id).toBe(a.id);
    // Only the home group is the community itself, the one group that must not be deleted.
    expect(svc.homeOf(a.homeGroupDid!)).toBe(a.id);
    expect(svc.homeOf('did:plc:contested')).toBeNull();
  });
});

describe('member handles', () => {
  /** A community whose own domain is verified and set up for member handles, as `setUpHandles` leaves it. */
  async function withHandles(slug: string, host: string) {
    const c = await makeActive(slug);
    await t.sql`
      INSERT INTO community_domains (community_id, host, token, status, is_primary, cert_status, wildcard_requested, handles_ready, verified_at, created_at)
      VALUES (${c.id}, ${host}, 'token', 'verified', true, 'issued', true, true, now(), now())
    `;
    await svc.core.refresh();
    return c;
  }

  test('only a member of the home group can take one', async () => {
    const c = await withHandles('handles-a', 'runclub.example.org');
    await expect(svc.setMemberHandle(c.id, 'did:plc:stranger', 'sam')).rejects.toMatchObject({ code: 'not-member' });
    expect(svc.handleFor('sam.runclub.example.org')).toBeNull();
    await addMembers(c.homeGroupDid!, 1, 'did:plc:sam');
    expect(await svc.setMemberHandle(c.id, 'did:plc:sam1', 'Sam')).toBe('sam.runclub.example.org');
    expect(svc.handleFor('sam.runclub.example.org')).toBe('did:plc:sam1');
  });

  test('a taken or reserved name is refused, and the holder keeps it', async () => {
    const c = await withHandles('handles-b', 'choir.example.org');
    await addMembers(c.homeGroupDid!, 2, 'did:plc:singer');
    await svc.setMemberHandle(c.id, 'did:plc:singer1', 'alto');
    await expect(svc.setMemberHandle(c.id, 'did:plc:singer2', 'alto')).rejects.toMatchObject({ code: 'conflict' });
    await expect(svc.setMemberHandle(c.id, 'did:plc:singer2', 'www')).rejects.toMatchObject({ code: 'invalid' });
    expect(svc.handleFor('alto.choir.example.org')).toBe('did:plc:singer1');
    // One per person per community: taking another gives up the first.
    await svc.setMemberHandle(c.id, 'did:plc:singer1', 'soprano');
    expect(svc.handleFor('alto.choir.example.org')).toBeNull();
    expect(svc.memberHandlesOf('did:plc:singer1')).toEqual([{ communityId: c.id, handle: 'soprano.choir.example.org' }]);
  });

  test('someone who left loses theirs after the grace period, not before', async () => {
    const c = await withHandles('handles-c', 'band.example.org');
    await addMembers(c.homeGroupDid!, 2, 'did:plc:player');
    await svc.setMemberHandle(c.id, 'did:plc:player1', 'drums');
    await t.sql`DELETE FROM social_memberships WHERE group_did = ${c.homeGroupDid} AND member_did = 'did:plc:player1'`;
    expect(await svc.releaseFormerMembersHandles(60_000)).toEqual([]);
    expect(svc.handleFor('drums.band.example.org')).toBe('did:plc:player1');
    clock.advance(60_000);
    expect(await svc.releaseFormerMembersHandles(60_000)).toEqual(['drums.band.example.org']);
    expect(svc.handleFor('drums.band.example.org')).toBeNull();
  });
});
