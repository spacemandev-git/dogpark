/**
 * The app's side of groups across deployments (docs/federation.md), for this app's own members:
 *
 * - `/remote/<home host>/<path>`: their requests to a home, passed on (`proxy.ts`);
 * - `GET/POST/DELETE /api/federation/groups`: the groups of other deployments they added here;
 * - `GET /api/federation/lookup?q=`: a community, a link to a group, or a group's handle, asked at
 *   its home before adding;
 * - `GET /api/federation/directory`: the communities of the deployments this app lists (`FEDERATION_PEERS`).
 *
 * Pictures the browser gets are paths on this app, never another server's address, so a member's
 * browser talks to nobody but its own app.
 */

import { Hono, type Context } from 'hono';
import {
  FEDERATION_NSID,
  hostOfService,
  isDid,
  isHandle,
  JOIN_POLICIES,
  normalizeHandle,
  REMOTE_GROUPS_MAX,
  REMOTE_HOMES_MAX,
  REMOTE_PREFIX,
  serviceDidOf,
  VISIBILITIES,
  type FederationCommunity,
  type FederationGroup,
  type GetCommunityResponse,
  type RemoteCommunity,
  type RemoteDirectoryResponse,
  type RemoteGroup,
  type RemoteGroupsResponse,
  type RemoteLookup,
} from '@dogpark/shared';
import type { AppEnv, AuthMiddleware, Deps } from '../../context.ts';
import { ApiError, conflict, invalid, notFound } from '../../errors.ts';
import { RateLimiter } from '../../http/rate-limit.ts';
import { readJson } from '../../http/validate.ts';
import { createHomeClient, misbehaved, type Described, type HomeClient } from './client.ts';
import { proxyRemote, termsAnswer } from './proxy.ts';
import { createHomeSessions, TermsNeeded, type HomeSessions } from './sessions.ts';
import type { AddedGroupRow, FederationStore } from './store.ts';

/** Lookups make us call a host the person chose: a few a minute is plenty for a person typing. */
const LOOKUPS = { limit: 10, windowMs: 60_000 };
/** Requests to homes they have no group of, for the same reason; a page of a group makes a dozen. */
const BROWSING = { limit: 240, windowMs: 60_000 };
const DIRECTORY_TTL_MS = 10 * 60_000;

export interface FederationAppOptions {
  store: FederationStore;
  /** A fake home's fetch, for tests. Default: the guarded fetch. */
  fetch?: typeof fetch;
  /** The client itself, for tests that make their own. */
  client?: HomeClient;
}

export interface FederationApp {
  routes(auth: AuthMiddleware): Hono<AppEnv>;
  /** Sign-out and bans: their sessions at other deployments end, and their streams there. */
  signedOut(event: { did: string; sessionId: string | null }): void;
  readonly sessions: HomeSessions;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);

export function createFederationApp(deps: Deps, options: FederationAppOptions): FederationApp {
  const { config, gateway, now, log } = deps;
  const { store } = options;
  const publicUrl = new URL(config.publicUrl);
  const own = publicUrl.host;
  const local = config.env !== 'production';
  const client = options.client ?? createHomeClient({ local, now, ...(options.fetch ? { fetch: options.fetch } : {}) });
  const lookups = new RateLimiter(LOOKUPS, now);
  const browsing = new RateLimiter(BROWSING, now);

  const sessions = createHomeSessions({
    client,
    gateway,
    app: serviceDidOf(own),
    secrets: deps.secrets,
    now,
    log,
    termsOf: (did, home) => store.termsOf(did, home),
    profileOf(did) {
      const user = deps.index.getUser(did);
      const avatar = user?.avatarUrl ?? '';
      // A path of ours, made absolute: the home shows it beside the person's name.
      const avatarUrl = avatar && publicUrl.protocol === 'https:' ? new URL(avatar, publicUrl).href : '';
      return { displayName: user?.displayName || user?.handle || '', avatarUrl };
    },
  });

  /** A picture a home named, as a path on this app. */
  const picture = (home: string, raw: unknown): string => {
    if (typeof raw !== 'string' || !raw) return '';
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return '';
    }
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    if (url.host === home && /^\/(?:avatars|media)\/[^/]+(?:\/thumb)?$/.test(url.pathname)) return `${REMOTE_PREFIX}/${home}${url.pathname}${url.search}`;
    return `/api/embed/image?url=${encodeURIComponent(url.href)}`;
  };

  const parseGroup = (home: string, v: unknown): FederationGroup | null => {
    const g = (v ?? {}) as Record<string, unknown>;
    if (!isDid(g.did) || typeof g.handle !== 'string') return null;
    const visibility = VISIBILITIES.find((x) => x === g.visibility) ?? 'private';
    const joinPolicy = JOIN_POLICIES.find((x) => x === g.joinPolicy) ?? 'approval';
    const community = typeof g.community === 'string' ? client.hostOf(g.community) : null;
    return {
      did: g.did,
      handle: normalizeHandle(str(g.handle, 253)),
      name: str(g.name, 640) || str(g.handle, 253),
      description: str(g.description, 3000),
      avatarUrl: picture(home, g.avatarUrl),
      visibility,
      joinPolicy,
      memberCount: num(g.memberCount),
      community,
    };
  };

  const parseCommunity = (home: string, v: unknown): FederationCommunity | null => {
    const c = (v ?? {}) as Record<string, unknown>;
    const host = typeof c.host === 'string' ? client.hostOf(c.host) : null;
    if (!host) return null;
    return {
      host,
      name: str(c.name, 100) || host,
      description: str(c.description, 3000),
      iconUrl: picture(home, c.iconUrl),
      accent: typeof c.accent === 'string' && /^#[0-9a-f]{6}$/i.test(c.accent) ? c.accent : '#cccccc',
      homeGroupDid: isDid(c.homeGroupDid) ? c.homeGroupDid : null,
      memberCount: num(c.memberCount),
    };
  };

  /** A public question to a home, without a session. */
  const ask = async (home: string, nsid: string, params: Record<string, string>): Promise<Record<string, unknown> | null> => {
    const out = await client.json(home, `/xrpc/${nsid}?${new URLSearchParams(params)}`);
    if (out.status === 404 || (out.status === 400 && (out.body as { error?: unknown } | null)?.error === 'NotFound')) return null;
    if (out.status !== 200 || !out.body || typeof out.body !== 'object') throw misbehaved(home, `answered ${out.status}`);
    return out.body as Record<string, unknown>;
  };

  /** A deployment to call, as a person named it: never our own. */
  const describeHome = async (host: string): Promise<Described> => {
    if (host === own) throw invalid('That is this app’s own server. Find its groups under Groups.');
    const d = await client.describe(host);
    if (d.home === own) throw invalid('That is this app’s own server. Find its groups under Groups.');
    return d;
  };

  const termsFor = async (did: string, d: Described) =>
    d.service.terms && (await store.termsOf(did, d.home)) !== d.service.terms.version ? d.service.terms : null;

  const groupAt = async (d: Described, ref: string): Promise<FederationGroup | null> => {
    const out = await ask(d.home, FEDERATION_NSID.getGroup, { group: ref });
    const group = out ? parseGroup(d.home, out.group) : null;
    // A handle is the group's only when it resolves to the group: a home could otherwise name its
    // group after someone else's, and `/g/<that handle>` would open its group for those who added it.
    if (group && (await gateway.resolveHandle(group.handle).catch(() => null)) !== group.did) group.handle = group.did;
    if (group) {
      // Names and pictures of what people added follow the home's answers.
      void store.refreshGroup(d.home, group.did, { handle: group.handle, name: group.name, avatar: group.avatarUrl }).catch(() => undefined);
    }
    return group;
  };

  const communityAt = async (d: Described, address: string): Promise<{ community: FederationCommunity; groups: FederationGroup[] } | null> => {
    const out = (await ask(d.home, FEDERATION_NSID.getCommunity, { community: address })) as Partial<GetCommunityResponse> | null;
    const community = out ? parseCommunity(d.home, out.community) : null;
    if (!community) return null;
    const groups = (Array.isArray(out?.groups) ? out.groups : []).slice(0, 500).map((g) => parseGroup(d.home, g)).filter((g): g is FederationGroup => g !== null);
    return { community, groups };
  };

  /** A group's handle: where it lives is what its own record says, then that home is asked. */
  const lookupHandle = async (did: string, handle: string): Promise<RemoteLookup | null> => {
    const groupDid = await gateway.resolveHandle(handle);
    if (!groupDid) return null;
    const service = await gateway.deploymentOf(groupDid);
    const host = service ? hostOfService(service, local) : null;
    if (!host) return null;
    const d = await describeHome(host);
    if (d.service.service !== service) return null;
    const group = await groupAt(d, groupDid);
    return group ? { home: d.home, homeName: d.service.name, terms: await termsFor(did, d), community: null, groups: [group] } : null;
  };

  const lookup = async (did: string, q: string): Promise<RemoteLookup> => {
    const text = q.trim().replace(/^@/, '');
    if (!text || text.length > 300) throw invalid('Enter a community’s address, a link to a group, or a group’s handle.');
    if (/^https?:\/\//i.test(text)) {
      let url: URL;
      try {
        url = new URL(text);
      } catch {
        throw invalid('That link is not valid.');
      }
      const host = client.hostOf(url.host);
      if (!host) throw invalid('That link is not to a community.');
      const d = await describeHome(host);
      const handle = /^\/g\/([^/]+)\/?$/.exec(url.pathname)?.[1];
      if (handle) {
        const group = await groupAt(d, decodeURIComponent(handle));
        if (!group) throw notFound('That group');
        return { home: d.home, homeName: d.service.name, terms: await termsFor(did, d), community: null, groups: [group] };
      }
      const found = d.community ? await communityAt(d, d.community) : null;
      return { home: d.home, homeName: d.service.name, terms: await termsFor(did, d), community: found?.community ?? null, groups: found?.groups ?? [] };
    }
    const host = client.hostOf(text);
    if (!host) throw invalid('Enter a community’s address, a link to a group, or a group’s handle.');
    let d: Described | null = null;
    try {
      d = await describeHome(host);
    } catch (e) {
      // Not a deployment's host: perhaps a group's handle.
      if (e instanceof ApiError && e.code === 'InvalidRequest') throw e;
      const found = isHandle(host) ? await lookupHandle(did, host) : null;
      if (found) return found;
      throw e;
    }
    const found = d.community ? await communityAt(d, d.community) : null;
    return { home: d.home, homeName: d.service.name, terms: await termsFor(did, d), community: found?.community ?? null, groups: found?.groups ?? [] };
  };

  const remoteGroup = (row: AddedGroupRow): RemoteGroup => ({
    home: row.home,
    homeName: client.known(row.home)?.service.name ?? row.home,
    did: row.groupDid,
    handle: row.handle,
    name: row.name,
    avatarUrl: row.avatar,
    community: row.communityHost ? { host: row.communityHost, name: row.communityName ?? row.communityHost } : null,
    addedAt: row.addedAt,
  });

  const directory = new Map<string, { at: number; communities: RemoteCommunity[] }>();
  const peerCommunities = async (peer: string): Promise<RemoteCommunity[]> => {
    const hit = directory.get(peer);
    if (hit && hit.at + DIRECTORY_TTL_MS > now()) return hit.communities;
    try {
      const d = await describeHome(peer);
      const out = await ask(d.home, FEDERATION_NSID.listCommunities, { limit: '100' });
      const communities = (Array.isArray(out?.communities) ? out.communities : [])
        .map((c) => parseCommunity(d.home, c))
        .filter((c): c is FederationCommunity => c !== null)
        .map((c) => ({ ...c, home: d.home, homeName: d.service.name }));
      directory.set(peer, { at: now(), communities });
      return communities;
    } catch (e) {
      log.info('federation: a peer could not be listed', { peer, error: (e as Error)?.message });
      return hit?.communities ?? [];
    }
  };

  const enabled = () => {
    if (!config.federation.enabled) throw notFound('That page');
  };

  const routes = (auth: AuthMiddleware): Hono<AppEnv> => {
    const app = new Hono<AppEnv>();
    const scopeOf = (c: Context<AppEnv>) => c.env.community?.id ?? '';
    const withTerms = async (fn: () => Promise<Response>): Promise<Response> => {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof TermsNeeded) return termsAnswer(e);
        throw e;
      }
    };

    app.get('/api/federation/groups', auth.requireViewer, async (c) => {
      enabled();
      const rows = await store.groupsOf(c.var.viewer.did, scopeOf(c));
      return c.json({ groups: rows.map(remoteGroup) } satisfies RemoteGroupsResponse);
    });

    app.get('/api/federation/lookup', auth.requireViewer, async (c) => {
      enabled();
      lookups.check(c.var.viewer.did);
      return c.json(await lookup(c.var.viewer.did, c.req.query('q') ?? '') satisfies RemoteLookup);
    });

    app.get('/api/federation/directory', auth.requireViewer, async (c) => {
      enabled();
      const lists = await Promise.all(config.federation.peers.map(peerCommunities));
      return c.json({ communities: lists.flat() } satisfies RemoteDirectoryResponse);
    });

    app.post('/api/federation/groups', auth.requireViewer, (c) =>
      withTerms(async () => {
        enabled();
        const did = c.var.viewer.did;
        const scope = scopeOf(c);
        const fields = await readJson(c);
        const home = client.hostOf(fields.string('home', { max: 300 }));
        const groupDid = fields.string('did', { max: 2048 });
        const accepted = fields.optString('terms', { max: 100 }) ?? null;
        if (!home || !isDid(groupDid)) throw invalid('That group is not valid.');
        if (deps.index.getGroup(groupDid)) throw conflict('That group is on this server already: add it from its own page.');
        const d = await describeHome(home);
        if (d.home !== home) throw invalid('That is not the server the group lives on.');
        if ((await gateway.deploymentOf(groupDid)) !== d.service.service) throw new ApiError('Forbidden', `That group does not say it lives at ${home}.`);

        const rows = await store.groupsOf(did, scope);
        if (!rows.some((r) => r.groupDid === groupDid)) {
          if (rows.length >= REMOTE_GROUPS_MAX) throw new ApiError('Forbidden', `You can add up to ${REMOTE_GROUPS_MAX} groups from other servers here. Remove one first.`);
          const homes = new Set(rows.map((r) => r.home));
          if (!homes.has(home) && homes.size >= REMOTE_HOMES_MAX) throw new ApiError('Forbidden', `You can add groups from up to ${REMOTE_HOMES_MAX} other servers here. Remove one first.`);
        }
        if (d.service.terms) {
          if (accepted === d.service.terms.version) await store.acceptTerms(did, home, accepted, now());
          else if ((await store.termsOf(did, home)) !== d.service.terms.version) throw new TermsNeeded(home, d.service.terms);
        }

        const group = await groupAt(d, groupDid);
        if (!group || group.did !== groupDid) throw notFound('That group');
        let community: { host: string; name: string } | null = null;
        if (group.community) {
          const found = await communityAt(d, group.community).catch(() => null);
          community = { host: group.community, name: found?.community.name ?? group.community };
        }
        const row: AddedGroupRow = {
          memberDid: did,
          scope,
          home,
          groupDid,
          handle: group.handle,
          name: group.name,
          avatar: group.avatarUrl,
          communityHost: community?.host ?? null,
          communityName: community?.name ?? null,
          addedAt: now(),
        };
        await store.putGroup(row);
        const kept = (await store.groupsOf(did, scope)).find((r) => r.groupDid === groupDid) ?? row;
        return c.json({ group: remoteGroup(kept) });
      }),
    );

    app.delete('/api/federation/groups', auth.requireViewer, async (c) => {
      enabled();
      const groupDid = c.req.query('did') ?? '';
      if (!isDid(groupDid)) throw invalid('That group is not valid.');
      await store.removeGroup(c.var.viewer.did, scopeOf(c), groupDid);
      return c.body(null, 204);
    });

    app.all(`${REMOTE_PREFIX}/*`, auth.requireViewer, (c) =>
      withTerms(async () => {
        enabled();
        const viewer = c.var.viewer;
        return proxyRemote(
          {
            client,
            sessions,
            store,
            gateway,
            own,
            log,
            now,
            browsing: (did) => browsing.check(did),
          },
          { member: { did: viewer.did, sessionId: viewer.sessionId }, request: c.req.raw },
        );
      }),
    );

    return app;
  };

  return {
    routes,
    sessions,
    signedOut: ({ did, sessionId }) => sessions.forget(did, sessionId),
  };
}
