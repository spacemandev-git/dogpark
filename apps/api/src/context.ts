/**
 * The seams between the parts of the API. Each part is built from `Deps` and exposes Hono routes;
 * `app.ts` is the only place that wires them together. Keeping these interfaces here lets the
 * parts be written and tested independently.
 */

import type { MediaRef, MediaScopeKind } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/stdb';
import type { MiddlewareHandler } from 'hono';
import type { Gateway } from './atproto/gateway.ts';
import type { Config } from './config.ts';

/** The signed-in person a request acts as. Set by the auth middleware. */
export interface Viewer {
  did: string;
  handle: string;
  onboarded: boolean;
  client: 'web' | 'mobile';
  /** SHA-256 of the session token, to identify (and end) this session. */
  sessionHash: string;
}

export type AppEnv = { Variables: { viewer: Viewer } };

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
  /** Absolute URL of the bytes, or of the thumbnail. Empty string for an empty ID. */
  url(id: string): string;
  thumbUrl(id: string): string;
  /** The short-lived token a mobile client appends to media URLs as `?t=`. */
  tokenFor(did: string): string;
  /** Whose token from `tokenFor` this is, or null if it is forged or has expired. */
  didFromToken(token: string): string | null;
  /** Deletes uploads and their stored bytes. Unknown IDs are ignored. */
  remove(ids: readonly string[]): Promise<void>;
}

export interface PushService {
  /** Starts delivering a push for each notification and chat message the index reports. */
  start(): void;
  stop(): void;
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
  /** Milliseconds since the epoch. Injected so tests control time. */
  now: () => number;
}

/** Auth middleware, passed to each part so parts do not import one another. */
export interface AuthMiddleware {
  /** 401 `AuthRequired` without a valid session. Sets `c.var.viewer`. */
  requireViewer: MiddlewareHandler<AppEnv>;
  /** As `requireViewer`, and 403 `NotOnboarded` until the person has finished onboarding. */
  requireOnboarded: MiddlewareHandler<AppEnv>;
  /**
   * For the few routes a signed-out visitor may use: sets `c.var.viewer` when the request carries
   * a valid session and leaves it unset otherwise. Read it with `viewerIfAny`.
   */
  optionalViewer: MiddlewareHandler<AppEnv>;
}

/** The viewer on a route behind `optionalViewer`, where there may be none. */
export function viewerIfAny(c: { get(key: 'viewer'): Viewer | undefined }): Viewer | undefined {
  return c.get('viewer');
}

// ---------------------------------------------------------------------------------------------
// The parts, and the module each one lives in. `app.ts` imports exactly these names.
//
//   src/media/index.ts          createMediaService(base: Omit<Deps, 'media'>): MediaService
//                               mediaRoutes: RoutesPart          (/api/media*, /media/*)
//   src/push/index.ts           createPushService(deps: Deps): PushService
//                               createReminders(deps): Reminders  (the event reminder sweep)
//                               pushRoutes: RoutesPart           (/api/push/*)
//   src/embed/index.ts          embedRoutes: RoutesPart          (/api/embed*)
//   src/atproto/live/index.ts   createLiveGateway(base: GatewayDeps): Promise<Gateway>
//                               oauthRoutes: RoutesPart          (/oauth/client-metadata.json, /oauth/jwks.json)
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
  /** Brings the index in line with one space's records. */
  reconcileSpace(space: SpaceRef): Promise<void>;
}
