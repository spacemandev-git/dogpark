/**
 * Builds the Hono app from already-constructed `Deps`. This file wires the core parts together and
 * mounts the parts built elsewhere (media, push, embed, sync, the realtime hub) that the webapp's
 * composition root hands it, so everything here is testable without those modules.
 */

import { Hono, type Context, type Next } from 'hono';
import { createAuthMiddleware } from './auth/middleware.ts';
import { closeGroupsWhen } from './domain/access.ts';
import { ownDomainGate } from './domain/own-domain.ts';
import type { AppEnv, AuthMiddleware, Deps, Logger } from './context.ts';
import { ApiError } from './errors.ts';
import { createErrorHandler, errorResponse, loggedPath } from './http/errors.ts';
import { mapTileRoutes, type MapTileOptions } from './map/tiles.ts';
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimits } from './http/rate-limit.ts';
import { communityRoutes } from './routes/community.ts';
import { contentRoutes } from './routes/content.ts';
import { eventRoutes } from './routes/events.ts';
import { groupRoutes } from './routes/groups.ts';
import { meRoutes } from './routes/me.ts';
import { moderationRoutes } from './routes/moderation.ts';

/**
 * The path prefixes this app serves. The webapp mounts a catch-all route under each and hands the
 * request to `app.fetch`; everything else (`/auth`, `/oauth`, `/login`, `/healthz` …) is the site's.
 */
export const RESERVED_PREFIXES = ['/api', '/media', '/map', '/xrpc'] as const;

export type PartFactory = (auth: AuthMiddleware) => Hono<AppEnv>;

export interface AppOptions {
  /** Route parts built elsewhere. Mounted after the core routes. */
  parts?: PartFactory[];
  rateLimits?: RateLimits;
  mapTiles?: MapTileOptions;
}

export interface BuiltApp {
  app: Hono<AppEnv>;
  auth: AuthMiddleware;
}

function notFoundResponse(c: Context) {
  return errorResponse(c, new ApiError('NotFound', 'That page could not be found.'));
}

export { loggedPath };

function requestLog(log: Logger) {
  return async (c: Context, next: Next) => {
    const started = performance.now();
    await next();
    // The path only: queries can carry codes and tokens.
    log.info('request', { method: c.req.method, path: loggedPath(c.req.path), status: c.res.status, ms: Math.round(performance.now() - started) });
  };
}

/**
 * Error handling and logging. There is no CORS and no Origin check here: the API is served from the
 * site's own origin, so a browser on another origin gets no `Access-Control-Allow-*` and cannot
 * read an answer, and the site's `hooks.server.ts` refuses a state-changing `/api` request whose
 * `Origin` is not the site before it reaches this app.
 */
function base(deps: Pick<Deps, 'log'>): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError(createErrorHandler(deps.log));
  app.notFound((c) => notFoundResponse(c));
  app.use('*', requestLog(deps.log));
  return app;
}

export function createApp(deps: Deps, options: AppOptions = {}): BuiltApp {
  const limits = options.rateLimits ?? DEFAULT_RATE_LIMITS;
  const writeLimiter = new RateLimiter(limits.writes, deps.now);
  const locationLimiter = new RateLimiter(limits.location ?? DEFAULT_RATE_LIMITS.location, deps.now);
  // Who the viewer is comes from the site (`c.env.identity`); writes are counted per person.
  const auth = createAuthMiddleware(deps, writeLimiter);
  // A suspended community's groups are closed from every community's app (domain/access.ts).
  closeGroupsWhen(deps.index, (groupDid) => deps.communities.communityOf(groupDid)?.status === 'suspended');

  const app = base(deps);
  // Before every route, the parts' included: what a session on a community's own domain may reach.
  app.use('*', ownDomainGate(deps));
  app.route('/', meRoutes(deps, auth, locationLimiter));
  app.route('/', mapTileRoutes(deps, auth, options.mapTiles));
  app.route('/', groupRoutes(deps, auth));
  app.route('/', communityRoutes(deps, auth));
  app.route('/', contentRoutes(deps, auth));
  app.route('/', eventRoutes(deps, auth));
  app.route('/', moderationRoutes(deps, auth));
  for (const part of options.parts ?? []) app.route('/', part(auth));
  return { app, auth };
}
