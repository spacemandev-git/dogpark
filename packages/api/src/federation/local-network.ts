/**
 * Two deployments on one machine, for development: their names (`app.onion.internal:2453`,
 * `localhost:2610`) are private by design, so the guarded fetch would refuse them. Outside
 * production, and only there, such a name is taken to mean this machine. The certificate is still
 * checked against the real name (Host and SNI are kept), so a dev network trusts its own CA through
 * `NODE_EXTRA_CA_CERTS`. Used for calls to homes, to their DID documents and to group hosts a
 * DID document names, on both sides of federation.
 */

import { lookup } from 'node:dns/promises';
import { deploymentHost } from '@dogpark/shared';
import type { FetchGuard } from '../embed/ssrf.ts';

/** A name of a development network (`*.internal`, `*.test`, `*.localhost`), port or not. */
export function isLocalName(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return deploymentHost(host, true) === host && deploymentHost(host, false) === null;
}

/**
 * The guard for calls to other deployments: in production nothing beyond the ordinary checks;
 * elsewhere a development network's names resolve to this machine and are let through at any port.
 */
export function localNetworkGuard(local: boolean): FetchGuard {
  if (!local) return {};
  return {
    resolve: async (hostname) => (isLocalName(hostname) ? ['127.0.0.1'] : (await lookup(hostname, { all: true, verbatim: true })).map((r) => r.address)),
    allow: (hostname) => isLocalName(hostname),
  };
}
