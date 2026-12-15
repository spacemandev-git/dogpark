/**
 * Push notifications over Web Push. The composition root builds `createPushService` (started once
 * the index is ready) and mounts `pushRoutes`, and starts the event reminder sweep
 * (`createReminders`) beside the push service.
 */

import type { RoutesPart } from '../context.ts';
import { createPushRoutes } from './routes.ts';

export { createPushService, transportsFromConfig, transportFor } from './service.ts';
export { createReminders, type Reminders } from './reminders.ts';
export type { PushOptions, PushTransports } from './service.ts';
export type { PushMessage, PushTransport, DeliveryResult } from './transports.ts';

export const pushRoutes: RoutesPart = (deps, auth) => createPushRoutes(deps, auth);
