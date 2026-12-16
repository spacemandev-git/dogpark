/**
 * Which group host a group lives on, and which deployment it says it belongs to.
 *
 * Our own groups are on our own group host, and are found in the index without asking anybody:
 * they behave exactly as before. A group of another deployment (docs/federation.md) can be on any
 * host. Its DID document names that host as its PDS, and calls about it (joining, leaving,
 * invites, reports) go there, through the member's PDS with `atproto-proxy: did:web:<host>#atgrp`.
 *
 * `deploymentOf` reads the group's public `space.dogpark.home/self` record, without signing in,
 * from that same host. Only the group's admins can write it, so an app believes it over a home
 * that claims a group.
 */

import { isDid, NSID, SELF, serviceDidOf } from '@dogpark/shared';
import { GroupHost } from './host.ts';
import { originHandler, xrpcQuery } from './xrpc.ts';

export interface GroupHostsDeps {
  /** Our own group host. */
  own: GroupHost;
  /** Whether a group is one of ours (in the index): no lookup is made for it. */
  isOwn(groupDid: string): boolean;
  /** The DID document of `did`, through the guarded fetch. */
  resolveDid(did: string): Promise<unknown>;
  /** The guarded fetch, for hosts other people's DID documents name. */
  fetch: typeof fetch;
  now: () => number;
}

export interface GroupHosts {
  hostOf(groupDid: string): Promise<GroupHost>;
  deploymentOf(groupDid: string): Promise<string | null>;
}

/** A group moves host rarely; its home record changes about as rarely. Failures are asked again sooner. */
const HOST_TTL_MS = 10 * 60_000;
const DEPLOYMENT_TTL_MS = 5 * 60_000;
const MISS_TTL_MS = 60_000;
const CACHE_MAX = 5_000;

/** The PDS endpoint a DID document names: for a group, its group host. */
export function pdsOf(doc: unknown): string | null {
  const services = (doc as { service?: unknown } | null)?.service;
  if (!Array.isArray(services)) return null;
  for (const raw of services) {
    const s = (raw ?? {}) as Record<string, unknown>;
    if (typeof s.id !== 'string' || !s.id.endsWith('#atproto_pds') || typeof s.serviceEndpoint !== 'string') continue;
    try {
      const url = new URL(s.serviceEndpoint);
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
      return url.origin;
    } catch {
      return null;
    }
  }
  return null;
}

class TtlCache<T> {
  private readonly entries = new Map<string, { value: Promise<T>; until: number }>();
  constructor(private readonly now: () => number) {}

  get(key: string, make: () => Promise<T>, ttl: (value: T | undefined) => number): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.until > this.now()) return hit.value;
    if (this.entries.size >= CACHE_MAX) this.entries.clear();
    const value = make();
    // While it is asked, callers share the one request.
    const entry = { value, until: Number.POSITIVE_INFINITY };
    this.entries.set(key, entry);
    value.then(
      (v) => (entry.until = this.now() + ttl(v)),
      () => this.entries.delete(key),
    );
    return value;
  }
}

export function createGroupHosts(deps: GroupHostsDeps): GroupHosts {
  const { own, now } = deps;
  const hosts = new Map<string, GroupHost>([[own.url.replace(/\/$/, ''), own]]);
  const urls = new TtlCache<string>(now);
  const deployments = new TtlCache<string | null>(now);

  const urlOf = (groupDid: string): Promise<string> =>
    urls.get(
      groupDid,
      async () => {
        const url = pdsOf(await deps.resolveDid(groupDid));
        if (!url) throw new Error('The group’s DID document names no host.');
        return url;
      },
      () => HOST_TTL_MS,
    );

  return {
    async hostOf(groupDid) {
      if (deps.isOwn(groupDid) || !isDid(groupDid)) return own;
      const url = await urlOf(groupDid);
      const origin = new URL(own.url).origin;
      if (url === origin) return own;
      let host = hosts.get(url);
      if (!host) {
        host = new GroupHost(url, serviceDidOf(new URL(url).host), now, deps.fetch);
        if (hosts.size > CACHE_MAX) hosts.clear();
        hosts.set(url, host);
      }
      return host;
    },

    deploymentOf(groupDid) {
      if (!isDid(groupDid)) return Promise.resolve(null);
      return deployments.get(
        groupDid,
        async () => {
          try {
            const url = deps.isOwn(groupDid) ? own.url : await urlOf(groupDid);
            const handler = deps.isOwn(groupDid) ? originHandler(url) : originHandler(url, deps.fetch);
            const out = await xrpcQuery(handler, 'com.atproto.repo.getRecord', { repo: groupDid, collection: NSID.groupHome, rkey: SELF });
            const value = (out.value ?? {}) as Record<string, unknown>;
            return value.$type === NSID.groupHome && typeof value.service === 'string' && value.service.startsWith('did:web:') ? value.service : null;
          } catch {
            return null;
          }
        },
        (v) => (v === null ? MISS_TTL_MS : DEPLOYMENT_TTL_MS),
      );
    },
  };
}
