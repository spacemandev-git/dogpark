/**
 * The realtime wire protocol between the webapp's hub (`src/lib/server/social/hub`) and the
 * browser transport (`sse-client.ts`): the three endpoints, the server-sent events on the stream,
 * the request and answer bodies, and the one JSON encoding both ends use. Written once here so the
 * two ends cannot drift.
 *
 *   GET  /api/realtime/stream          text/event-stream. Opens one connection for the signed-in
 *                                      person. Events, each one `data:` line of wire JSON:
 *                                        hello  { connectionId, heartbeatMs }   first, once
 *                                        rows   { subs: [{ id, rows } | { id, error }] }
 *                                               one per commit (or per subscribe batch): every
 *                                               subscription of this connection whose row set
 *                                               changed, each with its complete new set
 *                                        end    { reason }                      the server closes
 *                                      and a `: hb` comment every `heartbeatMs`. A 429 with
 *                                      `Retry-After` (seconds) when the person, or the server, has
 *                                      as many streams open as it allows: wait that long.
 *   POST /api/realtime/subscriptions   { connectionId, add?: SubscriptionSpec[], remove?: string[] }
 *                                      -> { refused: [{ id, message }] }. `remove` is applied
 *                                      before `add`. Each subscription added has its first rows, or
 *                                      an error part, on the stream before this answers.
 *   POST /api/realtime/call            { reducer, args } -> { ok: true }, or { error, message }.
 *                                      Changes the call made are on the stream before it answers.
 *
 * An error part `{ id, error }` means the hub could not answer that subscription (its view failed,
 * or its set is more than the stream can carry at once) and has dropped it: it is no longer live
 * on the server. Asking again with the same ID is allowed; the transport does, with backoff.
 *
 * A subscription is refused when the connection already has one with the same `subscriptionKey`
 * (it would only carry the same rows twice), and past the connection's bounds.
 *
 * Errors are the API's `{ error, message }`. A 401, or a 403 `SocialConsentNeeded` /
 * `SocialUnsupported`, means the person's session no longer lets them in.
 *
 * Encoding: JSON, except that a `bigint` (`NotificationRow.id`, `mark_notifications_read.upToId`)
 * travels as `{ "$bigint": "<decimal>" }` and comes back as a `bigint`.
 */

import type { ClientReducerName, ViewName } from './contract.ts';
import { viewLimit } from './limits.ts';

export const REALTIME_PATHS = {
  stream: '/api/realtime/stream',
  subscriptions: '/api/realtime/subscriptions',
  call: '/api/realtime/call',
} as const;

/** A subscription's ID, chosen by the client, unique within its connection. */
export const SUBSCRIPTION_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** Most DIDs one users subscription names. The transport splits a larger set into several. */
export const USERS_PER_SUBSCRIPTION = 1000;

/** What a client asks the hub to keep live: one view with its arguments, or some people's public rows. */
export type SubscriptionSpec = { id: string; view: ViewName; args: unknown[] } | { id: string; users: string[] };

/**
 * What a subscription answers, as one string: two with the same key always carry the same rows, so
 * the hub refuses the second on one connection and the transport shares one between its callers.
 * A users subscription is its set of DIDs; a view is its name and arguments, with each number (a
 * view's numbers are its limits) as the view applies it, so `[g, 500]` and `[g, 501]` are one.
 */
export function subscriptionKey(spec: { view: string; args: readonly unknown[] } | { users: readonly string[] }): string {
  if ('users' in spec) return `users\u0000${[...new Set(spec.users)].sort().join('\u0000')}`;
  return `view\u0000${spec.view}\u0000${JSON.stringify(spec.args.map((a) => (typeof a === 'number' ? viewLimit(a) : a)))}`;
}

export interface SubscriptionsRequest {
  connectionId: string;
  add?: SubscriptionSpec[];
  remove?: string[];
}

export interface SubscriptionsResponse {
  /** Subscriptions the hub would not open (an unknown view, arguments of the wrong shape, a duplicate, too many). */
  refused: { id: string; message: string }[];
}

export interface CallRequest {
  reducer: ClientReducerName;
  args: unknown;
}

export interface HelloEvent {
  connectionId: string;
  /** How often the server sends a heartbeat comment. Silence for much longer means the stream is dead. */
  heartbeatMs: number;
}

export type SubscriptionUpdate = { id: string; rows: unknown[] } | { id: string; error: string };

export interface RowsEvent {
  subs: SubscriptionUpdate[];
}

/**
 * Why the server ended a stream. `signedOut`: the session it belonged to ended (sign-out, a ban);
 * do not reconnect. `overflow`: the client fell too far behind; reconnect for fresh rows.
 * `stopping`: the server is shutting down; reconnect.
 */
export type EndReason = 'signedOut' | 'overflow' | 'stopping';

export interface EndEvent {
  reason: EndReason;
}

const BIGINT_TAG = '$bigint';
const DECIMAL_RE = /^-?\d{1,20}$/;

/** The wire's JSON: as `JSON.stringify`, with every `bigint` tagged. */
export function encodeWire(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? { [BIGINT_TAG]: v.toString() } : v));
}

/** Parses wire JSON, turning each tagged `bigint` back into one. Throws on text that is not JSON. */
export function decodeWire(text: string): unknown {
  return JSON.parse(text, (_key, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const keys = Object.keys(v);
      const tagged = (v as Record<string, unknown>)[BIGINT_TAG];
      if (keys.length === 1 && typeof tagged === 'string' && DECIMAL_RE.test(tagged)) return BigInt(tagged);
    }
    return v;
  });
}

/** One server-sent event. `data` must be a single line (wire JSON always is). */
export function sseEvent(event: 'hello' | 'rows' | 'end', data: string): string {
  return `event: ${event}\ndata: ${data}\n\n`;
}

/** A comment line: keeps proxies and the client's idle check from thinking the stream is dead. */
export const SSE_HEARTBEAT = ': hb\n\n';
