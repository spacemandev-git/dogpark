/**
 * Provisioning fails at every outside call in turn, and each retry resumes without a second group.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, type CommunityService } from './communities.ts';
import { createProvisioner } from './provisioning.ts';
import { createTestDb, fakeClock, FakeGroupHost, type TestDb } from './testing.ts';

let t: TestDb;
let svc: CommunityService;
const clock = fakeClock();

beforeAll(async () => {
  t = await createTestDb('provisioning');
  svc = await createCommunities({ db: t.sql, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space', now: clock.now });
});
afterAll(() => t.drop());

describe('provisioning', () => {
  test.each([
    ['findGroup', 'made'],
    ['createGroup', 'made'],
    // The group host made the group, then the answer was lost: the retry must find it.
    ['createGroupAfter', 'made'],
    ['setHandle', 'group_created'],
    ['putCommunityRecord', 'handle_set']
  ] as const)('failing at %s stops at %s, and a retry finishes with one group', async (point, step) => {
    const host = new FakeGroupHost();
    const prov = createProvisioner(svc, { host, serviceDid: 'did:web:dogpark.space' });
    const { community } = await svc.create({ slug: `fail-${point.toLowerCase()}`, name: 'Fails', accent: '#bde0fe', listed: true, createdBy: `did:plc:${point}` });

    host.failNext[point] = true;
    const first = await prov.advance(community.id);
    expect(first).toMatchObject({ state: 'failed', step });
    expect(svc.byId(community.id)!.status).toBe('provisioning');

    expect(await prov.advance(community.id)).toEqual({ state: 'active' });
    const c = svc.byId(community.id)!;
    expect(host.groups.size).toBe(1);
    const [group] = [...host.groups.values()];
    expect(c.homeGroupDid).toBe(group!.did);
    expect(group!.handle).toBe(`fail-${point.toLowerCase()}.dogpark.space`);
    expect(svc.groupsOf(c.id)).toEqual([group!.did]);
    expect(host.records.get(group!.did)).toMatchObject({ home: group!.did, name: 'Fails', appUrl: `https://${c.slug}.dogpark.space` });

    // Running it again on an active community changes nothing.
    expect(await prov.advance(community.id)).toEqual({ state: 'active' });
    expect(host.created).toBe(1);
  });

  test('two runs at once: one works, the other is told it is busy', async () => {
    const host = new FakeGroupHost();
    const prov = createProvisioner(svc, { host, serviceDid: 'did:web:dogpark.space' });
    const { community } = await svc.create({ slug: 'two-runs', name: 'Two', accent: '#bde0fe', createdBy: 'did:plc:tworuns' });
    const results = await Promise.all([prov.advance(community.id), prov.advance(community.id)]);
    expect(results.map((r) => r.state).sort()).toEqual(['active', 'busy']);
    expect(host.created).toBe(1);
  });

  test('the public record lists only groups that are themselves listed', async () => {
    const host = new FakeGroupHost();
    const prov = createProvisioner(svc, { host, serviceDid: 'did:web:dogpark.space' });
    const { community } = await svc.create({ slug: 'mixed-groups', name: 'Mixed', accent: '#bde0fe', listed: true, createdBy: 'did:plc:mixed' });
    await prov.advance(community.id);
    await t.sql`INSERT INTO social_groups (did, listed) VALUES ('did:plc:open', true), ('did:plc:secret', false)`;
    await svc.claimGroup(community.id, 'did:plc:open');
    await svc.claimGroup(community.id, 'did:plc:secret');
    await prov.publishRecord(community.id);
    expect(host.records.get(svc.byId(community.id)!.homeGroupDid!)!.groups).toEqual(['did:plc:open']);
  });

  test('an unlisted community publishes nothing', async () => {
    const host = new FakeGroupHost();
    const prov = createProvisioner(svc, { host, serviceDid: 'did:web:dogpark.space' });
    const { community } = await svc.create({ slug: 'quiet-one', name: 'Quiet', accent: '#bde0fe', listed: false, createdBy: 'did:plc:quiet' });
    await prov.advance(community.id);
    expect(host.records.get(svc.byId(community.id)!.homeGroupDid!)).toBeNull();
  });
});
