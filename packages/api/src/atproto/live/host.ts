/**
 * The group host, as the API calls it. Two ways in:
 *
 * - As a person: a call sent to their own PDS with `atproto-proxy: <host>#atgrp`, which the PDS
 *   signs with service auth for them, so the host checks their roles in the group.
 * - As the group: `getGroupAuth` gives a member a short-lived token, bound to a DPoP key, scoped to
 *   what their roles may write in one space. Writes then go straight to the host, which is the
 *   group's PDS, with `repo` the group.
 */

import { ApiError } from '../../errors.ts';
import type { ActorAgent } from './agents.ts';
import { DpopProver } from './dpop.ts';
import { checked, isXrpcError, originHandler, xrpcProcedure, xrpcQuery, type FetchHandler } from './xrpc.ts';

/** A token to write as the group in one space, for one member. */
export interface GroupWriter {
  /** The OAuth scope the host gave: what this member may write here as the group. */
  scope: string;
  /** Sends `body` with `repo` (the group) and, unless `inSpace` is false, `space` filled in. */
  call(nsid: string, body: Record<string, unknown>, inSpace?: boolean): Promise<Record<string, unknown>>;
}

interface CachedWriter {
  writer: GroupWriter;
  expiresAt: number;
}

/** Tokens last 15 minutes; one used this close to the end could lapse in flight. */
const TOKEN_MARGIN_MS = 60_000;

export class GroupHost {
  private readonly writers = new Map<string, Promise<CachedWriter>>();
  private readonly direct: FetchHandler;

  constructor(
    readonly url: string,
    readonly did: string,
    private readonly now: () => number,
    /** For a host another deployment's group names: the guarded fetch. Our own is called as configured. */
    fetchImpl: typeof fetch = fetch,
  ) {
    this.direct = originHandler(url, fetchImpl);
  }

  private get proxy() {
    return { 'atproto-proxy': `${this.did}#atgrp` };
  }

  /** A query to the host as `agent`, through their PDS. */
  query(agent: ActorAgent, nsid: string, params: Record<string, string | number | undefined>) {
    return xrpcQuery(agent.fetchHandler, nsid, params, this.proxy);
  }

  /** A procedure on the host as `agent`, through their PDS. */
  procedure(agent: ActorAgent, nsid: string, body: Record<string, unknown>) {
    return xrpcProcedure(agent.fetchHandler, nsid, body, this.proxy);
  }

  /** A query anyone may make, straight to the host. */
  publicQuery(nsid: string, params: Record<string, string | number | undefined>) {
    return xrpcQuery(this.direct, nsid, params);
  }

  /** A service-auth token from `agent`'s PDS for one method of the host. */
  async serviceAuth(agent: ActorAgent, lxm: string): Promise<string> {
    const out = await xrpcQuery(agent.fetchHandler, 'com.atproto.server.getServiceAuth', {
      aud: this.did,
      lxm,
      exp: Math.floor(this.now() / 1000) + 60,
    });
    if (typeof out.token !== 'string') throw new ApiError('UpstreamFailure', 'Your server did not vouch for you just now. Try again.');
    return out.token;
  }

  /**
   * A writer for `space` as the group, on `agent`'s roles. Cached per member and space until the
   * token nears its end; `fresh` drops the cached one (after a role change, say).
   */
  async asGroup(agent: ActorAgent, group: string, space: string, fresh = false): Promise<GroupWriter> {
    const first = await this.cachedWriter(agent, group, space, fresh);
    return {
      scope: first.scope,
      // A cached token carries the scope of when it was issued; the space's policy or the member's
      // roles may have grown since (a space just made, a role just given). Ask once more before
      // reporting a missing scope.
      call: async (nsid, body, inSpace) => {
        try {
          return await first.call(nsid, body, inSpace);
        } catch (e) {
          if (fresh || !isXrpcError(e, 'ScopeMissing', 'ScopeMissingError')) throw e;
          const again = await this.cachedWriter(agent, group, space, true);
          return again.call(nsid, body, inSpace);
        }
      },
    };
  }

  private async cachedWriter(agent: ActorAgent, group: string, space: string, fresh: boolean): Promise<GroupWriter> {
    const key = `${agent.did} ${space}`;
    const cached = this.writers.get(key);
    if (cached && !fresh) {
      const hit = await cached.catch(() => undefined);
      if (hit && hit.expiresAt - TOKEN_MARGIN_MS > this.now()) return hit.writer;
    }
    const pending = this.issue(agent, group, space);
    this.writers.set(key, pending);
    pending.catch(() => this.writers.delete(key));
    return (await pending).writer;
  }

  /** Forgets every cached token of `member`, so their next write asks again under their new roles. */
  forget(member: string) {
    for (const key of this.writers.keys()) if (key.startsWith(`${member} `)) this.writers.delete(key);
  }

  private async issue(agent: ActorAgent, group: string, space: string): Promise<CachedWriter> {
    const prover = await DpopProver.create();
    const bearer = `Bearer ${await this.serviceAuth(agent, 'org.atgrp.internal.getGroupAuth')}`;
    const auth = await xrpcProcedure(prover.handler(this.url, () => bearer), 'org.atgrp.internal.getGroupAuth', { group, space });
    const token = auth.accessJwt;
    if (typeof token !== 'string') throw new ApiError('UpstreamFailure', 'The group host did not give a token just now. Try again.');
    const expiresAt = typeof auth.expiresAt === 'string' ? Date.parse(auth.expiresAt) : this.now() + 5 * 60_000;
    const handler = prover.handler(this.url, () => `DPoP ${token}`, token);
    const writer: GroupWriter = {
      scope: typeof auth.scope === 'string' ? auth.scope : '',
      call: (nsid, body, inSpace = true) => xrpcProcedure(handler, nsid, inSpace ? { repo: group, space, ...body } : { repo: group, ...body }),
    };
    return { writer, expiresAt: Number.isFinite(expiresAt) ? expiresAt : this.now() + 5 * 60_000 };
  }

  /** Whether the host answers at all, for health checks and the dev scripts. */
  async health(): Promise<boolean> {
    try {
      await checked('_health', await this.direct('/xrpc/_health', { method: 'GET' }));
      return true;
    } catch {
      return false;
    }
  }
}
