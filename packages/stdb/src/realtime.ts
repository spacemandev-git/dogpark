/**
 * `connectRealtime`: the `RealtimeClient` web and mobile use, over the SpacetimeDB SDK.
 *
 * Browser-safe and NativeScript-safe: no Node or Bun APIs. What the SDK needs from its runtime:
 * `fetch` (one POST per connect, to swap the token for a short-lived one), `URL` and
 * `URLSearchParams`, `TextEncoder`/`TextDecoder` (UTF-8), `DataView` and `BigInt`,
 * `queueMicrotask`, `setTimeout`, `Math.random`, and a WebSocket that can deliver binary frames
 * as `ArrayBuffer`. `DecompressionStream` is optional: without it, or with an injected WebSocket,
 * the connection asks the server for uncompressed frames.
 *
 * Reconnects are ours, not the SDK's: after any disconnect we wait with exponential backoff and
 * jitter, fetch a fresh token from `options.token()`, open a new connection, and replay every live
 * subscription. Each subscription's `onRows` fires again once its replay is applied.
 */

import type { ClientReducerName, ClientReducers, ViewArgs, ViewName, ViewRow } from './contract.ts';
import type { RealtimeClient, RealtimeOptions, RealtimeStatus, Unsubscribe } from './client.ts';
import type { UserRow } from './rows.ts';
import { setGlobalLogLevel } from 'spacetimedb';
import { DbConnection } from './generated/index.ts';
import { usersSql, viewQuery } from './sql.ts';
import { accessorName, selectRows } from './view-filters.ts';

const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

/**
 * What we use of a generated table handle. A table or view whose rows have a primary key (most of
 * the `my_*` views: they hand out a table's own rows) also has `onUpdate`, and that is the only
 * thing that fires when one of its rows changes: the SDK pairs the delete and the insert of one
 * key and reports neither.
 */
interface CacheTable {
  iter(): Iterable<unknown>;
  onInsert(cb: (...a: unknown[]) => void): void;
  onDelete(cb: (...a: unknown[]) => void): void;
  onUpdate?(cb: (...a: unknown[]) => void): void;
  removeOnInsert(cb: (...a: unknown[]) => void): void;
  removeOnDelete(cb: (...a: unknown[]) => void): void;
  removeOnUpdate?(cb: (...a: unknown[]) => void): void;
}

interface SdkHandle {
  unsubscribe(): void;
}

/** One live subscription: which cache it reads, which rows it keeps, and where they go. */
interface Sub {
  /** Generated accessor of the cache (`groupPosts`, `user`). */
  table: string;
  queries: string[];
  select: (rows: unknown[]) => unknown[];
  onRows: (rows: unknown[]) => void;
  onError?: (error: Error) => void;
  handle?: SdkHandle;
  applied: boolean;
  /** Bumped on every (re)subscribe so a stale `onApplied` is ignored. */
  generation: number;
}

// ---- WebSocket for runtimes without a global one ---------------------------------------

interface SocketArgs {
  url: URL;
  wsProtocol: string[];
  nameOrAddress: string;
  authToken?: string;
  connectionId?: string;
}

interface MinimalSocket {
  readonly protocol: string;
  readonly readyState?: number;
  binaryType?: string;
  send(data: Uint8Array): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

type SocketCtor = new (url: string, protocols?: string | string[]) => MinimalSocket;

function toBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error('The WebSocket delivered a frame that is not binary.');
}

/**
 * Opens the SDK's socket with an injected constructor. Mirrors the SDK's own `openWebSocket`
 * (token swap, then `/v1/database/<name>/subscribe`), always without compression: each server
 * frame then starts with the tag byte 0, which we strip as the SDK's own adapter does.
 */
function socketFactory(WS: SocketCtor) {
  return async (args: SocketArgs) => {
    const base = new URL(args.url.toString());
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    let shortToken: string | undefined;
    if (args.authToken) {
      const tokenUrl = new URL('v1/identity/websocket-token', base);
      tokenUrl.protocol = base.protocol === 'wss:' ? 'https:' : 'http:';
      const res = await fetch(tokenUrl.toString(), { method: 'POST', headers: { Authorization: `Bearer ${args.authToken}` } });
      if (!res.ok) throw new Error(`Failed to verify token: ${res.status}`);
      shortToken = ((await res.json()) as { token: string }).token;
    }
    const url = new URL(`v1/database/${args.nameOrAddress}/subscribe`, base);
    if (shortToken) url.searchParams.set('token', shortToken);
    url.searchParams.set('compression', 'None');
    if (args.connectionId) url.searchParams.set('connection_id', args.connectionId);
    const ws = new WS(url.toString(), args.wsProtocol);
    ws.binaryType = 'arraybuffer';
    return {
      get protocol() {
        return ws.protocol;
      },
      get readyState() {
        return ws.readyState;
      },
      send: (msg: Uint8Array) => ws.send(msg),
      close: () => ws.close(),
      set onopen(h: () => void) {
        ws.onopen = () => h();
      },
      set onclose(h: (ev: unknown) => void) {
        ws.onclose = h;
      },
      set onerror(h: (ev: unknown) => void) {
        ws.onerror = h;
      },
      set onmessage(h: (msg: { data: Uint8Array }) => void) {
        ws.onmessage = (ev) => {
          const bytes = toBytes(ev.data);
          if (bytes[0] !== 0) {
            ws.close();
            return;
          }
          h({ data: bytes.subarray(1) });
        };
      },
    };
  };
}

// ---- The client -----------------------------------------------------------------------

export function connectRealtime(options: RealtimeOptions): RealtimeClient {
  // The SDK logs every connect attempt at info; keep its own warnings and errors only.
  setGlobalLogLevel('warn');
  let status: RealtimeStatus = 'connecting';
  const statusListeners = new Set<(s: RealtimeStatus) => void>();
  const subs = new Set<Sub>();
  let conn: DbConnection | undefined;
  let connected = false;
  let closed = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Caches we listen to on the current connection, and their listener. */
  let listening = new Map<string, () => void>();
  const dirty = new Set<string>();
  let flushQueued = false;

  const setStatus = (next: RealtimeStatus) => {
    if (status === next) return;
    status = next;
    for (const l of statusListeners) l(next);
  };

  const cache = (table: string): CacheTable | undefined => {
    const db = conn?.db as unknown as Record<string, CacheTable | undefined> | undefined;
    return db?.[table];
  };

  const deliver = (sub: Sub) => {
    const t = cache(sub.table);
    if (!t || !sub.applied) return;
    try {
      sub.onRows(sub.select([...t.iter()]));
    } catch (error) {
      // A listener's bug must not stop delivery to the others.
      queueMicrotask(() => {
        throw error;
      });
    }
  };

  const flush = () => {
    flushQueued = false;
    const tables = [...dirty];
    dirty.clear();
    for (const sub of subs) if (tables.includes(sub.table)) deliver(sub);
  };

  const markDirty = (table: string) => {
    dirty.add(table);
    if (!flushQueued) {
      flushQueued = true;
      queueMicrotask(flush);
    }
  };

  const listen = (table: string) => {
    if (listening.has(table)) return;
    const t = cache(table);
    if (!t) return;
    const cb = () => markDirty(table);
    t.onInsert(cb);
    t.onDelete(cb);
    t.onUpdate?.(cb);
    listening.set(table, cb);
  };

  const start = (sub: Sub) => {
    if (!conn || !connected) return;
    listen(sub.table);
    const generation = ++sub.generation;
    sub.applied = false;
    sub.handle = conn
      .subscriptionBuilder()
      .onApplied(() => {
        if (!subs.has(sub) || sub.generation !== generation) return;
        sub.applied = true;
        deliver(sub);
      })
      .onError((ctx: unknown, err?: unknown) => {
        if (!subs.has(sub) || sub.generation !== generation) return;
        const e = err ?? (ctx as { event?: unknown }).event;
        sub.onError?.(e instanceof Error ? e : new Error(String(e)));
      })
      .subscribe(sub.queries) as SdkHandle;
  };

  const stop = (sub: Sub) => {
    const handle = sub.handle;
    sub.handle = undefined;
    sub.applied = false;
    try {
      handle?.unsubscribe();
    } catch {
      // Already ended, or the connection is gone; either way nothing is left to undo.
    }
  };

  const dropConnection = () => {
    const old = conn;
    conn = undefined;
    connected = false;
    for (const [table, cb] of listening) {
      const t = (old?.db as unknown as Record<string, CacheTable | undefined> | undefined)?.[table];
      t?.removeOnInsert(cb);
      t?.removeOnDelete(cb);
      t?.removeOnUpdate?.(cb);
    }
    listening = new Map();
    for (const sub of subs) {
      sub.handle = undefined;
      sub.applied = false;
    }
    try {
      old?.disconnect();
    } catch {
      // Not connected yet.
    }
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer) return;
    setStatus('disconnected');
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
    attempt++;
    retryTimer = setTimeout(
      () => {
        retryTimer = undefined;
        void open();
      },
      delay / 2 + Math.random() * (delay / 2),
    );
  };

  const open = async () => {
    if (closed) return;
    setStatus('connecting');
    let token: string;
    try {
      token = await options.token();
    } catch {
      scheduleReconnect();
      return;
    }
    if (closed) return;
    let builder = DbConnection.builder()
      .withUri(options.uri)
      .withDatabaseName(options.database)
      .withToken(token);
    if (options.WebSocket) {
      builder = builder
        .withCompression('none')
        .withWSFn(socketFactory(options.WebSocket as SocketCtor) as unknown as Parameters<typeof builder.withWSFn>[0]);
    } else if (typeof DecompressionStream === 'undefined') {
      builder = builder.withCompression('none');
    }
    const lost = (c: DbConnection) => {
      if (c !== conn) return;
      dropConnection();
      scheduleReconnect();
    };
    conn = builder
      .onConnect((c) => {
        if (c !== conn || closed) return;
        connected = true;
        attempt = 0;
        setStatus('connected');
        for (const sub of subs) start(sub);
      })
      .onConnectError((c) => lost(c as DbConnection))
      .onDisconnect((c) => lost(c as DbConnection))
      .build();
  };

  const addSub = (sub: Sub): Unsubscribe => {
    subs.add(sub);
    start(sub);
    return () => {
      if (!subs.delete(sub)) return;
      stop(sub);
    };
  };

  void open();

  return {
    status: () => status,
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    subscribe<V extends ViewName>(
      view: V,
      args: ViewArgs<V>,
      onRows: (rows: ViewRow<V>[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      let query: string;
      try {
        query = viewQuery(view, args);
      } catch (error) {
        const e = error instanceof Error ? error : new Error(String(error));
        queueMicrotask(() => onError?.(e));
        return () => {};
      }
      const frozen = [...args] as unknown as ViewArgs<V>;
      return addSub({
        table: accessorName(view),
        queries: [query],
        select: (rows) => selectRows(view, rows as ViewRow<V>[], frozen),
        onRows: onRows as (rows: unknown[]) => void,
        onError,
        applied: false,
        generation: 0,
      });
    },
    subscribeUsers(dids, onRows) {
      const wanted = new Set(dids);
      if (wanted.size === 0) {
        queueMicrotask(() => onRows([]));
        return () => {};
      }
      return addSub({
        table: 'user',
        queries: usersSql([...wanted]),
        select: (rows) => (rows as UserRow[]).filter((r) => wanted.has(r.did)),
        onRows: onRows as (rows: unknown[]) => void,
        applied: false,
        generation: 0,
      });
    },
    async call<R extends ClientReducerName>(reducer: R, args: ClientReducers[R]): Promise<void> {
      if (!conn || !connected) throw new Error('Not connected. Try again in a moment.');
      const fn = (conn.reducers as unknown as Record<string, ((a: unknown) => Promise<void>) | undefined>)[
        accessorName(reducer)
      ];
      if (!fn) throw new Error(`Unknown reducer ${reducer}.`);
      try {
        await fn.call(conn.reducers, args);
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error));
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      for (const sub of subs) stop(sub);
      subs.clear();
      dropConnection();
      setStatus('disconnected');
    },
  };
}
