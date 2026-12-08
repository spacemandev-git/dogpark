/**
 * Push notifications over Web Push, FCM and APNs. `app.ts` imports `createPushService` (started
 * once the index is ready) and `pushRoutes`.
 */

import type { RoutesPart } from '../context.ts';
import { createPushRoutes } from './routes.ts';

export { createPushService, transportsFromConfig, transportFor } from './service.ts';
export type { PushOptions, PushTransports } from './service.ts';
export type { PushMessage, PushTransport, DeliveryResult } from './transports.ts';

export const pushRoutes: RoutesPart = (deps, auth) => createPushRoutes(deps, auth);
