/**
 * Communities against a real Postgres: slug ownership, the free-community allowance, and limits
 * that stop only what is new, including when two people take the last place at once.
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

describe('the free allowance', () => {
  test('one free community per person, even when two are made at once; more wait for Plus', async () => {
    const by = 'did:plc:eager';
    const made = await Promise.all([
      svc.create({ slug: 'eager-one', name: 'One', accent: '#ffffff', createdBy: by }),
      svc.create({ slug: 'eager-two', name: 'Two', accent: '#ffffff', createdBy: by })
    ]);
    expect(made.map((m) => m.needsPaidPlan).sort()).toEqual([false, true]);

    const waiting = made.find((m) => m.needsPaidPlan)!.community;
    const prov = createProvisioner(svc, { host, serviceDid: 'did:web:dogpark.space' });
    expect(await prov.advance(waiting.id)).toEqual({ state: 'awaiting-plan' });
    await svc.setPlan(waiting.id, 'plus');
    expect(await prov.advance(waiting.id)).toEqual({ state: 'active' });

    // A site admin's allowance lets a third be free.
    await svc.setAllowance(by, 1);
    expect((await svc.create({ slug: 'eager-three', name: 'Three', accent: '#ffffff', createdBy: by })).needsPaidPlan).toBe(false);
  });
});

describe('limits', () => {
  test('two joins at the last free place: exactly one gets in', async () => {
    const c = await makeActive('last-place');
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

  test('Plus has no member or group limit; back on free, everything stays and only new things stop', async () => {
    const c = await makeActive('big-club');
    await svc.setPlan(c.id, 'plus');
    await addMembers(c.homeGroupDid!, 400, 'did:plc:big');
    for (let i = 0; i < 12; i++) await svc.claimGroup(c.id, `did:plc:biggroup${i}`);
    expect(await svc.limits.check(c.id, 'members')).toEqual({ ok: true });
    expect(await svc.limits.check(c.id, 'groups')).toEqual({ ok: true });

    await svc.setPlan(c.id, 'free');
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

  test('a site admin can put a number on a Plus community, and the warning comes at 80%', async () => {
    const c = await makeActive('watched');
    await svc.setPlan(c.id, 'plus');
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
    expect(await svc.limits.check(c.id, 'uploadBytes', 101 * 1024 * 1024)).toMatchObject({ ok: false, name: 'uploadBytes' });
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
