/**
 * `connectRealtime`: the `RealtimeClient` a browser uses, over server-sent events from the webapp's
 * realtime hub. The protocol is `wire.ts`.
 *
 * Browser-safe and runtime-neutral: it needs `fetch`, `ReadableStream`, `TextDecoder`,
 * `AbortController`, `setTimeout` and `queueMicrotask`, nothing of the DOM beyond those and
 * nothing of Node or Bun, so the same code runs in the browser and in tests under Bun. It does not
 * use `EventSource`, which cannot tell a 401 from a dropped connection and reconnects on its own.
 *
 * - One stream at a time. When it drops (or goes silent for three heartbeats) the client waits
 *   with exponential backoff and jitter, opens a new one, and re-subscribes everything live, so
 *   every `onRows` fires again with fresh rows.
 * - Subscribing and unsubscribing are batched per tick into one POST, sent one at a time so an
 *   unsubscribe can never overtake the subscribe it undoes, and with every removal ahead of every
 *   addition, so replacing a subscription never briefly asks for the same rows twice. Before the
 *   stream says hello they wait; the hello re-subscribes everything live then.
 * - Two callers asking for the same rows (the same `subscriptionKey`) share one server
 *   subscription; the hub refuses a second one on a connection.
 * - An error part for a subscription (its view failed, or it was too much at once) goes to each
 *   caller's `onError`, and the subscription is asked for again after a backoff of its own, until
 *   it answers rows.
 * - A 429 (too many streams, or too many requests) is waited out for as long as its `Retry-After`
 *   says, and never less than a few seconds, instead of on the short reconnect backoff.
 * - A 401 (or a 403 `SocialConsentNeeded` / `SocialUnsupported`) on the stream or any request, or
 *   the server ending the stream because the session signed out, ends the client for good: it
 *   stops reconnecting, reports `disconnected`, and hands every subscription an empty set. That is
 *   what the client's `Session` watches for (its own `my_profile` row going away): it then asks
 *   the API, whose 401 signs the device out.
 */

import type { ClientReducerName, ClientReducers, ViewArgs, ViewName, ViewRow } from './contract.ts';
import type { RealtimeClient, RealtimeOptions, RealtimeStatus, Unsubscribe } from './client.ts';
import type { UserRow } from './rows.ts';
import {
  REALTIME_PATHS,
  USERS_PER_SUBSCRIPTION,
  decodeWire,
  encodeWire,
  subscriptionKey,
  type EndEvent,
  type HelloEvent,
  type RowsEvent,
  type SubscriptionSpec,
  type SubscriptionsResponse,
} from './wire.ts';

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Silence allowed before the first hello. */
const CONNECT_IDLE_MS = 30_000;
/** Subscriptions added in one POST; the hub takes at most 256. */
const ADDS_PER_REQUEST = 200;
/** Subscriptions removed in one POST; the hub takes at most 1024. */
const REMOVES_PER_REQUEST = 1_000;
/** Shortest wait after a 429, whatever its `Retry-After` says (or if it says nothing). */
const RATE_LIMITED_MIN_MS = 5_000;
/** Longest `Retry-After` taken at its word. */
const RATE_LIMITED_MAX_MS = 5 * 60_000;
const SIGN_IN_AGAIN = 'Sign in again to continue.';

/** One `subscribe` or `subscribeUsers` call. A users call over many DIDs is several server subscriptions. */
interface Entry {
  parts: Part[];
  onRows: (rows: never[]) => void;
  onError?: (error: Error) => void;
}

/** What a caller asks for: a subscription spec before it has an ID. */
type Wanted = { view: ViewName; args: unknown[] } | { users: string[] };

/** One server subscription, shared by every entry that asks for the same rows. */
interface Part {
  spec: SubscriptionSpec;
  key: string;
  entries: Set<Entry>;
  /** The newest rows. An entry is delivered once every one of its parts has some. */
  latest: unknown[] | null;
  /** Error parts in a row, for this part's own retry backoff. */
  failures: number;
  retry: ReturnType<typeof setTimeout> | undefined;
}

interface Stream {
  generation: number;
  abort: AbortController;
  connectionId: string | null;
  heartbeatMs: number;
}

interface ErrorBody {
  error?: unknown;
  message?: unknown;
}

/** How long a 429 asks to be left alone, within reason. */
function rateLimitedFor(response: Response): number {
  const seconds = Number(response.headers.get('Retry-After'));
  const asked = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
  return Math.min(RATE_LIMITED_MAX_MS, Math.max(RATE_LIMITED_MIN_MS, asked));
}

function endsSession(status: number, code: unknown): boolean {
  return status === 401 || (status === 403 && (code === 'SocialConsentNeeded' || code === 'SocialUnsupported'));
}

async function errorBody(response: Response): Promise<ErrorBody> {
  try {
    const body = decodeWire(await response.text());
    return body !== null && typeof body === 'object' ? (body as ErrorBody) : {};
  } catch {
    return {};
  }
}

function rethrowLater(error: unknown): void {
  // A listener's bug must not stop delivery to the others.
  queueMicrotask(() => {
    throw error;
  });
}

export function connectRealtime(options: RealtimeOptions): RealtimeClient {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
  const retryMin = options.retryMinMs ?? RETRY_MIN_MS;
  const retryMax = options.retryMaxMs ?? RETRY_MAX_MS;

  let status: RealtimeStatus = 'connecting';
  const statusListeners = new Set<(s: RealtimeStatus) => void>();
  /** By server subscription ID. */
  const parts = new Map<string, Part>();
  const byKey = new Map<string, Part>();
  let nextId = 1;

  let stream: Stream | null = null;
  let generation = 0;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Parts the current stream's server side has (or is being told about). */
  const onServer = new Set<string>();
  const toAdd = new Set<string>();
  const toRemove = new Set<string>();
  let opsQueued = false;
  let opsChain: Promise<void> = Promise.resolve();
  /** The session ended: nothing reconnects again. */
  let ended = false;
  let closed = false;

  const setStatus = (next: RealtimeStatus) => {
    if (status === next) return;
    status = next;
    for (const listener of [...statusListeners]) {
      try {
        listener(next);
      } catch (error) {
        rethrowLater(error);
      }
    }
  };

  const post = (path: string, body: unknown, signal?: AbortSignal) =>
    doFetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: encodeWire(body),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });

  const deliver = (entry: Entry) => {
    if (entry.parts.some((p) => p.latest === null)) return;
    const rows = entry.parts.length === 1 ? entry.parts[0]!.latest! : entry.parts.flatMap((p) => p.latest!);
    try {
      entry.onRows(rows as never[]);
    } catch (error) {
      rethrowLater(error);
    }
  };

  const clearIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const armIdle = (s: Stream) => {
    clearIdle();
    const ms = s.connectionId ? s.heartbeatMs * 3 : CONNECT_IDLE_MS;
    idleTimer = setTimeout(() => lost(s.generation), ms);
  };

  /** The session is over: stop for good and empty every subscription. */
  const end = () => {
    if (ended || closed) return;
    ended = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    clearIdle();
    stream?.abort.abort();
    stream = null;
    generation++;
    onServer.clear();
    toAdd.clear();
    toRemove.clear();
    setStatus('disconnected');
    const entries = new Set<Entry>();
    for (const part of parts.values()) {
      clearRetry(part);
      part.latest = [];
      for (const entry of part.entries) entries.add(entry);
    }
    for (const entry of entries) deliver(entry);
  };

  /** Reconnects after the backoff, or after `atLeastMs` if that is longer (a 429's `Retry-After`). */
  const scheduleReconnect = (atLeastMs = 0) => {
    if (closed || ended || retryTimer) return;
    setStatus('disconnected');
    const backoff = Math.min(retryMax, retryMin * 2 ** attempt);
    attempt++;
    const delay = Math.max(atLeastMs, backoff / 2 + Math.random() * (backoff / 2));
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void open();
    }, delay);
  };

  /** The stream of `gen` is gone (dropped, silent, refused). Reconnect, unless a newer one exists. */
  function lost(gen: number, atLeastMs = 0): void {
    if (gen !== generation || !stream) return;
    clearIdle();
    stream.abort.abort();
    stream = null;
    onServer.clear();
    for (const part of parts.values()) clearRetry(part);
    scheduleReconnect(atLeastMs);
  }

  function clearRetry(part: Part): void {
    if (part.retry) clearTimeout(part.retry);
    part.retry = undefined;
  }

  /** The hub dropped `part` with an error part: ask for it again after a backoff of its own. */
  function retryLater(part: Part, s: Stream): void {
    clearRetry(part);
    const delay = Math.min(retryMax, retryMin * 2 ** (part.failures + 1));
    part.failures++;
    part.retry = setTimeout(
      () => {
        part.retry = undefined;
        if (s.generation !== generation || parts.get(part.spec.id) !== part || onServer.has(part.spec.id)) return;
        toAdd.add(part.spec.id);
        scheduleOps();
      },
      delay / 2 + Math.random() * (delay / 2),
    );
  }

  const scheduleOps = () => {
    if (opsQueued) return;
    opsQueued = true;
    queueMicrotask(() => {
      opsQueued = false;
      opsChain = opsChain.then(sendOps, sendOps);
    });
  };

  async function sendOps(): Promise<void> {
    const s = stream;
    if (!s?.connectionId || ended || closed) return;
    const add: SubscriptionSpec[] = [];
    for (const id of toAdd) {
      const part = parts.get(id);
      if (part) add.push(part.spec);
    }
    const remove = [...toRemove];
    toAdd.clear();
    toRemove.clear();
    for (const spec of add) onServer.add(spec.id);
    for (const id of remove) onServer.delete(id);
    // Every removal goes ahead of every addition (the hub applies a request's removals first), so
    // a subscription replaced by one for the same rows is gone before its successor arrives.
    const batches: { remove: string[]; add: SubscriptionSpec[] }[] = [];
    for (let i = 0; i < remove.length; i += REMOVES_PER_REQUEST) batches.push({ remove: remove.slice(i, i + REMOVES_PER_REQUEST), add: [] });
    let a = 0;
    if (batches.length > 0) {
      batches[batches.length - 1]!.add = add.slice(0, ADDS_PER_REQUEST);
      a = ADDS_PER_REQUEST;
    }
    for (; a < add.length; a += ADDS_PER_REQUEST) batches.push({ remove: [], add: add.slice(a, a + ADDS_PER_REQUEST) });
    for (const ops of batches) {
      const batch = { connectionId: s.connectionId, ...ops };
      let response: Response;
      try {
        response = await post(REALTIME_PATHS.subscriptions, batch, s.abort.signal);
      } catch {
        lost(s.generation);
        return;
      }
      if (s.generation !== generation) return;
      if (!response.ok) {
        const body = await errorBody(response);
        // Anything else (the connection the server knew is gone, a refused batch) is mended by a
        // fresh stream, which re-subscribes everything live.
        if (endsSession(response.status, body.error)) end();
        else lost(s.generation, response.status === 429 ? rateLimitedFor(response) : 0);
        return;
      }
      // The hub took the batch: this stream is healthy, so the next drop starts the backoff over.
      attempt = 0;
      let answer: SubscriptionsResponse;
      try {
        answer = decodeWire(await response.text()) as SubscriptionsResponse;
      } catch {
        lost(s.generation);
        return;
      }
      for (const refused of answer.refused ?? []) {
        onServer.delete(refused.id);
        const part = parts.get(refused.id);
        if (part) for (const entry of [...part.entries]) entry.onError?.(new Error(refused.message));
      }
    }
  }

  const onHello = (s: Stream, hello: HelloEvent) => {
    s.connectionId = hello.connectionId;
    s.heartbeatMs = hello.heartbeatMs > 0 ? hello.heartbeatMs : 20_000;
    // The backoff starts over once the hub takes this stream's subscriptions (or now, if there
    // are none): a stream that says hello and is then dropped again keeps backing off.
    if (parts.size === 0) attempt = 0;
    onServer.clear();
    toRemove.clear();
    for (const id of parts.keys()) toAdd.add(id);
    setStatus('connected');
    scheduleOps();
  };

  const onRowsEvent = (s: Stream, event: RowsEvent) => {
    const touched = new Set<Entry>();
    for (const update of event.subs ?? []) {
      const part = parts.get(update.id);
      if (!part) continue;
      if ('error' in update) {
        // The hub has dropped it. Ask again later; until then the callers keep their last rows.
        onServer.delete(update.id);
        for (const entry of [...part.entries]) {
          try {
            entry.onError?.(new Error(update.error));
          } catch (error) {
            rethrowLater(error);
          }
        }
        retryLater(part, s);
        continue;
      }
      part.failures = 0;
      part.latest = Array.isArray(update.rows) ? update.rows : [];
      for (const entry of part.entries) touched.add(entry);
    }
    // Every subscription a commit changed is handed its rows in one go, so stores that combine
    // them never see one without the other.
    for (const entry of touched) deliver(entry);
  };

  const dispatch = (s: Stream, name: string, data: string) => {
    if (s.generation !== generation) return;
    let payload: unknown;
    try {
      payload = decodeWire(data);
    } catch {
      return;
    }
    if (name === 'hello') onHello(s, payload as HelloEvent);
    else if (name === 'rows') onRowsEvent(s, payload as RowsEvent);
    else if (name === 'end') {
      if ((payload as EndEvent).reason === 'signedOut') end();
      else lost(s.generation);
    }
  };

  async function read(s: Stream, body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    armIdle(s);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || s.generation !== generation) break;
        armIdle(s);
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let name = 'message';
          const data: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) name = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          }
          if (data.length > 0) dispatch(s, name, data.join('\n'));
          if (s.generation !== generation) break;
        }
      }
    } catch {
      // Aborted or dropped; either way the stream is over.
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Already closed.
      }
    }
    lost(s.generation);
  }

  async function open(): Promise<void> {
    if (closed || ended) return;
    const s: Stream = { generation: ++generation, abort: new AbortController(), connectionId: null, heartbeatMs: 20_000 };
    stream = s;
    setStatus('connecting');
    let response: Response;
    try {
      response = await doFetch(`${base}${REALTIME_PATHS.stream}`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: s.abort.signal,
      });
    } catch {
      lost(s.generation);
      return;
    }
    if (s.generation !== generation) {
      s.abort.abort();
      return;
    }
    if (!response.ok || !response.body) {
      const body = await errorBody(response);
      if (endsSession(response.status, body.error)) end();
      else lost(s.generation, response.status === 429 ? rateLimitedFor(response) : 0);
      return;
    }
    await read(s, response.body);
  }

  const newId = () => `s${(nextId++).toString(36)}`;

  /** Gives `entry` a part for each spec, joining a live one with the same key where there is one. */
  const addEntry = (entry: Entry, specs: Wanted[]): Unsubscribe => {
    let live = true;
    let added = false;
    for (const wanted of specs) {
      const key = subscriptionKey(wanted);
      let part = byKey.get(key);
      if (!part) {
        const spec: SubscriptionSpec = { id: newId(), ...wanted };
        part = { spec, key, entries: new Set(), latest: null, failures: 0, retry: undefined };
        parts.set(spec.id, part);
        byKey.set(key, part);
        toAdd.add(spec.id);
        added = true;
      }
      part.entries.add(entry);
      entry.parts.push(part);
    }
    if (added) scheduleOps();
    // Every part already had rows: deliver them as the hub would have, after this call returns.
    else
      queueMicrotask(() => {
        if (live) deliver(entry);
      });
    return () => {
      if (!live) return;
      live = false;
      for (const part of entry.parts) {
        part.entries.delete(entry);
        if (part.entries.size > 0) continue;
        const id = part.spec.id;
        clearRetry(part);
        parts.delete(id);
        byKey.delete(part.key);
        if (toAdd.delete(id)) continue;
        if (onServer.has(id)) toRemove.add(id);
      }
      if (toRemove.size > 0) scheduleOps();
    };
  };

  const nothing: Unsubscribe = () => undefined;

  void open();

  return {
    status: () => status,
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    subscribe<V extends ViewName>(view: V, args: ViewArgs<V>, onRows: (rows: ViewRow<V>[]) => void, onError?: (error: Error) => void): Unsubscribe {
      if (closed) return nothing;
      if (ended) {
        queueMicrotask(() => onRows([]));
        return nothing;
      }
      const entry: Entry = { parts: [], onRows: onRows as (rows: never[]) => void, ...(onError ? { onError } : {}) };
      return addEntry(entry, [{ view, args: [...args] }]);
    },
    subscribeUsers(dids: readonly string[], onRows: (rows: UserRow[]) => void): Unsubscribe {
      if (closed) return nothing;
      const wanted = [...new Set(dids)].sort();
      if (wanted.length === 0 || ended) {
        queueMicrotask(() => onRows([]));
        return nothing;
      }
      const entry: Entry = { parts: [], onRows: onRows as (rows: never[]) => void };
      const specs: { users: string[] }[] = [];
      for (let i = 0; i < wanted.length; i += USERS_PER_SUBSCRIPTION) specs.push({ users: wanted.slice(i, i + USERS_PER_SUBSCRIPTION) });
      return addEntry(entry, specs);
    },
    async call<R extends ClientReducerName>(reducer: R, args: ClientReducers[R]): Promise<void> {
      if (closed) throw new Error('This connection has been closed.');
      if (ended) throw new Error(SIGN_IN_AGAIN);
      let response: Response;
      try {
        response = await post(REALTIME_PATHS.call, { reducer, args });
      } catch {
        throw new Error('Not connected. Try again in a moment.');
      }
      if (response.ok) return;
      const body = await errorBody(response);
      const message = typeof body.message === 'string' && body.message ? body.message : 'Something went wrong. Please try again.';
      if (endsSession(response.status, body.error)) {
        end();
        throw new Error(message);
      }
      throw new Error(message);
    },
    close() {
      if (closed) return;
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      clearIdle();
      stream?.abort.abort();
      stream = null;
      generation++;
      for (const part of parts.values()) clearRetry(part);
      parts.clear();
      byKey.clear();
      onServer.clear();
      toAdd.clear();
      toRemove.clear();
      setStatus('disconnected');
    },
  };
}
