/**
 * Custom domains: who gets a host, how a domain stops working, and what happens to it and to
 * member handles on it when the plan that allowed it ends.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, HANDLE_LAPSE_MS, type CommunityService } from './communities.ts';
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
async function plusCommunity(slug: string) {
  const { community } = await svc.create({ slug, name: slug, accent: '#caffbf', createdBy: `did:plc:owner${++n}` });
  await createProvisioner(svc, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.space' }).advance(community.id);
  await svc.setPlan(community.id, 'plus');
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
    const a = await plusCommunity('verify-a');
    const b = await plusCommunity('verify-b');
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
    const squatter = await plusCommunity('squatter');
    const owner = await plusCommunity('real-owner');
    const s = (await domains.add(squatter, 'club.example.net')).domain;
    const o = (await domains.add(owner, 'club.example.net')).domain;
    publish('club.example.net', o.token);

    expect(await domains.verify(s.id)).toEqual({ ok: false, reason: 'token-missing' });
    expect(await domains.verify(o.id)).toMatchObject({ ok: true });
    expect(svc.byId(owner)!.primaryHost).toBe('club.example.net');
    expect(svc.originOf(owner)).toBe('https://club.example.net');
    await expect(domains.add(await plusCommunity('latecomer'), 'club.example.net')).rejects.toMatchObject({ code: 'domain-taken' });
  });

  test('links switch to the domain only once its certificate is issued', async () => {
    const c = await plusCommunity('slow-cert');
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

  test('the free plan has no custom domain', async () => {
    const { community } = await svc.create({ slug: 'free-domain', name: 'F', accent: '#caffbf', createdBy: 'did:plc:freedomain' });
    await expect(domains.add(community.id, 'free.example.com')).rejects.toMatchObject({ code: 'limit' });
  });

  test('a recheck marks a domain failed only after repeated misses over days', async () => {
    const c = await plusCommunity('flaky');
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
  });
});

describe('after the plan ends', () => {
  test('the domain redirects to the subdomain, and member handles run out after 90 days', async () => {
    const c = await plusCommunity('lapsing');
    const d = (await domains.add(c, 'lapsing.example.com')).domain;
    publish('lapsing.example.com', d.token);
    await domains.verify(d.id);
    dns.wildcards.set('lapsing.example.com', 'communities.dogpark.space');
    expect((await domains.setUpHandles(d.id)).ready).toBe(true);
    const handle = await svc.setMemberHandle(c, 'did:plc:member', 'Sam');
    expect(handle).toBe('sam.lapsing.example.com');
    expect(svc.handleFor('SAM.lapsing.example.com')).toBe('did:plc:member');

    await svc.setPlan(c, 'free');
    expect(svc.siteFor('lapsing.example.com')).toMatchObject({ kind: 'community', redirectTo: 'https://lapsing.dogpark.space' });
    expect(svc.byId(c)!.primaryHost).toBe('lapsing.dogpark.space');
    clock.advance(HANDLE_LAPSE_MS - DAY);
    expect(svc.handleFor('sam.lapsing.example.com')).toBe('did:plc:member');
    clock.advance(2 * DAY);
    expect(svc.handleFor('sam.lapsing.example.com')).toBeNull();

    // Paying again brings both back.
    await svc.setPlan(c, 'plus');
    expect(svc.siteFor('lapsing.example.com')).toEqual({ kind: 'community', community: svc.byId(c)! });
    expect(svc.handleFor('sam.lapsing.example.com')).toBe('did:plc:member');
  });
});
