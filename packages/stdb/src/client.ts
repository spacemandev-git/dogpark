/**
 * How a signed-in client talks to SpacetimeDB. `packages/client-core` depends on this interface
 * alone; `connectRealtime` (in this package) implements it over the SpacetimeDB SDK, and tests use
 * an in-memory fake.
 *
 * The SDK keeps one row cache per view, so two subscriptions to the same view with different
 * arguments see each other's rows. The implementation hides that: every subscription delivers
 * exactly the rows its own (view, arguments) pair asks for.
 */

import type { ClientReducerName, ClientReducers, ViewArgs, ViewName, ViewRow } from './contract.ts';
import type { UserRow } from './rows.ts';

export type RealtimeStatus = 'connecting' | 'connected' | 'disconnected';

export type Unsubscribe = () => void;

export interface RealtimeClient {
  status(): RealtimeStatus;
  onStatus(listener: (status: RealtimeStatus) => void): Unsubscribe;

  /**
   * Subscribes to a view. `onRows` is called with the complete current row set once the
   * subscription is applied, and again with the complete set after every change. Rows are in no
   * particular order. Survives reconnects: after one, `onRows` fires again with fresh rows.
   */
  subscribe<V extends ViewName>(
    view: V,
    args: ViewArgs<V>,
    onRows: (rows: ViewRow<V>[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;

  /** Subscribes to public profile rows of the given DIDs. Same delivery rules as `subscribe`. */
  subscribeUsers(dids: readonly string[], onRows: (rows: UserRow[]) => void): Unsubscribe;

  /** Calls a client reducer as the signed-in person. Rejects with the reducer's error message. */
  call<R extends ClientReducerName>(reducer: R, args: ClientReducers[R]): Promise<void>;

  close(): void;
}

export interface RealtimeOptions {
  /** `ws://` or `wss://` URL of the SpacetimeDB server. */
  uri: string;
  database: string;
  /** Fetches a fresh token from the API. Called on every connect and reconnect. */
  token: () => Promise<string>;
  /**
   * A WebSocket constructor for runtimes without a global one (NativeScript passes
   * `@valor/nativescript-websockets`' implementation).
   */
  WebSocket?: unknown;
}
