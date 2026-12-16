/**
 * The seams between the parts of the API. Each part is built from `Deps` and exposes Hono routes;
 * `app.ts` and the webapp's composition root are the only places that wire them together. Keeping
 * these interfaces here lets the parts be written and tested independently.
 */

import type { MediaRef, MediaScopeKind } from '@dogpark/shared';
import type { Communities, CommunityDirectory, CommunityLimits } from '@dogpark/communities';
import type { ServiceIndex } from '@dogpark/index';
import type { MiddlewareHandler } from 'hono';
import type { Gateway } from './atproto/gateway.ts';
import type { Config } from './config.ts';

/**
 * Who a request comes from, as the webapp tells the app: `app.fetch(request, { identity })`. The
 * API reads no cookie and no header of its own to find this; the site's session is the only
 * sign-in. Null for a signed-out visitor.
 */
export interface RequestIdentity {
  did: string;
  handle: string;
  /** Stable ID of the site session this request came with, to tell "this session" from others. */
  sessionId: string;
  /** Whether this member's OAuth grant lets the site write for them in group spaces. */
  access: 'granted' | 'consent' | 'unsupported';
}

/** The signed-in person a request acts as. Set by the auth middleware. */
export interface Viewer {
  did: string;
  handle: string;
  onboarded: boolean;
  /** The site session the request came with (`RequestIdentity.sessionId`). */
  sessionId: string;
}

/**
 * The community whose app a request came to, as the site resolved it from the `Host` header
 * (`event.locals.site`). Null on the platform's own site. Never taken from anything the client sends.
 */
export interface RequestCommunity {
  id: string;
  /** `https://<host the request came to>`: the origin links built for this request use. */
  origin: string;
  /**
   * Set when the request came to the community's own domain, with the community's address on the
   * platform. Such a request reaches that community's groups only (`domain/own-domain.ts`).
   */
  ownDomain?: { platformOrigin: string } | null;
}

/**
 * What the webapp tells the app about a request: `app.fetch(request, { identity, community, address })`.
 * `address` is the client's IP address as the site reads it (the one header the deployment names),
 * beside the identity rather than in it because it says where a request came from, not who sent
 * it. Absent or null when the site could not read one. Used to bound what one machine can hold
 * open (the realtime hub's streams); never logged and never stored.
 */
export type AppEnv = {
  /** `app`: for a member of another deployment (`/federation/`), their app, `did:web:<host>`. */
  Bindings: { identity: RequestIdentity | null; community: RequestCommunity | null; address?: string | null; app?: string | null };
  Variables: { viewer: Viewer };
};

/**
 * What the site's member directory says about a person. The site decides (a member who keeps their
 * profile private is not found by search, though they still show where they take part); the API
 * only asks, synchronously.
 */
export interface PeopleDirectory {
  /** Whether people search may show them. */
  findable(did: string): boolean;
  /**
   * Set on a site that is one community with no home group (oniondao.dev): people search covers
   * everyone there. Never on a platform, where it would show one community's people in another's app.
   */
  everyone?: true;
  /**
   * The path of their public member page (`/members/<slug>`) when the directory lists them, else
   * null: a hidden member's address is never given out. Absent where there is no member directory
   * (route tests), which is the same as null for everyone.
   */
  memberPage?(did: string): string | null;
  /**
   * Whether the site lists this member publicly (its member directory and their public page show
   * their name and bio to anyone), or null while the site does not know yet (it has just started).
   * Only a listed member's name and bio go into their public `space.dogpark.profile` record; for
   * anyone else that record is removed (`auth/middleware.ts`). Absent is the same as false for
   * everyone. Nothing inside the social space depends on it: signed-in members still see one
   * another's names there.
   */
  listed?(did: string): boolean | null;
}

/** Keyed helpers derived from `Config.appSecret`. `purpose` separates keys so one use can never forge another. */
export interface Secrets {
  /** HMAC-SHA256, base64url. */
  sign(purpose: string, payload: string): string;
  /** Constant-time check of `sign`'s output. */
  verify(purpose: string, payload: string, signature: string): boolean;
  /** Authenticated encryption for values stored at rest. Answers an opaque string. */
  seal(purpose: string, plaintext: string): Promise<string>;
  /** Null if the value was not sealed for this purpose with this secret. */
  open(purpose: string, sealed: string): Promise<string | null>;
  /** URL-safe random token. */
  randomToken(bytes?: number): string;
  /** SHA-256, hex. */
  hash(value: string): string;
  /** A compact signed token `<payload>.<signature>` carrying JSON with an expiry. */
  issueToken(purpose: string, claims: Record<string, unknown>, ttlMs: number): string;
  /** The claims of a token from `issueToken`, or null if it is forged, for another purpose, or expired. */
  readToken<T = Record<string, unknown>>(purpose: string, token: string): T | null;
}

export interface MediaScope {
  kind: MediaScopeKind;
  /** Group DID or chat ID. Empty for `profile`. */
  id: string;
}

export interface MediaService {
  /**
   * Turns upload IDs into the references a record carries. Throws an `ApiError` unless each is a
   * ready, unencrypted upload owned by `ownerDid` in `scope`.
   */
  refsFor(ids: readonly string[], ownerDid: string, scope: MediaScope): MediaRef[];
  /**
   * The path of the bytes, or of the thumbnail (`/media/<id>`): what rows and answers carry, since
   * every community's app serves it. Empty string for an empty ID.
   */
  url(id: string): string;
  thumbUrl(id: string): string;
  /** Deletes uploads and their stored bytes. Unknown IDs are ignored. */
  remove(ids: readonly string[]): Promise<void>;
}

export interface PushService {
  /** Starts delivering a push for each notification and chat message the index reports. */
  start(): void;
  stop(): void;
  /**
   * Forgets every device `did` registered, so nothing more is pushed to any of them. For the end
   * of every session they had (sign out everywhere, a ban): a device belongs to a browser or phone
   * that was signed in, and none is any more. Answers how many went. Works whether or not the
   * service was started.
   */
  forgetDevicesOf(did: string): Promise<number>;
}

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface Deps {
  config: Config;
  index: ServiceIndex;
  gateway: Gateway;
  secrets: Secrets;
  media: MediaService;
  log: Logger;
  /** Who people search may show. */
  directory: PeopleDirectory;
  /** Which groups belong to which community, and what each person added to each community's app. */
  communities: CommunityDirectory & Pick<Communities, 'siteFor' | 'bySlug'>;
  /** What each community and person may add. Asked before anything new is made. */
  limits: CommunityLimits;
  /** Milliseconds since the epoch. Injected so tests control time. */
  now: () => number;
  /** Counts media bytes sent, for the operator's costs. Optional: without it nothing is counted. */
  traffic?: MediaTraffic;
}

/**
 * Told how many bytes of a media file one response sent (all of it, a range, or as far as a
 * cancelled download got). Called once per response; must be cheap and must not throw.
 */
export interface MediaTraffic {
  sent(row: { scopeKind: string; scopeId: string }, bytes: number): void;
}

/** Auth middleware, passed to each part so parts do not import one another. */
export interface AuthMiddleware {
  /**
   * 401 `AuthRequired` without an identity, 403 `SocialConsentNeeded` or `SocialUnsupported` when
   * the member's grant does not let the site act for them. Sets `c.var.viewer`.
   */
  requireViewer: MiddlewareHandler<AppEnv>;
  /** As `requireViewer`, and 403 `NotOnboarded` until the person has finished onboarding. */
  requireOnboarded: MiddlewareHandler<AppEnv>;
  /**
   * For the few routes a signed-out visitor may use: sets `c.var.viewer` when the request comes
   * from a member `requireViewer` would let in, and leaves it unset otherwise (a member without
   * the social permissions is treated as a visitor). Read it with `viewerIfAny`.
   */
  optionalViewer: MiddlewareHandler<AppEnv>;
}

/** The viewer on a route behind `optionalViewer`, where there may be none. */
export function viewerIfAny(c: { get(key: 'viewer'): Viewer | undefined }): Viewer | undefined {
  return c.get('viewer');
}

// ---------------------------------------------------------------------------------------------
// The parts, and the module each one lives in. The composition root (see `index.ts`) builds them.
//
//   src/media/index.ts          createMediaService(base: Omit<Deps, 'media'>): MediaService
//                               mediaRoutes: RoutesPart          (/api/media*, /media/*)
//   src/push/index.ts           createPushService(deps: Deps): PushService
//                               createReminders(deps): Reminders  (the event reminder sweep)
//                               pushRoutes: RoutesPart           (/api/push/*)
//   src/embed/index.ts          embedRoutes: RoutesPart          (/api/embed*)
//   src/atproto/live/index.ts   createLiveGateway(base: GatewayDeps, { sessions }): Promise<Gateway>
//                               (`sessions`: the site's `PersonSessions`, src/atproto/people.ts)
//   src/atproto/memory/index.ts createMemoryGateway(base: GatewayDeps): Gateway
//   src/sync/index.ts           createReconciler(deps: Deps): Reconciler
//                               syncRoutes: (deps: Deps, reconciler: Reconciler) => Hono<AppEnv>   (/xrpc/*)
// ---------------------------------------------------------------------------------------------

import type { Hono } from 'hono';
import type { SpaceRef } from '@dogpark/shared';

export type RoutesPart = (deps: Deps, auth: AuthMiddleware) => Hono<AppEnv>;

/** What a gateway is built from. It cannot take `Deps`, because `Deps` holds the gateway. */
export type GatewayDeps = Pick<Deps, 'config' | 'index' | 'secrets' | 'log' | 'now'>;

export interface Reconciler {
  /** Begins the slow sweep over every group the service account is in. */
  start(): void;
  stop(): void;
  /** Brings the index in line with the group host for one group: about, roles, members, spaces. */
  reconcileGroup(groupDid: string): Promise<void>;
  /**
   * Brings the index in line with one space's records. `rev` is the space's revision a notice
   * named, kept as read once this finished; without it the revision is asked first.
   */
  reconcileSpace(space: SpaceRef, rev?: string): Promise<void>;
  /**
   * Who is shut out changed (a person or an account server blocked or let back, an account suspended
   * or restored): every group is read whole again now, not at its turn within the day, so what they
   * wrote is hidden or shown at once. Before `start()`, the first sweep does it.
   */
  shutOutChanged(): void;
  /** One sweep now, as the timer would run it, finished when it is. For tests and measurement. */
  sweepOnce(): Promise<void>;
}
