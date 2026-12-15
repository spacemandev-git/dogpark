/**
 * How a signed-in client reads live data and calls client reducers. `@dogpark/client`
 * depends on this interface alone; `connectRealtime` (`sse-client.ts`) implements it over
 * server-sent events from the webapp's realtime hub, and tests use an in-memory fake.
 *
 * Every subscription delivers exactly the rows its own (view, arguments) pair asks for, even when
 * another subscription to the same view with other arguments is open.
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
  /**
   * Origin of the API that serves the realtime stream and its calls, no trailing slash
   * (`https://dogpark.space`). The browser's session cookie authenticates both.
   */
  baseUrl: string;
  /**
   * The `fetch` to use. The browser's own by default, which sends the session cookie; tests under
   * Bun pass one that adds the credentials a browser would.
   */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** Shortest and longest wait before reconnecting (default 1 s and 30 s). For tests. */
  retryMinMs?: number;
  retryMaxMs?: number;
}
