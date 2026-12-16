/**
 * The home's side of groups across deployments (docs/federation.md): what this deployment does for
 * members of other deployments who use its groups through their own app.
 *
 * - `routes`, under `/xrpc/`, mounted with the API's other parts: discovery, which anyone may ask,
 *   and `createSession`, `deleteSession` and `completeWrite`.
 * - `serve`, for `/federation/<path>`: one of `FEDERATED_ROUTES`, as the member a session names,
 *   run by an app of this home's own routes built around a gateway that hands writes back
 *   (`hand-back.ts`). Only these requests ever reach that app.
 * - Blocks: a site admin's block of a person or of an account server's host ends their sessions,
 *   their waiting writes and their live streams at once.
 */

import {
  addressKey,
  deploymentHost,
  FEDERATION_NSID,
  FEDERATION_PREFIX,
  FEDERATION_VERSION,
  hostOfService,
  matchFederatedRoute,
  type CompleteWriteRequest,
  type CreateFederationSessionResponse,
  type FederationService,
  type FederationTerms,
  type GetCommunityResponse,
  type ListCommunitiesResponse,
  type MeResponse,
} from '@dogpark/shared';
import { Hono, type Context } from 'hono';
import { siteDidFor } from '../../atproto/admission.ts';
import type { Gateway } from '../../atproto/gateway.ts';
import type { AppEnv, Deps } from '../../context.ts';
import { ApiError } from '../../errors.ts';
import { RateLimiter } from '../../http/rate-limit.ts';
import { ensureUserRows } from '../../auth/middleware.ts';
import { MAP_MAX_ZOOM, MAP_TILE_PATH } from '../../map/tiles.ts';
import { federationCommunity, federationGroup, groupNamed, groupsOf, shown, type CommunityListing } from './discovery.ts';
import { createHandBack } from './hand-back.ts';
import { accountServerHost, checkServiceAuth, TokenRefused, type ResolveDid } from './service-auth.ts';
import { createSessions, hostUnder, type FederationSession } from './sessions.ts';
import type { FederationHomeStore } from './store.ts';

export { createMemoryHomeStore, type BlockedHost, type FederationHomeStore, type FederationPerson } from './store.ts';
export type { CommunityListing } from './discovery.ts';
export type { ResolveDid } from './service-auth.ts';

/** Every federated session's ID starts so: the hub holds them to `FEDERATED_VIEWS` and `FEDERATED_CALLS`. */
export const FEDERATED_SESSION_PREFIX = 'fed:';
export const isFederatedSession = (sessionId: string): boolean => sessionId.startsWith(FEDERATED_SESSION_PREFIX);

/** Discovery and sign-in requests one address (an IPv4 address, or an IPv6 /64) may make in a minute. */
const ASKS_PER_MINUTE = 120;
/**
 * People never seen here before who may sign in in a minute, from everywhere together. DIDs cost
 * nothing to make, so without it any number of addresses could fill the visitor table. Real
 * newcomers from other deployments arrive a few a day.
 */
const FIRST_VISITS_PER_MINUTE = 30;
/** The longest picture path kept for a visitor (`/api/embed/image?url=…`, encoded). */
const PICTURE_MAX = 1024;
/** A visitor with no membership, post or file here, not seen for this long, has their user rows removed. */
const VISITOR_IDLE_MS = 7 * 86_400_000;
const PRUNE_EVERY_MS = 60 * 60_000;
const PRUNE_BATCH = 500;
/** How long another server may keep a discovery answer. */
const DISCOVERY_CACHE = 'public, max-age=60';
const BODY_MAX = 16 * 1024;
const CLIENT_RE = /^[A-Za-z0-9_-]{16,64}$/;
const NAME_MAX = 64;
/** Headers of a member's request that the home's routes read. Nothing else is passed in. */
const PASSED_HEADERS = ['accept', 'content-type', 'content-length', 'range', 'if-none-match', 'if-modified-since'];
const STREAM_ROUTE = 'GET /api/realtime/stream';
/** POSTs that only look (what a live stream watches) or mark something read: no user rows for these. */
const LOOKING: ReadonlySet<string> = new Set(['POST /api/realtime/subscriptions', 'POST /api/realtime/call']);

export interface FederationHomeOptions {
  store: FederationHomeStore;
  /** DID documents, through the same guarded resolver the live gateway uses. */
  resolveDid: ResolveDid;
  /** What this deployment calls itself. */
  name: string;
  /** The terms a member of another deployment accepts here, or null when there are none. */
  terms: FederationTerms | null;
  communities: CommunityListing;
  /** Builds the app that serves `/federation/`: this home's own routes, around the gateway given. */
  buildApp(gateway: Gateway): Hono<AppEnv>;
  /** Ends a person's live streams of one session. `lapsed`: it ran out of tokens, and the app may come back with a new one. */
  closeStreams(did: string, sessionId: string, lapsed?: boolean): void;
  /** A person or an account server was blocked or let back: what they wrote here is hidden or shown again. */
  blocksChanged?(): void;
  /** `GET /avatars/:id`, which the site serves outside the API. Absent: a 404. */
  avatar?(id: string, request: Request): Promise<Response>;
}

export interface FederationHome {
  /** Discovery, `createSession`, `deleteSession` and `completeWrite`, under `/xrpc/`. */
  routes(): Hono<AppEnv>;
  /** `/federation/<path>`, from `address` (the member's app's server; null when unknown). */
  serve(request: Request, address?: string | null): Promise<Response>;
  blockPerson(did: string, by: string | null): Promise<void>;
  unblockPerson(did: string): Promise<void>;
  /** Blocks everyone whose account server is `host` or a name under it. Null when `host` is not a host. */
  blockHost(host: string, by: string | null): Promise<string | null>;
  unblockHost(host: string): Promise<void>;
  /** Ends every session of a person here: the site suspended their local account. */
  endSessionsOf(did: string): void;
  /** Removes idle visitors' user rows now (it also runs every hour). Answers how many. */
  pruneVisitors(): Promise<number>;
}

/** A display name as another server sent it: plain text on one line, trimmed, 64 characters. */
export function cleanDisplayName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return [...value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('').trim();
}

/** An absolute https URL of at most 2 KB, or empty. */
function httpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
  } catch {
    return '';
  }
}

/**
 * A visitor's picture as a path here: shown only through our own image proxy, never fetched from
 * the browser. Empty when the encoded path would pass `PICTURE_MAX`, since a URL of 2 KB of
 * characters that each encode to nine can be ten times that once encoded.
 */
export function pictureOf(value: unknown): string {
  const url = httpsUrl(value);
  const picture = url ? `/api/embed/image?url=${encodeURIComponent(url)}` : '';
  return picture.length <= PICTURE_MAX ? picture : '';
}

function refusal(c: Context<AppEnv>, status: 400 | 401 | 403 | 404, error: string, message: string) {
  return c.json({ error, message }, status, { 'Cache-Control': 'no-store' });
}

const bearer = (request: Request): string => /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => '');
  if (!text || text.length > BODY_MAX) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createFederationHome(deps: Deps, options: FederationHomeOptions): FederationHome {
  const { config, index, gateway, log, now } = deps;
  const { store } = options;
  const service = siteDidFor(config.publicUrl);
  const local = config.env !== 'production';
  const sessions = createSessions(now);
  const handBack = createHandBack();
  const asks = new RateLimiter({ limit: ASKS_PER_MINUTE, windowMs: 60_000 }, now);
  const firstVisits = new RateLimiter({ limit: FIRST_VISITS_PER_MINUTE, windowMs: 60_000 }, now);
  /** Tokens already used, until they would have expired anyway. */
  const usedTokens = new Map<string, number>();
  let app: Hono<AppEnv> | null = null;
  const federatedApp = () => (app ??= options.buildApp(handBack.wrap(gateway)));

  /**
   * Whether the app has a route other than `route` for this method and path. `/api/groups/search`
   * fits `GET /api/groups/:did` in the list, and is also a route of its own, which Hono would
   * pick: such a path is refused, so a member of another deployment reaches only the listed route.
   */
  const shadowed = (method: string, path: string, route: string): boolean => {
    const wanted = route.slice(route.indexOf(' ') + 1);
    // Decoded, as Hono reads it: `%73earch` is `search` to its router too. `matchFederatedRoute`
    // has already refused a path that does not decode.
    const asked = path.split('/').map(decodeURIComponent);
    return federatedApp().routes.some((r) => {
      if (r.method !== method || r.path === wanted || r.path.includes('*')) return false;
      const parts = r.path.split('/');
      return parts.length === asked.length && parts.every((part, i) => part.startsWith(':') || part === asked[i]);
    });
  };

  const ended = (gone: FederationSession[]) => {
    if (gone.length === 0) return;
    handBack.endFor(new Set(gone.map((s) => s.sessionId)));
    for (const session of new Map(gone.map((s) => [s.sessionId, s])).values()) {
      options.closeStreams(session.did, session.sessionId);
      clearTimeout(watched.get(session.sessionId)?.timer);
      watched.delete(session.sessionId);
    }
  };

  /**
   * Sign-ins that opened a live stream, until they have no token left: then their streams are
   * closed in the hub, whatever became of the response that opened them. The app renews while its
   * member is there, and reconnects with a new token if it comes back. Without this a stream opened
   * once would go on for as long as the app kept it, whatever the member's account server says now.
   * Checked when the last token would end, and at every request here, so a clock that moved on is
   * noticed too.
   */
  const watched = new Map<string, { did: string; timer: ReturnType<typeof setTimeout> | undefined }>();
  const checkLapsed = () => {
    for (const [sessionId, entry] of watched) {
      const left = sessions.liveUntil(sessionId) - now();
      if (left > 0) continue;
      clearTimeout(entry.timer);
      watched.delete(sessionId);
      options.closeStreams(entry.did, sessionId, true);
    }
  };
  const watchStreams = (did: string, sessionId: string) => {
    const entry = watched.get(sessionId) ?? { did, timer: undefined };
    watched.set(sessionId, entry);
    clearTimeout(entry.timer);
    const left = sessions.liveUntil(sessionId) - now();
    if (left <= 0) return checkLapsed();
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (sessions.liveUntil(sessionId) > now()) watchStreams(did, sessionId);
      else checkLapsed();
    }, left);
    entry.timer.unref?.();
  };

  const off = (c: Context<AppEnv>) => refusal(c, 403, 'FederationOff', 'This server does not take part in groups across deployments.');

  const limitAsks = (c: Context<AppEnv>) => {
    // Counted as the hub counts streams: an IPv6 subscriber holds a whole /64.
    if (!asks.hit(`a:${addressKey(c.env?.address) ?? 'unknown'}`)) throw new ApiError('RateLimited', 'Too many requests. Wait a minute and try again.');
  };

  /**
   * Makes or updates the user rows of a member of another deployment, never those of a member here.
   * The index holds every user row in memory, so a visitor gets them only once they join or write
   * something (`serve`), or to bring rows they already have up to date.
   */
  const visitorRows = async (session: Pick<FederationSession, 'did' | 'handle' | 'displayName' | 'picture'>) => {
    const { did, handle, picture } = session;
    const at = now();
    const before = index.getUser(did);
    const name = session.displayName || handle.split('.')[0]!.slice(0, NAME_MAX);
    if (!before || before.handle !== handle || before.displayName !== name || before.avatarUrl !== picture) {
      await index.putUser({
        did,
        handle,
        displayName: name,
        avatarUrl: picture,
        bio: before?.bio ?? '',
        e2eePublicKey: before?.e2eePublicKey ?? '',
        createdAt: before?.createdAt ?? at,
        updatedAt: at,
      });
    }
    const privately = index.getUserPrivate(did);
    if (!privately?.onboarded) await index.putUserPrivate({ did, onboarded: true, keyBackup: privately?.keyBackup ?? '', location: privately?.location ?? '' });
  };

  /** `GET /api/me` for a visitor with no user rows yet: as `meResponse` would answer once they have them. */
  const visitorMe = (session: FederationSession): MeResponse => ({
    did: session.did,
    handle: session.handle,
    displayName: session.displayName || session.handle.split('.')[0]!.slice(0, NAME_MAX),
    avatarUrl: session.picture,
    bio: '',
    location: null,
    onboarded: true,
    e2ee: { publicKey: null, hasBackup: false },
    map: { tileUrl: MAP_TILE_PATH, attribution: config.map.attribution, maxZoom: MAP_MAX_ZOOM },
  });

  /**
   * Removes the user rows of visitors not seen for `VISITOR_IDLE_MS` who have no account, membership,
   * post or file here: someone who looked, or joined and left without writing. They are made again
   * if the person comes back and writes. A batch at a time, so a backlog never holds the process.
   */
  const pruneVisitors = async (): Promise<number> => {
    let removed = 0;
    for (const did of await store.idle(now() - VISITOR_IDLE_MS, PRUNE_BATCH)) {
      if (!index.getUser(did) || index.listMembershipsOf(did).length > 0 || index.listMediaOf(did).length > 0) continue;
      if (await store.localAccount(did)) continue;
      if ((await index.listPostsBy(did)).length > 0) continue;
      await index.deleteUser(did);
      removed++;
    }
    return removed;
  };
  const pruning = setInterval(() => {
    pruneVisitors().catch((error: unknown) => log.warn('federation: visitors not pruned', { error: (error as Error)?.message }));
  }, PRUNE_EVERY_MS);
  (pruning as { unref?: () => void }).unref?.();

  const hostBlocked = async (host: string) => {
    if (!host) return false;
    return (await store.blockedHosts()).some((blocked) => hostUnder(host, blocked.host));
  };

  const routes = () => {
    const xrpc = new Hono<AppEnv>();
    const path = (nsid: string) => `/xrpc/${nsid}`;

    xrpc.get(path(FEDERATION_NSID.describe), (c) => {
      if (!config.federation.enabled) return off(c);
      limitAsks(c);
      const community = c.env?.community ? deps.communities.byId(c.env.community.id) : null;
      const body: FederationService = {
        version: FEDERATION_VERSION,
        service,
        name: options.name,
        terms: options.terms,
        community: community ? community.primaryHost : null,
      };
      return c.json(body, 200, { 'Cache-Control': DISCOVERY_CACHE });
    });

    xrpc.get(path(FEDERATION_NSID.listCommunities), (c) => {
      if (!config.federation.enabled) return off(c);
      limitAsks(c);
      const limit = Math.min(100, Math.max(1, Number.parseInt(c.req.query('limit') ?? '50', 10) || 50));
      const cursor = c.req.query('cursor') ?? '';
      const all = options.communities
        .all()
        .filter(shown)
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
      const start = cursor ? all.findIndex((community) => community.id === cursor) + 1 : 0;
      const page = all.slice(start, start + limit);
      const body: ListCommunitiesResponse = {
        communities: page.map((community) => federationCommunity(deps, options.communities, community)),
        cursor: start + limit < all.length && page.length > 0 ? page[page.length - 1]!.id : null,
      };
      return c.json(body, 200, { 'Cache-Control': DISCOVERY_CACHE });
    });

    xrpc.get(path(FEDERATION_NSID.getCommunity), (c) => {
      if (!config.federation.enabled) return off(c);
      limitAsks(c);
      const host = deploymentHost(c.req.query('community') ?? '', local);
      const site = host ? deps.communities.siteFor(host) : null;
      const community = site?.kind === 'community' ? site.community : null;
      if (!shown(community)) return refusal(c, 404, 'NotFound', 'There is no such community here.');
      const body: GetCommunityResponse = { community: federationCommunity(deps, options.communities, community), groups: groupsOf(deps, community) };
      return c.json(body, 200, { 'Cache-Control': DISCOVERY_CACHE });
    });

    xrpc.get(path(FEDERATION_NSID.getGroup), (c) => {
      if (!config.federation.enabled) return off(c);
      limitAsks(c);
      const row = groupNamed(deps, c.req.query('group') ?? '');
      const group = row ? federationGroup(deps, row) : null;
      if (!group) return refusal(c, 404, 'NotFound', 'There is no such group here.');
      return c.json({ group }, 200, { 'Cache-Control': DISCOVERY_CACHE });
    });

    xrpc.post(path(FEDERATION_NSID.createSession), async (c) => {
      if (!config.federation.enabled) return off(c);
      limitAsks(c);
      const body = await readBody(c.req.raw);
      if (!body) return refusal(c, 400, 'InvalidRequest', 'Send the session request as JSON.');
      if (body.version !== FEDERATION_VERSION) return refusal(c, 400, 'VersionUnsupported', `This server speaks version ${FEDERATION_VERSION}.`);
      const app = typeof body.app === 'string' && hostOfService(body.app, local) ? body.app : null;
      const client = typeof body.client === 'string' && CLIENT_RE.test(body.client) ? body.client : null;
      if (!app || !client) return refusal(c, 400, 'InvalidRequest', 'Name the app as did:web of its host, and the client as 16 to 64 letters, digits, - or _.');

      const at = now();
      let checked;
      try {
        checked = await checkServiceAuth(bearer(c.req.raw), { audience: service, lxm: FEDERATION_NSID.createSession, now: at, resolveDid: options.resolveDid });
      } catch (error) {
        if (!(error instanceof TokenRefused)) throw error;
        log.info('federation: a session token was refused', { why: error.message, app });
        return refusal(c, 401, 'AuthRequired', 'That sign-in token was not accepted. Ask the account server for a new one.');
      }
      for (const [key, until] of usedTokens) if (until <= at) usedTokens.delete(key);
      if (usedTokens.has(checked.once)) return refusal(c, 401, 'AuthRequired', 'That sign-in token was used already. Ask the account server for a new one.');
      usedTokens.set(checked.once, checked.expiresAt + 60_000);

      const { did } = checked;
      const pdsHost = accountServerHost(checked.document) ?? '';
      const [person, account] = await Promise.all([store.person(did), store.localAccount(did)]);
      if (person?.blockedAt || account?.suspended || (await hostBlocked(pdsHost))) {
        return refusal(c, 403, 'Blocked', 'This server does not let you use its groups.');
      }
      if (!person && !account && !firstVisits.hit('all')) {
        throw new ApiError('RateLimited', 'Too many people from other servers are arriving here at once. Try again in a minute.');
      }
      const terms = typeof body.terms === 'string' ? body.terms : null;
      if (options.terms && terms !== options.terms.version) {
        return refusal(c, 403, 'TermsRequired', `Accept the terms of ${options.name} first: ${options.terms.url}`);
      }

      // Their handle as it resolves both ways, never as the app says it.
      const handle = (await gateway.handleOf(did).catch(() => null)) ?? did;
      const displayName = cleanDisplayName(body.displayName);
      const picture = pictureOf(body.avatarUrl);
      // A member here keeps the rows the site keeps for them; nothing another server says changes them.
      // A visitor's rows are made when they first join or write (`serve`); rows they have are kept up to date.
      if (!account && index.getUser(did)) await visitorRows({ did, handle, displayName, picture });
      await store.seen({ did, handle, displayName, app, pdsHost, termsVersion: options.terms ? terms : null }, at);

      const { token, session } = sessions.create({ did, handle, app, pdsHost, client, displayName, picture });
      const answer: CreateFederationSessionResponse = { token, expiresAt: new Date(session.expiresAt).toISOString(), did, handle };
      return c.json(answer, 200, { 'Cache-Control': 'no-store' });
    });

    xrpc.post(path(FEDERATION_NSID.deleteSession), (c) => {
      const { session, others } = sessions.end(bearer(c.req.raw));
      if (session && !others) ended([session]);
      return c.json({ ok: true as const }, 200, { 'Cache-Control': 'no-store' });
    });

    xrpc.post(path(FEDERATION_NSID.completeWrite), async (c) => {
      const session = sessions.get(bearer(c.req.raw));
      if (!session) return refusal(c, 401, 'AuthRequired', 'Your session here has ended. Start a new one.');
      const body = await readBody(c.req.raw);
      const id = typeof body?.id === 'string' ? body.id : '';
      if (!body || !id || typeof body.ok !== 'boolean') return refusal(c, 400, 'InvalidRequest', 'Say which write, and whether it was made.');
      const answer: CompleteWriteRequest = body.ok
        ? { id, ok: true, result: body.result ?? null }
        : { id, ok: false, error: typeof body.error === 'string' ? body.error : '', message: typeof body.message === 'string' ? body.message : '' };
      const response = handBack.complete(session, answer);
      if (!response) return refusal(c, 404, 'NotFound', 'That write is not waiting here.');
      return response;
    });

    return xrpc;
  };

  const notFoundResponse = () => Response.json({ error: 'NotFound', message: 'That page could not be found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });

  return {
    routes,

    async serve(request, address = null) {
      if (!config.federation.enabled) {
        return Response.json({ error: 'FederationOff', message: 'This server does not take part in groups across deployments.' }, { status: 403 });
      }
      checkLapsed();
      const url = new URL(request.url);
      if (!url.pathname.startsWith(`${FEDERATION_PREFIX}/`)) return notFoundResponse();
      const inner = url.pathname.slice(FEDERATION_PREFIX.length);
      const matched = matchFederatedRoute(request.method, inner);
      if (!matched || shadowed(request.method === 'HEAD' ? 'GET' : request.method, inner, matched.route)) return notFoundResponse();
      // A HEAD would open a stream whose body nobody reads or cancels.
      if (matched.route === STREAM_ROUTE && request.method !== 'GET') {
        return Response.json({ error: 'InvalidRequest', message: 'Open the live stream with GET.' }, { status: 405, headers: { Allow: 'GET' } });
      }
      const session = sessions.get(bearer(request));
      if (!session) return Response.json({ error: 'AuthRequired', message: 'Your session here has ended. Start a new one.' }, { status: 401 });

      if (matched.route === 'GET /avatars/:id') return options.avatar ? options.avatar(matched.params.id!, request) : notFoundResponse();

      // Someone who only looks has no user rows here: the index holds every one in memory. Their
      // first join or write makes them (and their name shows from then on); until then their app
      // is told who they are from the session.
      if (!index.getUser(session.did)) {
        if (matched.route === 'GET /api/me') return Response.json(visitorMe(session), { headers: { 'Cache-Control': 'no-store' } });
        if (request.method !== 'GET' && request.method !== 'HEAD' && !LOOKING.has(matched.route)) {
          if (await store.localAccount(session.did)) await ensureUserRows(deps, session);
          else await visitorRows(session);
        }
      }

      const headers = new Headers();
      for (const name of PASSED_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null;
      // The signal goes along, so a live stream ends when the app lets go of it.
      const init: RequestInit & { duplex?: 'half' } = {
        method: request.method,
        headers,
        signal: request.signal,
        ...(hasBody ? { body: request.body, duplex: 'half' } : {}),
      };
      const forwarded = new Request(new URL(`${inner}${url.search}`, config.publicUrl), init);
      const identity = { did: session.did, handle: session.handle, sessionId: session.sessionId, access: 'granted' as const };
      // The address is the member's app's server, which all its members share: the hub counts their
      // streams by it and by the app, apart from this site's own members' (`hub/fanout.ts`).
      const env: AppEnv['Bindings'] = { identity, community: null, address, app: session.app };
      if (matched.route === STREAM_ROUTE) watchStreams(session.did, session.sessionId);
      return handBack.start(session, () => federatedApp().fetch(forwarded, env));
    },

    async blockPerson(did, by) {
      await store.block(did, by, now());
      ended(sessions.endFor(did));
      options.blocksChanged?.();
    },

    async unblockPerson(did) {
      await store.unblock(did);
      options.blocksChanged?.();
    },

    async blockHost(raw, by) {
      const host = deploymentHost(raw, local);
      if (!host) return null;
      await store.blockHost(host, by, now());
      ended(sessions.endForHost(host));
      options.blocksChanged?.();
      return host;
    },

    async unblockHost(host) {
      await store.unblockHost(host);
      options.blocksChanged?.();
    },

    endSessionsOf(did) {
      ended(sessions.endFor(did));
    },

    pruneVisitors,
  };
}
