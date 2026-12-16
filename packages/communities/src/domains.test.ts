/**
 * Custom domains: who gets a host, how a domain stops working, and that a certificate (which the
 * operator pays for) is asked for only when needed and given up when it no longer is.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, type CommunityService } from './communities.ts';
import { CHALLENGE_LABEL, createDomains, RECHECK_EVERY_MS, type Domains } from './domains.ts';
import { createProvisioner } from './provisioning.ts';
import { createTestDb, FakeCertificates, fakeClock, FakeDns, FakeGroupHost, type TestDb } from './testing.ts';

const DAY = 24 * 60 * 60 * 1000;
const target = { cnames: ['communities.dogpark.space'], addresses: ['203.0.113.7', '2001:db8::7'] };

let t: TestDb;
let svc: CommunityService;
let domains: Domains;
const clock = fakeClock();
const dns = new FakeDns();
const certs = new FakeCertificates();

beforeAll(async () => {
  t = await createTestDb('domains');
  svc = await createCommunities({ db: t.sql, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space', now: clock.now });
  domains = createDomains(svc, { dns, certificates: certs, target });
});
afterAll(() => t.drop());

let n = 0;
async function makeCommunity(slug: string) {
  const { community } = await svc.create({ slug, name: slug, accent: '#caffbf', createdBy: `did:plc:owner${++n}` });
  await createProvisioner(svc, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.space' }).advance(community.id);
  return community.id;
}

/** Puts a claim's TXT record in DNS (adding to what is there) and points the host at us. */
function publish(host: string, token: string) {
  const name = `${CHALLENGE_LABEL}.${host}`;
  dns.txtRecords.set(name, [...(dns.txtRecords.get(name) ?? []), `dogpark-verify=${token}`]);
  dns.cnames.set(host, 'communities.dogpark.space');
}

describe('custom domains', () => {
  test('two communities verifying one domain at once: exactly one gets it', async () => {
    const a = await makeCommunity('verify-a');
    const b = await makeCommunity('verify-b');
    const da = (await domains.add(a, 'shared.example.org')).domain;
    const db = (await domains.add(b, 'shared.example.org')).domain;
    publish('shared.example.org', da.token);
    publish('shared.example.org', db.token);

    const results = await Promise.allSettled([domains.verify(da.id), domains.verify(db.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'domain-taken' });
    const site = svc.siteFor('shared.example.org');
    expect(site.kind).toBe('community');
  });

  test('a pending claim does not block the real owner, and the squatter cannot take it after', async () => {
    const squatter = await makeCommunity('squatter');
    const owner = await makeCommunity('real-owner');
    const s = (await domains.add(squatter, 'club.example.net')).domain;
    const o = (await domains.add(owner, 'club.example.net')).domain;
    publish('club.example.net', o.token);

    expect(await domains.verify(s.id)).toEqual({ ok: false, reason: 'token-missing' });
    expect(await domains.verify(o.id)).toMatchObject({ ok: true });
    expect(svc.byId(owner)!.primaryHost).toBe('club.example.net');
    expect(svc.originOf(owner)).toBe('https://club.example.net');
    await expect(domains.add(await makeCommunity('latecomer'), 'club.example.net')).rejects.toMatchObject({ code: 'domain-taken' });
  });

  test('links switch to the domain only once its certificate is issued', async () => {
    const c = await makeCommunity('slow-cert');
    certs.onRequest = { state: 'pending' };
    const d = (await domains.add(c, 'slow.example.com')).domain;
    publish('slow.example.com', d.token);
    await domains.verify(d.id);
    expect(svc.byId(c)!.primaryHost).toBe('slow-cert.dogpark.space');
    expect(svc.siteFor('slow.example.com')).toMatchObject({ kind: 'community' });
    certs.states.set('slow.example.com', { state: 'issued' });
    await domains.refreshCertificate(d.id);
    expect(svc.byId(c)!.primaryHost).toBe('slow.example.com');
    certs.onRequest = { state: 'issued' };
  });

  test('one custom domain each, unless a site admin allows more', async () => {
    const c = await makeCommunity('one-domain');
    await domains.add(c, 'first.example.com');
    await expect(domains.add(c, 'second.example.com')).rejects.toMatchObject({ code: 'limit' });
    await svc.setLimitOverrides(c, { customDomains: 2 });
    await domains.add(c, 'second.example.com');
  });

  test('the domain limit holds when several are added at once, and when a failed one is verified again', async () => {
    const c = await makeCommunity('greedy');
    const added = await Promise.allSettled(['a', 'b', 'c', 'd'].map((x) => domains.add(c, `${x}.greedy.example.com`)));
    expect(added.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const first = svc.core.domains(c)[0]!;
    publish(first.host, first.token);
    await domains.verify(first.id);
    // It fails; another takes its place; the first then comes back and asks to be verified again.
    await t.sql`UPDATE community_domains SET status = 'failed', is_primary = false WHERE id = ${first.id}`;
    await svc.core.refresh();
    const second = (await domains.add(c, 'other.greedy.example.com')).domain;
    publish(second.host, second.token);
    await domains.verify(second.id);
    await expect(domains.verify(first.id)).rejects.toMatchObject({ code: 'limit' });
    expect(svc.core.domains(c).find((d) => d.id === first.id)!.status).toBe('failed');
  });

  test('the wildcard certificate is asked for only once *.domain points here', async () => {
    const c = await makeCommunity('not-yet');
    const d = (await domains.add(c, 'notyet.example.com')).domain;
    publish('notyet.example.com', d.token);
    await domains.verify(d.id);
    const r = await domains.setUpHandles(d.id);
    expect(r.ready).toBe(false);
    expect(r.records[0]).toMatchObject({ name: '*.notyet.example.com' });
    expect(certs.states.has('*.notyet.example.com')).toBe(false);
    expect(svc.core.domains(c)[0]!.wildcardRequested).toBe(false);
    dns.wildcards.set('notyet.example.com', 'communities.dogpark.space');
    expect((await domains.setUpHandles(d.id)).ready).toBe(true);
    expect(certs.states.has('*.notyet.example.com')).toBe(true);
  });

  test('removing a domain lets go of the member handles under it', async () => {
    const c = await makeCommunity('handing-back');
    const d = (await domains.add(c, 'handing.example.com')).domain;
    publish('handing.example.com', d.token);
    await domains.verify(d.id);
    dns.wildcards.set('handing.example.com', 'communities.dogpark.space');
    await domains.setUpHandles(d.id);
    await t.sql`INSERT INTO social_memberships (group_did, member_did) VALUES (${svc.byId(c)!.homeGroupDid!}, 'did:plc:handholder')`;
    await svc.setMemberHandle(c, 'did:plc:handholder', 'kai');
    await domains.remove(d.id);
    const [r] = await t.sql`SELECT count(*)::int AS n FROM community_handles WHERE handle = 'kai.handing.example.com'`;
    expect(r!.n).toBe(0);
  });

  test('a recheck marks a domain failed only after repeated misses over days', async () => {
    const c = await makeCommunity('flaky');
    const d = (await domains.add(c, 'flaky.example.com')).domain;
    publish('flaky.example.com', d.token);
    await domains.verify(d.id);
    expect(svc.byId(c)!.primaryHost).toBe('flaky.example.com');

    dns.cnames.delete('flaky.example.com');
    // Our resolver being down is not a miss.
    dns.down = true;
    clock.advance(RECHECK_EVERY_MS);
    await domains.recheck();
    dns.down = false;
    expect(svc.core.domains(c)[0]!.misses).toBe(0);

    // Five misses over thirty hours: still verified.
    for (let i = 0; i < 5; i++) {
      clock.advance(RECHECK_EVERY_MS);
      expect((await domains.recheck()).failed).toEqual([]);
    }
    expect(svc.core.domains(c)[0]!.status).toBe('verified');

    // Fixed in time: the count starts again.
    dns.cnames.set('flaky.example.com', 'communities.dogpark.space');
    clock.advance(RECHECK_EVERY_MS);
    await domains.recheck();
    expect(svc.core.domains(c)[0]!.misses).toBe(0);

    dns.cnames.delete('flaky.example.com');
    let failedAt = 0;
    for (let i = 0; i < 20 && !failedAt; i++) {
      clock.advance(RECHECK_EVERY_MS);
      if ((await domains.recheck()).failed.includes(d.id)) failedAt = (i + 1) * RECHECK_EVERY_MS;
    }
    expect(failedAt).toBeGreaterThanOrEqual(3 * DAY);
    expect(svc.byId(c)!.primaryHost).toBe('flaky.dogpark.space');
    expect(svc.siteFor('flaky.example.com')).toEqual({ kind: 'unknown' });
    // Its certificate is given up, not paid for while it answers nothing.
    expect(certs.removed).toContain('flaky.example.com');
    expect(svc.core.domains(c)[0]!.certStatus).toBe('none');
  });
});

describe('certificates', () => {
  test('asked for only once needed, and every one given up again', async () => {
    const c = await makeCommunity('paying');
    const before = domains.counts();
    const d = (await domains.add(c, 'paying.example.com')).domain;
    // A claim anyone can make costs nothing until it is proven.
    expect(certs.states.has('paying.example.com')).toBe(false);
    await expect(domains.refreshCertificate(d.id)).rejects.toMatchObject({ code: 'domain-not-verified' });
    expect(certs.states.has('paying.example.com')).toBe(false);
    expect(domains.counts()).toEqual({ ...before, pending: before.pending + 1 });
    publish('paying.example.com', d.token);
    await domains.verify(d.id);
    expect(certs.states.has('paying.example.com')).toBe(true);
    expect(certs.states.has('*.paying.example.com')).toBe(false);
    expect(domains.counts()).toEqual({ ...before, domains: before.domains + 1 });

    // The wildcard only when member handles are turned on.
    dns.wildcards.set('paying.example.com', 'communities.dogpark.space');
    expect((await domains.setUpHandles(d.id)).ready).toBe(true);
    expect(domains.counts().wildcards).toBe(before.wildcards + 1);
    await t.sql`INSERT INTO social_memberships (group_did, member_did) VALUES (${svc.byId(c)!.homeGroupDid!}, 'did:plc:member')`;
    expect(await svc.setMemberHandle(c, 'did:plc:member', 'Sam')).toBe('sam.paying.example.com');
    expect(svc.handleFor('SAM.paying.example.com')).toBe('did:plc:member');

    // Turned off: the wildcard goes, and so do the handles under it.
    await domains.turnOffHandles(d.id);
    expect(certs.removed).toContain('*.paying.example.com');
    expect(svc.handleFor('sam.paying.example.com')).toBeNull();
    expect(domains.counts().wildcards).toBe(before.wildcards);

    // A community cannot be deleted with certificates still held; removing its domains gives them up.
    await domains.setUpHandles(d.id);
    await expect(svc.remove(c)).rejects.toMatchObject({ code: 'conflict' });
    certs.removed.length = 0;
    // The provider is down: the domain goes anyway, and its certificates are given up later.
    certs.failRemove = true;
    await domains.remove(d.id);
    expect(certs.removed).toEqual([]);
    certs.failRemove = false;
    await domains.releaseCertificates();
    await domains.releaseCertificates();
    expect(certs.removed.sort()).toEqual(['*.paying.example.com', 'paying.example.com']);
    await svc.remove(c);
    expect(domains.counts()).toEqual(before);
  });
});
