/**
 * The outside world this package talks to, as interfaces: DNS, certificates and the group host.
 * The app supplies the group host and certificate implementations; DNS has a real one here
 * (node:dns) and every interface has a fake for tests in `testing.ts`.
 */

import { Resolver } from 'node:dns/promises';
import type { Did } from './types.ts';
import type { CommunityRecord } from './record.ts';

// --- DNS -------------------------------------------------------------------------------------

/** DNS could not answer (timeout, server failure): not evidence either way. */
export class DnsUnavailable extends Error {}

export interface DnsResolver {
  /** TXT records at `name`, each one's strings joined. Empty when there are none. */
  txt(name: string): Promise<string[]>;
  /** The CNAME target at `name`, lowercase without the trailing dot, or null. */
  cname(name: string): Promise<string | null>;
  /** A and AAAA addresses `name` resolves to, after any CNAME chain. Empty when none. */
  addresses(name: string): Promise<string[]>;
}

const ABSENT = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME']);

/** The real resolver, through the system's DNS servers. */
export function nodeDns(options: { timeoutMs?: number; servers?: string[] } = {}): DnsResolver {
  const r = new Resolver({ timeout: options.timeoutMs ?? 5000, tries: 2 });
  if (options.servers) r.setServers(options.servers);
  async function ask<T>(fn: () => Promise<T>, empty: T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      if (ABSENT.has(code)) return empty;
      throw new DnsUnavailable(`DNS lookup failed: ${code || 'error'}`);
    }
  }
  return {
    txt: (name) => ask(async () => (await r.resolveTxt(name)).map((chunks) => chunks.join('')), [] as string[]),
    cname: (name) =>
      ask(async () => {
        const [first] = await r.resolveCname(name);
        return first ? first.toLowerCase().replace(/\.$/, '') : null;
      }, null as string | null),
    addresses: async (name) => {
      const [v4, v6] = await Promise.all([
        ask(() => r.resolve4(name), [] as string[]),
        ask(() => r.resolve6(name), [] as string[])
      ]);
      return [...v4, ...v6];
    }
  };
}

/** Where a custom domain must point: a CNAME to one of `cnames`, or only to our addresses. */
export interface DomainTarget {
  cnames: readonly string[];
  addresses: readonly string[];
}

// --- Certificates ----------------------------------------------------------------------------

export type CertificateState = 'none' | 'pending' | 'issued' | 'failed';

export interface DnsRecord {
  type: 'CNAME' | 'TXT' | 'A' | 'AAAA';
  name: string;
  value: string;
}

export interface CertificateInfo {
  state: CertificateState;
  /** The provider's own words when it failed, for the admin page and the logs. */
  detail?: string;
  /** Records the community must add for this certificate (a wildcard needs a DNS challenge). */
  records?: DnsRecord[];
}

/**
 * TLS certificates for custom domains (Fly's certificate API in production). Each call may be
 * repeated: requesting a certificate that exists answers its state.
 */
export interface Certificates {
  request(host: string): Promise<CertificateInfo>;
  check(host: string): Promise<CertificateInfo>;
  remove(host: string): Promise<void>;
}

/** What a community admin is told about a certificate. */
export function certificateMessage(state: CertificateState): string {
  switch (state) {
    case 'none':
      return 'No certificate yet. One is requested as soon as the domain is verified.';
    case 'pending':
      return 'Getting a certificate. This usually takes a few minutes after the DNS records are in place.';
    case 'issued':
      return 'Secure connection ready.';
    case 'failed':
      return 'The certificate could not be issued. Check that the DNS records below are exactly as shown, then try again.';
  }
}

// --- The group host --------------------------------------------------------------------------

/**
 * What provisioning asks of the group host (the app implements it). Every method is safe to call
 * again after a failure or a crash.
 */
export interface ProvisioningHost {
  /**
   * The group made earlier under `key`, if there is one and its setup finished. One that was cut
   * short is no use to anybody: it is deleted if it can be, as `createdBy`, and the answer is null.
   */
  findGroup(input: { key: string; createdBy: Did }): Promise<Did | null>;
  /**
   * Makes the home group and answers its DID. `key` names this one try: a group host that has seen
   * it may refuse it for good, so a failed try is never made again under the same key.
   */
  createGroup(input: { key: string; name: string; description: string; createdBy: Did }): Promise<Did>;
  /** Gives the group this handle. Setting the handle it already has succeeds. */
  setHandle(groupDid: Did, handle: string): Promise<void>;
  /** Writes the public community record in the home group's repo, or removes it when null. */
  putCommunityRecord(groupDid: Did, record: CommunityRecord | null): Promise<void>;
}
