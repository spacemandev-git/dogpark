/**
 * Builds the Hono app from already-constructed `Deps`. This file wires the core parts together and
 * mounts the parts built elsewhere (media, push, embed, OAuth metadata, sync) that `index.ts` hands
 * it, so everything here is testable without those modules.
 */

import { Hono, type Context, type Next } from 'hono';
import { cors } from 'hono/cors';
import { stat } from 'node:fs/promises';
import { join, normalize, resolve, sep } from 'node:path';
import { appLinkRoutes } from './app-links.ts';
import { createAuthMiddleware, allowedOrigins, originGuard } from './auth/middleware.ts';
import { authRoutes } from './auth/routes.ts';
import { createSessions, type Sessions } from './auth/sessions.ts';
import type { AppEnv, AuthMiddleware, Deps, Logger } from './context.ts';
import { ApiError } from './errors.ts';
import { createErrorHandler, errorResponse } from './http/errors.ts';
import { mapTileRoutes, type MapTileOptions } from './map/tiles.ts';
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimits } from './http/rate-limit.ts';
import { oidcDocumentRoutes, stdbTokenRoutes, type OidcIssuer } from './oidc.ts';
import { contentRoutes } from './routes/content.ts';
import { eventRoutes } from './routes/events.ts';
import { groupRoutes } from './routes/groups.ts';
import { meRoutes } from './routes/me.ts';
import { moderationRoutes } from './routes/moderation.ts';
import { siteAdminRoutes } from './routes/site-admin.ts';
import type { PdsAdmin } from './atproto/pds-admin.ts';

/** Paths that belong to the server; the web app is never served under them. */
export const RESERVED_PREFIXES = ['/api', '/auth', '/media', '/map', '/xrpc', '/oauth', '/.well-known'];

export type PartFactory = (auth: AuthMiddleware) => Hono<AppEnv>;

export interface AppOptions {
  oidc: OidcIssuer;
  /** Route parts built elsewhere. Mounted after the core routes and before the web app fallback. */
  parts?: PartFactory[];
  rateLimits?: RateLimits;
  mapTiles?: MapTileOptions;
  /** Extra fields for `GET /healthz`. */
  health?: () => Record<string, unknown>;
  /** Invite codes on Dog Park's PDS. Absent or null: the site admin routes answer 503. */
  pdsAdmin?: PdsAdmin | null;
}

export interface BuiltApp {
  app: Hono<AppEnv>;
  auth: AuthMiddleware;
  sessions: Sessions;
}

function isReserved(path: string): boolean {
  return RESERVED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function notFoundResponse(c: Context) {
  return errorResponse(c, new ApiError('NotFound', 'That page could not be found.'));
}

/** A path as the request log writes it. A shared event's link is its permission, so its token is left out. */
export function loggedPath(path: string): string {
  return path.replace(/^(\/e\/|\/api\/events\/shared\/)[^/]+/, '$1[redacted]');
}

function requestLog(log: Logger) {
  return async (c: Context, next: Next) => {
    const started = performance.now();
    await next();
    // The path only: queries can carry codes and tokens.
    log.info('request', { method: c.req.method, path: loggedPath(c.req.path), status: c.res.status, ms: Math.round(performance.now() - started) });
  };
}

const ALWAYS_CHECKED = new Set(['service-worker.js', 'manifest.webmanifest']);

/** Serves the built web app, falling back to `index.html` for client-side routes such as `/e/:token`. */
export function webAppRoutes(webDir: string): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const root = resolve(webDir);
  const indexHtml = join(root, 'index.html');
  app.get('*', async (c) => {
    const path = c.req.path;
    if (isReserved(path)) return notFoundResponse(c as Context);
    let relative: string;
    try {
      relative = normalize(decodeURIComponent(path)).replace(/^[/\\]+/, '');
    } catch {
      return notFoundResponse(c);
    }
    const file = resolve(root, relative);
    if (relative && (file === root || file.startsWith(root + sep))) {
      const info = await stat(file).catch(() => null);
      if (info?.isFile()) {
        // SvelteKit fingerprints everything under `_app/immutable`. The service worker and the
        // manifest are how an installed app learns of a new version, so they are always checked.
        c.header('Cache-Control', relative.startsWith('_app/immutable/') ? 'public, max-age=31536000, immutable' : ALWAYS_CHECKED.has(relative) ? 'no-cache' : 'public, max-age=300');
        return new Response(Bun.file(file), { headers: c.res.headers });
      }
    }
    // A build file that is not there is missing, not a page: after a deploy a tab still open on
    // the old build asks for scripts that are gone, and answering with the page's HTML would hand
    // it something it cannot run, and that a cache may keep.
    if (relative === '_app' || relative.startsWith('_app/')) return notFoundResponse(c);
    if (!(await stat(indexHtml).catch(() => null))?.isFile()) return notFoundResponse(c);
    return new Response(Bun.file(indexHtml), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });
  });
  return app;
}

/** Shared by the full app and the boot app: error handling, logging, CORS, the Origin check. */
function base(deps: Pick<Deps, 'config' | 'log'>, oidc: OidcIssuer): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError(createErrorHandler(deps.log));
  app.notFound((c) => notFoundResponse(c));
  app.use('*', requestLog(deps.log));
  const origins = allowedOrigins(deps.config);
  app.use(
    '/api/*',
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  );
  app.use('*', originGuard(deps.config));
  app.route('/', oidcDocumentRoutes(oidc));
  app.route('/', appLinkRoutes(deps.config));
  // What Fly's proxy asks before it sends anyone here. It answers as soon as the process serves,
  // whatever the index is doing: SpacetimeDB reads the OIDC documents above through that proxy
  // before it takes this API's token, so a check that waited for the index would keep the two
  // apart for good. `/healthz` is the one that says whether the index is connected.
  app.get('/livez', (c) => c.json({ ok: true }));
  return app;
}

/** What runs while the index is not yet connected: the OIDC documents SpacetimeDB needs, and the two health checks. */
export function createBootApp(deps: Pick<Deps, 'config' | 'log'>, oidc: OidcIssuer, health: () => Record<string, unknown>): Hono<AppEnv> {
  const app = base(deps, oidc);
  app.get('/healthz', (c) => c.json({ ok: false, ...health() }, 503));
  app.all('*', (c) => {
    c.header('Retry-After', '5');
    return c.json({ error: 'UpstreamFailure', message: 'Dog Park is starting up. Try again in a few seconds.' }, 503);
  });
  return app;
}

export function createApp(deps: Deps, options: AppOptions): BuiltApp {
  const limits = options.rateLimits ?? DEFAULT_RATE_LIMITS;
  const writeLimiter = new RateLimiter(limits.writes, deps.now);
  const signInLimiter = new RateLimiter(limits.signIn, deps.now);
  const locationLimiter = new RateLimiter(limits.location ?? DEFAULT_RATE_LIMITS.location, deps.now);
  const sessions = createSessions(deps);
  const auth = createAuthMiddleware(deps, sessions, writeLimiter);

  const app = base(deps, options.oidc);
  app.get('/healthz', (c) => {
    const indexUp = deps.index.isConnected();
    return c.json({ ok: indexUp, index: indexUp ? 'connected' : 'disconnected', ...(options.health?.() ?? {}) }, indexUp ? 200 : 503);
  });
  app.route('/', stdbTokenRoutes(options.oidc, auth, deps.index, deps.now));
  app.route('/', authRoutes(deps, auth, sessions, signInLimiter));
  app.route('/', meRoutes(deps, auth, locationLimiter));
  app.route('/', mapTileRoutes(deps, auth, options.mapTiles));
  app.route('/', groupRoutes(deps, auth));
  app.route('/', contentRoutes(deps, auth));
  app.route('/', eventRoutes(deps, auth));
  app.route('/', moderationRoutes(deps, auth));
  app.route('/', siteAdminRoutes(deps, auth, options.pdsAdmin ?? null));
  for (const part of options.parts ?? []) app.route('/', part(auth));
  if (deps.config.webDir) app.route('/', webAppRoutes(deps.config.webDir));
  return { app, auth, sessions };
}
