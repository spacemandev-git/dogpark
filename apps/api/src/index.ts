/**
 * The composition root and the only module that imports the parts built elsewhere (media, push,
 * embed, the live gateway and OAuth metadata, sync). Starts serving the OIDC documents at once,
 * because SpacetimeDB fetches them to check our token, then connects the index (retrying while
 * SpacetimeDB is down), builds everything else, and swaps the full app in.
 */

import { LIMITS } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/stdb';
import { connectServiceIndex } from '@dogpark/stdb/service';
import type { Hono } from 'hono';
import { createApp, createBootApp, type PartFactory } from './app.ts';
import { createLiveGateway, oauthRoutes } from './atproto/live/index.ts';
import { createMemoryGateway } from './atproto/memory/index.ts';
import { createMemoryPdsAdmin } from './atproto/memory/pds-admin.ts';
import { createLivePdsAdmin } from './atproto/pds-admin.ts';
import { loadConfig } from './config.ts';
import type { AppEnv, Deps, Reconciler, PushService } from './context.ts';
import { embedRoutes } from './embed/index.ts';
import { createLogger } from './logger.ts';
import { createMediaService, mediaRoutes } from './media/index.ts';
import { createOidcIssuer, mintServiceToken } from './oidc.ts';
import { createPushService, createReminders, pushRoutes, type Reminders } from './push/index.ts';
import { createSecrets } from './secrets.ts';
import { retireZipCodes } from './retire-zip.ts';
import { createReconciler, syncRoutes } from './sync/index.ts';

const config = loadConfig();
const log = createLogger();
const now = () => Date.now();
const secrets = createSecrets(config.appSecret, now);
const oidc = await createOidcIssuer(config, { log });

let indexState: 'connecting' | 'connected' = 'connecting';
let current: Hono<AppEnv> = createBootApp({ config, log }, oidc, () => ({ index: indexState }));
let shuttingDown = false;

const server = Bun.serve({
  port: config.port,
  // Media uploads are checked against their own limits; this only has to let the largest through.
  maxRequestBodySize: LIMITS.uploadHardMaxBytes + 1024 * 1024,
  // Uploads answer once compression ends, which can take a while for video.
  idleTimeout: 255,
  fetch: (request, srv) => current.fetch(request, { server: srv }),
});
log.info('listening', { port: server.port, publicUrl: config.publicUrl, devAuth: config.devAuth });

async function connectIndex(): Promise<ServiceIndex> {
  let delay = 1000;
  for (;;) {
    try {
      const index = await connectServiceIndex({
        uri: config.stdb.uri,
        database: config.stdb.database,
        token: () => mintServiceToken(oidc),
        onError: (error) => log.warn('index error', { error }),
      });
      await index.ready();
      return index;
    } catch (error) {
      if (shuttingDown) throw error;
      log.warn('index not reachable yet; retrying', { uri: config.stdb.uri, retryInMs: delay, error });
      await Bun.sleep(delay);
      delay = Math.min(delay * 2, 30_000);
    }
  }
}

let index: ServiceIndex | undefined;
let reconciler: Reconciler | undefined;
let push: PushService | undefined;
let reminders: Reminders | undefined;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('shutting down', { signal });
  // Finish requests in flight, take no new ones.
  await server.stop(false);
  reconciler?.stop();
  push?.stop();
  reminders?.stop();
  await index?.close().catch((error: unknown) => log.warn('index close failed', { error }));
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

index = await connectIndex();
indexState = 'connected';
log.info('index connected', { uri: config.stdb.uri, database: config.stdb.database });
// Before anything else writes those rows. A failure leaves the codes for the next boot to clear.
await retireZipCodes(index, log).catch((error: unknown) => log.warn('could not retire ZIP codes', { error }));

const gatewayDeps = { config, index, secrets, log, now };
const gateway = config.devAuth ? createMemoryGateway(gatewayDeps) : await createLiveGateway(gatewayDeps);
const media = createMediaService({ config, index, gateway, secrets, log, now });
const deps: Deps = { config, index, gateway, secrets, media, log, now };

const reconcilerReady = createReconciler(deps);
reconciler = reconcilerReady;
push = createPushService(deps);
reminders = createReminders(deps);
const sync = syncRoutes(deps, reconcilerReady);

const parts: PartFactory[] = [
  (auth) => mediaRoutes(deps, auth),
  (auth) => pushRoutes(deps, auth),
  (auth) => embedRoutes(deps, auth),
  ...(config.devAuth ? [] : [(auth: Parameters<PartFactory>[0]) => oauthRoutes(deps, auth)]),
  () => sync,
];
// With DEV_AUTH there is no PDS, so invite codes are kept in memory to try the screens with.
const pdsAdmin = config.devAuth
  ? createMemoryPdsAdmin(now)
  : config.atproto.pdsAdminPassword
    ? createLivePdsAdmin(config.atproto.pdsUrl, config.atproto.pdsAdminPassword)
    : null;
if (!pdsAdmin) log.warn('PDS_ADMIN_PASSWORD is not set: site admins cannot issue invite codes');
if (!config.siteAdminDids.length) log.warn('SITE_ADMIN_DIDS is empty: nobody can issue invite codes in the app');

current = createApp(deps, { oidc, parts, pdsAdmin }).app;

push.start();
reminders.start();
// With DEV_AUTH the memory gateway forgets records on restart, and a sweep would then delete them
// from the index; notifications from the routes still reach the reconciler through `/xrpc`.
if (!config.devAuth) reconcilerReady.start();
log.info('ready');
