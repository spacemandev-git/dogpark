/**
 * `@dogpark/api`: the social space's HTTP API (a Hono app) and everything behind it, for
 * the webapp to mount. The package starts nothing by itself. The webapp's composition root
 * (`src/lib/server/social/runtime.ts`) does, in this order:
 *
 * 1. `loadConfig(env)` with the site's validated environment, `createLogger()`, a clock (`now`),
 *    and `createSecrets(config.appSecret, now)`.
 * 2. Build the `ServiceIndex` and `await index.ready()` before anything uses it.
 * 3. The gateway, from `{ config, index, secrets, log, now }`: `createMemoryGateway` when
 *    `config.devAuth`, otherwise `await createLiveGateway(base, { sessions })` with the site's
 *    `createPersonSessions(sql)` (members' OAuth sessions), which signs the service account
 *    in and throws if it cannot (the social space then fails to start; the site does not).
 * 4. `createMediaService({ config, index, gateway, secrets, log, now })`, then `deps: Deps`, whose
 *    `directory` (who people search may show) is the site's `createPeopleDirectory(sql)`.
 * 5. `createReconciler(deps)`, `createPushService(deps)`, `createReminders(deps)`, and
 *    `syncRoutes(deps, reconciler)`.
 * 6. `createApp(deps, { parts })` with the parts `(auth) => mediaRoutes(deps, auth)`,
 *    `(auth) => pushRoutes(deps, auth)`, `(auth) => embedRoutes(deps, auth)` and `() => sync`.
 *    The site hands every request under `RESERVED_PREFIXES` to `app.fetch(request, { identity })`.
 * 7. `push.start()`, `reminders.start()`, and `reconciler.start()` only without `devAuth` (the
 *    memory gateway forgets its records on restart, and a sweep would then delete them from the
 *    index; the routes' own notifications still reach the reconciler through `/xrpc`).
 * 8. Let a request body through up to `LIMITS.uploadHardMaxBytes` plus 1 MiB on the upload routes
 *    (media checks its own limits), and keep a connection open while an upload is compressed.
 * 9. On shutdown: stop taking requests, then `reconciler.stop()`, `push.stop()`,
 *    `reminders.stop()`, and close the index.
 */

export { createApp, loggedPath, RESERVED_PREFIXES, type AppOptions, type BuiltApp, type PartFactory } from './app.ts';
export {
  viewerIfAny,
  type AppEnv,
  type AuthMiddleware,
  type Deps,
  type GatewayDeps,
  type Logger,
  type MediaScope,
  type MediaService,
  type MediaTraffic,
  type PushService,
  type Reconciler,
  type RoutesPart,
  type Secrets,
  type PeopleDirectory,
  type RequestCommunity,
  type RequestIdentity,
  type Viewer,
} from './context.ts';
export { loadConfig, type Config } from './config.ts';
export type { Gateway } from './atproto/gateway.ts';
export { parseSiteKey, siteDidDocument, siteDidFor } from './atproto/admission.ts';
export { createLiveGateway, type LiveGatewayOptions } from './atproto/live/index.ts';
export type { FetchHandler, PersonSession, PersonSessions } from './atproto/people.ts';
export { createMemoryGateway, type MemoryGateway } from './atproto/memory/index.ts';
export { createHomeGroupHost, homeGroupAddress, type HomeGroupHostDeps } from './atproto/home-groups.ts';
export { createMediaService, imageQueue, mediaRoutes, type MediaOptions } from './media/index.ts';
export {
  createPushService,
  createReminders,
  pushRoutes,
  type PushOptions,
  type PushTransports,
  type Reminders,
} from './push/index.ts';
export { embedRoutes } from './embed/index.ts';
export { blockedAuthors, createReconciler, syncRoutes } from './sync/index.ts';
export { createSecrets } from './secrets.ts';
export { createLogger, type LoggerOptions } from './logger.ts';
export { ApiError } from './errors.ts';
export { holdersOf } from './domain/access.ts';
export { OWN_DOMAIN_CALLS, OWN_DOMAIN_ROUTES, OWN_DOMAIN_VIEWS, callRefusal, currentLimit, elsewhereMessage, routeKeyOf, viewRefusal, withinRows } from './domain/own-domain.ts';
export {
  createFederationHome,
  createMemoryHomeStore,
  isFederatedSession,
  type BlockedHost,
  type CommunityListing,
  type FederationHome,
  type FederationHomeOptions,
  type FederationHomeStore,
  type FederationPerson,
  type ResolveDid,
} from './federation/home/index.ts';
export { createDidDocuments } from './federation/home/resolve.ts';
export {
  createFederationApp,
  createMemoryFederationStore,
  type AddedGroupRow,
  type FederationApp,
  type FederationAppOptions,
  type FederationStore,
} from './federation/app/index.ts';
export { isLocalName, localNetworkGuard } from './federation/local-network.ts';
