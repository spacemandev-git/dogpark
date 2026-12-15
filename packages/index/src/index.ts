/**
 * `@dogpark/index`: the contracts between the social API, the index behind it and the
 * clients (row shapes, views and client reducers, `ServiceIndex`, `RealtimeClient`), the bounds
 * they share, `connectRealtime`, the browser's realtime client, and the wire protocol it and the
 * webapp's realtime hub speak (`wire.ts`). Free of Node and Bun APIs, so the
 * browser, the server and the tests can all load it.
 */

export type * from './rows.ts';
export type * from './contract.ts';
export type * from './service-index.ts';
export type * from './client.ts';
export { VIEW_LIMIT_MAX, viewLimit } from './limits.ts';
export { connectRealtime } from './sse-client.ts';
export {
  REALTIME_PATHS,
  SUBSCRIPTION_ID_RE,
  USERS_PER_SUBSCRIPTION,
  SSE_HEARTBEAT,
  encodeWire,
  decodeWire,
  sseEvent,
  subscriptionKey,
  type SubscriptionSpec,
  type SubscriptionsRequest,
  type SubscriptionsResponse,
  type CallRequest,
  type HelloEvent,
  type RowsEvent,
  type SubscriptionUpdate,
  type EndEvent,
  type EndReason,
} from './wire.ts';
