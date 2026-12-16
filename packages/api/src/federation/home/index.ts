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
} from '@dogpark/shared';
import { Hono, type Context } from 'hono';
import { siteDidFor } from '../../atproto/admission.ts';
import type { Gateway } from '../../atproto/gateway.ts';
import type { AppEnv, Deps } from '../../context.ts';
import { ApiError } from '../../errors.ts';
import { RateLimiter } from '../../http/rate-limit.ts';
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

/** Discovery and sign-in requests one address may make in a minute. */
const ASKS_PER_MINUTE = 120;
/** How long another server may keep a discovery answer. */
const DISCOVERY_CACHE = 'public, max-age=60';
const BODY_MAX = 16 * 1024;
const CLIENT_RE = /^[A-Za-z0-9_-]{16,64}$/;
const NAME_MAX = 64;
/** Headers of a member's request that the home's routes read. Nothing else is passed in. */
const PASSED_HEADERS = ['accept', 'content-type', 'content-length', 'range', 'if-none-match', 'if-modified-since'];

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
  /** Ends a person's live streams of one session. */
  closeStreams(did: string, sessionId: string): void;
  /** `GET /avatars/:id`, which the site serves outside the API. Absent: a 404. */
  avatar?(id: string, request: Request): Promise<Response>;
}

export interface FederationHome {
  /** Discovery, `createSession`, `deleteSession` and `completeWrite`, under `/xrpc/`. */
  routes(): Hono<AppEnv>;
  /** `/federation/<path>`. */
  serve(request: Request): Promise<Response>;
  blockPerson(did: string, by: string | null): Promise<void>;
  unblockPerson(did: string): Promise<void>;
  /** Blocks everyone whose account server is `host` or a name under it. Null when `host` is not a host. */
  blockHost(host: string, by: string | null): Promise<string | null>;
  unblockHost(host: string): Promise<void>;
  /** Ends every session of a person here: the site suspended their local account. */
  endSessionsOf(did: string): void;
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
    for (const session of new Map(gone.map((s) => [s.sessionId, s])).values()) options.closeStreams(session.did, session.sessionId);
  };

  /**
   * A live stream, cut when the sign-in it belongs to has no token left: the app renews while its
   * member is there, and reconnects with a new token if it comes back. Without this a stream opened
   * once would go on for as long as the app kept it, whatever the member's account server says now.
   */
  const whileSignedIn = (response: Response, sessionId: string): Response => {
    const reader = response.body!.getReader();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = (cut: () => void) => {
      const left = sessions.liveUntil(sessionId) - now();
      if (left <= 0) return cut();
      timer = setTimeout(() => watch(cut), left);
      timer.unref?.();
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        watch(() => {
          void reader.cancel().catch(() => undefined);
          try {
            controller.close();
          } catch {
            // Ended already.
          }
        });
      },
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (!done) return controller.enqueue(value);
          clearTimeout(timer);
          controller.close();
        } catch {
          // Cut above, or the hub let go: either way the stream is over.
          clearTimeout(timer);
        }
      },
      async cancel(reason) {
        clearTimeout(timer);
        await reader.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  };

  const off = (c: Context<AppEnv>) => refusal(c, 403, 'FederationOff', 'This server does not take part in groups across deployments.');

  const limitAsks = (c: Context<AppEnv>) => {
    if (!asks.hit(`a:${c.env?.address ?? 'unknown'}`)) throw new ApiError('RateLimited', 'Too many requests. Wait a minute and try again.');
  };

  /** Makes or updates the user rows of a member of another deployment, never those of a member here. */
  const visitorRows = async (did: string, handle: string, displayName: string, avatarUrl: string) => {
    const at = now();
    const before = index.getUser(did);
    // Their picture is shown only through our own image proxy, never fetched from the browser.
    const picture = avatarUrl ? `/api/embed/image?url=${encodeURIComponent(avatarUrl)}` : '';
    const name = displayName || handle.split('.')[0]!.slice(0, NAME_MAX);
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
      const terms = typeof body.terms === 'string' ? body.terms : null;
      if (options.terms && terms !== options.terms.version) {
        return refusal(c, 403, 'TermsRequired', `Accept the terms of ${options.name} first: ${options.terms.url}`);
      }

      // Their handle as it resolves both ways, never as the app says it.
      const handle = (await gateway.handleOf(did).catch(() => null)) ?? did;
      const displayName = cleanDisplayName(body.displayName);
      // A member here keeps the rows the site keeps for them; nothing another server says changes them.
      if (!account) await visitorRows(did, handle, displayName, httpsUrl(body.avatarUrl));
      await store.seen({ did, handle, displayName, app, pdsHost, termsVersion: options.terms ? terms : null }, at);

      const { token, session } = sessions.create({ did, handle, app, pdsHost, client });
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

    async serve(request) {
      if (!config.federation.enabled) {
        return Response.json({ error: 'FederationOff', message: 'This server does not take part in groups across deployments.' }, { status: 403 });
      }
      const url = new URL(request.url);
      if (!url.pathname.startsWith(`${FEDERATION_PREFIX}/`)) return notFoundResponse();
      const inner = url.pathname.slice(FEDERATION_PREFIX.length);
      const matched = matchFederatedRoute(request.method, inner);
      if (!matched || shadowed(request.method === 'HEAD' ? 'GET' : request.method, inner, matched.route)) return notFoundResponse();
      const session = sessions.get(bearer(request));
      if (!session) return Response.json({ error: 'AuthRequired', message: 'Your session here has ended. Start a new one.' }, { status: 401 });

      if (matched.route === 'GET /avatars/:id') return options.avatar ? options.avatar(matched.params.id!, request) : notFoundResponse();

      const headers = new Headers();
      for (const name of PASSED_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null;
      const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers, ...(hasBody ? { body: request.body, duplex: 'half' } : {}) };
      const forwarded = new Request(new URL(`${inner}${url.search}`, config.publicUrl), init);
      const identity = { did: session.did, handle: session.handle, sessionId: session.sessionId, access: 'granted' as const };
      // No address: the request comes from the member's app, whose one address all its members share.
      const env: AppEnv['Bindings'] = { identity, community: null, address: null };
      const response = await handBack.start(session, () => federatedApp().fetch(forwarded, env));
      return matched.route === 'GET /api/realtime/stream' && response.body ? whileSignedIn(response, session.sessionId) : response;
    },

    async blockPerson(did, by) {
      await store.block(did, by, now());
      ended(sessions.endFor(did));
    },

    async unblockPerson(did) {
      await store.unblock(did);
    },

    async blockHost(raw, by) {
      const host = deploymentHost(raw, local);
      if (!host) return null;
      await store.blockHost(host, by, now());
      ended(sessions.endForHost(host));
      return host;
    },

    async unblockHost(host) {
      await store.unblockHost(host);
    },

    endSessionsOf(did) {
      ended(sessions.endFor(did));
    },
  };
}
