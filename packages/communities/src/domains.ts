/**
 * Custom domains: add, verify, make primary, remove, and the periodic recheck. A domain is
 * verified by a TXT record holding a random token and by the host pointing at us; only then does it
 * answer as the community. Anyone may hold a pending claim on any host, so a squatter's claim never
 * blocks the owner: the first to prove control gets it, and the database's unique index on
 * verified hosts settles a race.
 *
 * Member handles (`name.their.domain`) additionally need `*.their.domain` pointing at us and a
 * wildcard certificate; `setUpHandles` checks both.
 *
 * Certificates cost the operator money each month (a wildcard about ten times a plain one), and
 * anyone can add a domain. So a certificate is requested only once a domain is verified and points
 * at us, a wildcard only when an admin turns member handles on, and both are given up when the
 * domain is removed, turns handles off, or finally fails its rechecks. Deleting a community removes
 * its domains first (`remove` on each).
 *
 * Browser sessions made on a domain are tied to its row (`src/lib/server/core/sessions.ts`): they
 * stop at the first recheck that misses and work again once one passes, and they and any hand-off
 * codes for the host are deleted when the domain is removed or finally fails. A domain that changes
 * hands must never sign its next holder in as the people who used it.
 */

import { randomBytes } from 'node:crypto';
import { CommunityError, type CommunityService, type DomainRow, type Tx } from './communities.ts';
import { checkDomain } from './names.ts';
import { DnsUnavailable, type Certificates, type CertificateInfo, type DnsRecord, type DnsResolver, type DomainTarget } from './ports.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The TXT record's name and value prefix. */
export const CHALLENGE_LABEL = '_dogpark-challenge';
const TOKEN_PREFIX = 'dogpark-verify=';

/** A verified domain is marked failed only after this many misses spread over at least this long. */
export const RECHECK_MISSES = 3;
export const RECHECK_FAILING_FOR_MS = 3 * DAY;
export const RECHECK_EVERY_MS = 6 * HOUR;
/**
 * A domain whose DNS cannot be asked (SERVFAIL, timeouts) is given the benefit of the doubt for
 * this long since its last answer; after that each try counts as a miss. Otherwise a domain owner
 * whose servers fail only our resolver's questions would never be rechecked at all.
 */
export const DNS_UNAVAILABLE_GRACE_MS = DAY;

export type VerifyResult =
  | { ok: true; domain: DomainRow }
  | { ok: false; reason: 'token-missing' | 'not-pointing' | 'dns-unavailable' };

/** How many certificates the operator is paying for, across every community. */
export interface CertificateCounts {
  /** Verified domains with a certificate requested or issued. */
  domains: number;
  /** Wildcard certificates requested for member handles. */
  wildcards: number;
  /** Claims not yet verified: these cost nothing. */
  pending: number;
}

export interface Domains {
  /** Starts a claim. Answers the records the community must add. */
  add(communityId: string, input: string): Promise<{ domain: DomainRow; records: DnsRecord[] }>;
  records(domain: DomainRow): DnsRecord[];
  verify(domainId: string): Promise<VerifyResult>;
  /** Asks the certificate provider again and stores what it says. */
  refreshCertificate(domainId: string): Promise<CertificateInfo>;
  /** Links are built from this host once its certificate is issued. */
  makePrimary(domainId: string): Promise<void>;
  /** Removes the domain and gives up its certificates. */
  remove(domainId: string): Promise<void>;
  /** Checks `*.<host>` and requests the wildcard certificate member handles need. */
  setUpHandles(domainId: string): Promise<{ ready: boolean; records: DnsRecord[]; certificate: CertificateInfo }>;
  /** Stops member handles under the domain and gives up the wildcard certificate. */
  turnOffHandles(domainId: string): Promise<void>;
  /** For the site admin's page. */
  counts(): CertificateCounts;
  /** Run from a timer: tries again to give up certificates the provider has not deleted yet. */
  releaseCertificates(): Promise<void>;
  /** Run from a timer: rechecks verified domains not checked for `RECHECK_EVERY_MS`. */
  recheck(): Promise<{ checked: number; failed: string[] }>;
}

export function createDomains(
  service: CommunityService,
  opts: { dns: DnsResolver; certificates: Certificates; target: DomainTarget; ownDomains?: readonly string[] }
): Domains {
  const { db, now, log } = service.core;
  const own = () => [...service.core.ownDomains(), ...(opts.ownDomains ?? [])];

  function find(domainId: string): DomainRow {
    for (const c of service.all()) {
      const d = service.core.domains(c.id).find((x) => x.id === domainId);
      if (d) return d;
    }
    throw new CommunityError('not-found', 'No such domain.');
  }

  function pointRecords(host: string): DnsRecord[] {
    // An apex cannot hold a CNAME, so it gets our addresses; any other name gets the CNAME.
    const isApex = host.split('.').length === 2;
    if (isApex || opts.target.cnames.length === 0) {
      return opts.target.addresses.map((a) => ({ type: a.includes(':') ? 'AAAA' : 'A', name: host, value: a }) as DnsRecord);
    }
    return [{ type: 'CNAME', name: host, value: opts.target.cnames[0]! }];
  }

  async function pointsAtUs(host: string): Promise<boolean> {
    const cname = await opts.dns.cname(host);
    if (cname && opts.target.cnames.includes(cname)) return true;
    const addrs = await opts.dns.addresses(host);
    // Every address must be ours: a round robin that is half someone else's would serve half the
    // requests elsewhere.
    return addrs.length > 0 && addrs.every((a) => opts.target.addresses.includes(a));
  }

  async function hasToken(d: DomainRow): Promise<boolean> {
    const txt = await opts.dns.txt(`${CHALLENGE_LABEL}.${d.host}`);
    return txt.some((t) => t.trim() === `${TOKEN_PREFIX}${d.token}`);
  }

  async function storeCert(d: DomainRow, info: CertificateInfo) {
    await db`
      UPDATE community_domains SET cert_status = ${info.state}, cert_detail = ${(info.detail ?? '').slice(0, 500)}
       WHERE id = ${d.id}
    `;
  }

  /** Asks for a certificate, which is then not one to give up any more. */
  async function requestCertificate(host: string): Promise<CertificateInfo> {
    await db`DELETE FROM community_certificate_releases WHERE host = ${host}`;
    return opts.certificates.request(host);
  }

  /** Ends everyone's sign-in on a host that is no longer this community's, in the change that says so. */
  async function endSessions(tx: Tx, host: string) {
    await tx`DELETE FROM sessions WHERE host = ${host}`;
    await tx`DELETE FROM handoff_codes WHERE host = ${host}`;
  }

  /** Notes, with the change that makes them useless, certificates to give up. */
  async function noteRelease(tx: Tx, hosts: string[]) {
    for (const host of hosts) {
      await tx`INSERT INTO community_certificate_releases (host, since) VALUES (${host}, ${new Date(now())}) ON CONFLICT (host) DO NOTHING`;
    }
  }

  /** Gives up what is noted. A failure is logged and tried again by the timer: the domain is gone either way. */
  async function releaseCertificates() {
    for (const { host } of await db<{ host: string }[]>`SELECT host FROM community_certificate_releases ORDER BY since LIMIT 100`) {
      try {
        await opts.certificates.remove(host);
        await db`DELETE FROM community_certificate_releases WHERE host = ${host}`;
      } catch (err) {
        log('communities: certificate removal failed', { host, error: String(err) });
      }
    }
  }

  // A verified domain counts even when nothing was recorded: the request may have reached the
  // provider and its answer been lost. Giving up one that does not exist is harmless.
  const certificatesOf = (d: DomainRow) => [
    ...(d.status === 'verified' || d.certStatus !== 'none' ? [d.host] : []),
    ...(d.wildcardRequested ? [`*.${d.host}`] : [])
  ];

  const domains: Domains = {
    async add(cid, input) {
      if (!service.byId(cid)) throw new CommunityError('not-found', 'No such community.');
      const checked = checkDomain(input, own());
      if (!checked.ok) throw new CommunityError('domain-invalid', `Domain refused: ${checked.problem}`, { problem: checked.problem });
      const host = checked.host;
      const existing = service.core.domains(cid).find((d) => d.host === host);
      if (existing) return { domain: existing, records: domains.records(existing) };
      const holder = service.siteFor(host);
      if (holder.kind === 'community' && holder.community.id !== cid) throw new CommunityError('domain-taken', 'Another community uses that domain.');
      // Checked and written under one lock, so several adds at once cannot pass the limit together.
      await db.begin(async (tx) => {
        const allowed = await service.checkInTx(tx, cid, 'customDomains');
        if (!allowed.ok) throw new CommunityError('limit', 'This community already has as many custom domains as it may have.', allowed);
        await tx`
          INSERT INTO community_domains (community_id, host, token, created_at)
          VALUES (${cid}, ${host}, ${randomBytes(18).toString('base64url')}, ${new Date(now())})
          ON CONFLICT (community_id, host) DO NOTHING
        `;
      });
      await service.core.refresh();
      const domain = service.core.domains(cid).find((d) => d.host === host)!;
      return { domain, records: domains.records(domain) };
    },

    records(d) {
      return [{ type: 'TXT', name: `${CHALLENGE_LABEL}.${d.host}`, value: `${TOKEN_PREFIX}${d.token}` }, ...pointRecords(d.host)];
    },

    async verify(domainId) {
      const d = find(domainId);
      if (d.status === 'verified') return { ok: true, domain: d };
      try {
        if (!(await hasToken(d))) return { ok: false, reason: 'token-missing' };
        if (!(await pointsAtUs(d.host))) return { ok: false, reason: 'not-pointing' };
      } catch (err) {
        if (err instanceof DnsUnavailable) return { ok: false, reason: 'dns-unavailable' };
        throw err;
      }
      const t = new Date(now());
      try {
        await db.begin(async (tx) => {
          // A failed domain does not count toward the limit, so verifying it again is one more:
          // otherwise "let one fail, add another, verify the first again" passes the limit.
          const allowed = await service.checkInTx(tx, d.communityId, 'customDomains', d.status === 'failed' ? 1 : 0);
          if (!allowed.ok) throw new CommunityError('limit', 'This community already has as many custom domains as it may have.', allowed);
          await tx`
            UPDATE community_domains
               SET status = 'verified', verified_at = ${t}, last_checked_at = ${t}, misses = 0, failing_since = NULL
             WHERE id = ${d.id}
          `;
          // The first verified domain becomes the primary; links switch to it once its certificate is issued.
          await tx`
            UPDATE community_domains SET is_primary = true
             WHERE id = ${d.id}
               AND NOT EXISTS (SELECT 1 FROM community_domains o WHERE o.community_id = ${d.communityId} AND o.is_primary)
          `;
        });
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          await service.core.refresh();
          throw new CommunityError('domain-taken', 'Another community verified that domain first.');
        }
        throw err;
      }
      log('communities: domain verified', { communityId: d.communityId, host: d.host });
      try {
        await storeCert(d, await requestCertificate(d.host));
      } catch (err) {
        // The domain is ours either way; the certificate is asked for again by refreshCertificate.
        log('communities: certificate request failed', { host: d.host, error: String(err) });
      }
      await service.core.refresh();
      return { ok: true, domain: find(domainId) };
    },

    async refreshCertificate(domainId) {
      const d = find(domainId);
      // Anyone can claim a domain, and a certificate is paid for: never one for a domain not proven.
      if (d.status !== 'verified') throw new CommunityError('domain-not-verified', 'Verify the domain first.');
      const info = d.certStatus === 'none' ? await requestCertificate(d.host) : await opts.certificates.check(d.host);
      await storeCert(d, info);
      await service.core.refresh();
      return info;
    },

    async makePrimary(domainId) {
      const d = find(domainId);
      if (d.status !== 'verified') throw new CommunityError('domain-not-verified', 'Verify the domain first.');
      await db.begin(async (tx) => {
        await tx`UPDATE community_domains SET is_primary = false WHERE community_id = ${d.communityId} AND is_primary AND id <> ${d.id}`;
        await tx`UPDATE community_domains SET is_primary = true WHERE id = ${d.id}`;
      });
      await service.core.refresh();
    },

    async remove(domainId) {
      const d = find(domainId);
      await db.begin(async (tx) => {
        await tx`DELETE FROM community_domains WHERE id = ${d.id}`;
        // Member handles under it stop resolving; removing them frees the names for whoever has the domain next.
        await tx`DELETE FROM community_handles WHERE community_id = ${d.communityId} AND handle LIKE ${'%.' + d.host.replace(/[%_\\]/g, '\\$&')}`;
        if (d.status === 'verified') await endSessions(tx, d.host);
        await noteRelease(tx, certificatesOf(d));
      });
      await service.core.refresh();
      await releaseCertificates();
    },

    async turnOffHandles(domainId) {
      const d = find(domainId);
      await db.begin(async (tx) => {
        await tx`UPDATE community_domains SET handles_ready = false, wildcard_requested = false WHERE id = ${d.id}`;
        // Handles under it would stop resolving anyway; removing them frees the names.
        await tx`DELETE FROM community_handles WHERE community_id = ${d.communityId} AND handle LIKE ${'%.' + d.host.replace(/[%_\\]/g, '\\$&')}`;
        if (d.wildcardRequested) await noteRelease(tx, [`*.${d.host}`]);
      });
      await service.core.refresh();
      await releaseCertificates();
    },

    releaseCertificates,

    counts() {
      const out: CertificateCounts = { domains: 0, wildcards: 0, pending: 0 };
      for (const c of service.all()) {
        for (const d of service.core.domains(c.id)) {
          if (d.status === 'pending') out.pending++;
          if (d.status === 'verified' && d.certStatus !== 'none') out.domains++;
          if (d.wildcardRequested) out.wildcards++;
        }
      }
      return out;
    },

    async setUpHandles(domainId) {
      const d = find(domainId);
      if (d.status !== 'verified') throw new CommunityError('domain-not-verified', 'Verify the domain first.');
      const records: DnsRecord[] = opts.target.cnames[0]
        ? [{ type: 'CNAME', name: `*.${d.host}`, value: opts.target.cnames[0] }]
        : opts.target.addresses.map((a) => ({ type: a.includes(':') ? 'AAAA' : 'A', name: `*.${d.host}`, value: a }) as DnsRecord);
      let pointing = false;
      try {
        // A name nobody would make by hand, so only a wildcard answers it.
        pointing = await pointsAtUs(`probe-${randomBytes(6).toString('hex')}.${d.host}`);
      } catch (err) {
        if (!(err instanceof DnsUnavailable)) throw err;
      }
      // A wildcard costs about ten plain certificates: asked for only once `*.<host>` points here.
      if (!pointing) {
        const certificate: CertificateInfo = d.wildcardRequested ? await opts.certificates.check(`*.${d.host}`) : { state: 'none' };
        await db`UPDATE community_domains SET handles_ready = false WHERE id = ${d.id}`;
        await service.core.refresh();
        return { ready: false, records, certificate };
      }
      // Noted before asking, so a crash between the two still leaves it to be given up.
      if (!d.wildcardRequested) await db`UPDATE community_domains SET wildcard_requested = true WHERE id = ${d.id}`;
      const certificate = await requestCertificate(`*.${d.host}`);
      const ready = pointing && certificate.state === 'issued';
      await db`UPDATE community_domains SET handles_ready = ${ready} WHERE id = ${d.id}`;
      await service.core.refresh();
      return { ready, records: [...records, ...(certificate.records ?? [])], certificate };
    },

    async recheck() {
      const t = now();
      const due: DomainRow[] = [];
      for (const c of service.all()) {
        for (const d of service.core.domains(c.id)) {
          if (d.status === 'verified' && (d.lastCheckedAt === null || t - d.lastCheckedAt >= RECHECK_EVERY_MS)) due.push(d);
        }
      }
      const failed: string[] = [];
      for (const d of due) {
        let ok: boolean;
        try {
          ok = (await hasToken(d)) && (await pointsAtUs(d.host));
        } catch (err) {
          if (!(err instanceof DnsUnavailable)) throw err;
          // Our DNS having a bad moment says nothing about theirs, for a while
          // (`DNS_UNAVAILABLE_GRACE_MS`); `last_checked_at` is left as it was, so it is tried again soon.
          if (d.lastCheckedAt !== null && t - d.lastCheckedAt < DNS_UNAVAILABLE_GRACE_MS) continue;
          ok = false;
        }
        const at = new Date(t);
        if (ok) {
          await db`UPDATE community_domains SET misses = 0, failing_since = NULL, last_checked_at = ${at} WHERE id = ${d.id}`;
          continue;
        }
        const misses = d.misses + 1;
        const since = d.failingSince ?? t;
        if (misses >= RECHECK_MISSES && t - since >= RECHECK_FAILING_FOR_MS) {
          // It stops answering as the community. Its certificates are given up; verifying it
          // again asks for a new one.
          await db.begin(async (tx) => {
            await tx`
              UPDATE community_domains SET status = 'failed', is_primary = false, handles_ready = false,
                     wildcard_requested = false, cert_status = 'none', cert_detail = '',
                     misses = ${misses}, last_checked_at = ${at}
               WHERE id = ${d.id}
            `;
            await endSessions(tx, d.host);
            await noteRelease(tx, certificatesOf(d));
          });
          failed.push(d.id);
          log('communities: domain failed its rechecks', { communityId: d.communityId, host: d.host });
        } else {
          await db`
            UPDATE community_domains SET misses = ${misses}, failing_since = ${new Date(since)}, last_checked_at = ${at}
             WHERE id = ${d.id}
          `;
        }
      }
      await service.core.refresh();
      if (failed.length) await releaseCertificates();
      return { checked: due.length, failed };
    }
  };
  return domains;
}
