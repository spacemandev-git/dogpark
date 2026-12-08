/**
 * The realtime hub: one place that owns the SpacetimeDB connection and every view subscription.
 *
 * Stores never subscribe to SpacetimeDB themselves. They ask the hub for a (view, arguments) pair,
 * and the hub keeps one subscription per pair, shared by every store that asks for it, started by
 * the first subscriber and stopped by the last. Subscriptions are opened when the connection
 * exists (after sign-in), torn down when it goes away (sign-out), and re-opened after an error once
 * the connection reports `connected` again.
 */

import { derived, readable, writable, type Readable } from 'svelte/store';
import type {
  ClientReducerName,
  ClientReducers,
  RealtimeClient,
  RealtimeStatus,
  Unsubscribe,
  UserRow,
  ViewArgs,
  ViewName,
  ViewRow,
} from '@dogpark/stdb';
import { ApiClientError } from './api.ts';

export type LoadStatus = 'loading' | 'ready' | 'error';

/** What every store with remote data exposes, so UIs can show loading, empty and error states. */
export interface Loadable<T> {
  status: LoadStatus;
  data: T;
  /** A message for the person using the app, when `status` is `error`. */
  error: string | null;
}

export function loading<T>(data: T): Loadable<T> {
  return { status: 'loading', data, error: null };
}

export function ready<T>(data: T): Loadable<T> {
  return { status: 'ready', data, error: null };
}

/** `offline` means there is no connection at all: nobody is signed in yet, or the client was shut down. */
export type ConnectionStatus = RealtimeStatus | 'offline';

type Starter<Row> = (client: RealtimeClient, onRows: (rows: Row[]) => void, onError: (error: Error) => void) => Unsubscribe;

interface Entry<Row> {
  key: string;
  refs: number;
  state: Loadable<Row[]>;
  listeners: Set<(state: Loadable<Row[]>) => void>;
  stop: Unsubscribe | null;
  starter: Starter<Row>;
}

export class RealtimeHub {
  private client: RealtimeClient | null = null;
  private clientStatusOff: Unsubscribe | null = null;
  // Rows are typed per entry by the key's view; the map itself cannot express that.
  private readonly entries = new Map<string, Entry<unknown>>();
  private readonly statusStore = writable<ConnectionStatus>('offline');
  private readonly clientListeners = new Set<(client: RealtimeClient | null) => void>();

  readonly status: Readable<ConnectionStatus> = { subscribe: this.statusStore.subscribe };

  get connected(): RealtimeClient | null {
    return this.client;
  }

  /** Hands the hub a new connection. Every active subscription opens on it. */
  attach(client: RealtimeClient): void {
    this.detach();
    this.client = client;
    this.statusStore.set(client.status());
    let previous = client.status();
    this.clientStatusOff = client.onStatus((status) => {
      this.statusStore.set(status);
      // Recovery: a subscription that failed is retried when the connection comes back.
      if (status === 'connected' && previous !== 'connected') {
        for (const entry of this.entries.values()) {
          if (entry.state.status === 'error') this.restart(entry);
        }
      }
      previous = status;
    });
    for (const entry of this.entries.values()) this.start(entry);
    for (const listener of this.clientListeners) listener(client);
  }

  /** Drops the connection (sign-out). Active stores fall back to `loading` with no data. */
  detach(): void {
    if (!this.client) return;
    for (const entry of this.entries.values()) {
      entry.stop?.();
      entry.stop = null;
      this.emit(entry, loading([]));
    }
    this.clientStatusOff?.();
    this.clientStatusOff = null;
    const client = this.client;
    this.client = null;
    this.statusStore.set('offline');
    for (const listener of this.clientListeners) listener(null);
    client.close();
  }

  onClient(listener: (client: RealtimeClient | null) => void): Unsubscribe {
    this.clientListeners.add(listener);
    return () => this.clientListeners.delete(listener);
  }

  /** A store of a view's rows, shared with every other store asking for the same view and arguments. */
  view<V extends ViewName>(view: V, args: ViewArgs<V>): Readable<Loadable<ViewRow<V>[]>> {
    const key = `${view}:${JSON.stringify(args)}`;
    return this.source<ViewRow<V>>(key, (client, onRows, onError) => client.subscribe(view, args, onRows, onError));
  }

  /** A store of public profile rows for a set of DIDs. */
  users(dids: readonly string[]): Readable<Loadable<UserRow[]>> {
    const sorted = [...new Set(dids)].sort();
    return this.source<UserRow>(`users:${JSON.stringify(sorted)}`, (client, onRows) => client.subscribeUsers(sorted, onRows));
  }

  /** Calls a client reducer. Fails with `NetworkError` when there is no connection. */
  async call<R extends ClientReducerName>(reducer: R, args: ClientReducers[R]): Promise<void> {
    if (!this.client) throw new ApiClientError('NetworkError', 'Not connected to Dog Park yet. Try again in a moment.', 0);
    await this.client.call(reducer, args);
  }

  /** How many shared subscriptions are open. For tests and diagnostics. */
  get activeCount(): number {
    return this.entries.size;
  }

  private source<Row>(key: string, starter: Starter<Row>): Readable<Loadable<Row[]>> {
    return readable<Loadable<Row[]>>(loading([]), (set) => {
      const entry = this.acquire(key, starter);
      entry.listeners.add(set);
      set(entry.state);
      return () => {
        entry.listeners.delete(set);
        this.release(entry);
      };
    });
  }

  private acquire<Row>(key: string, starter: Starter<Row>): Entry<Row> {
    let entry = this.entries.get(key) as Entry<Row> | undefined;
    if (!entry) {
      entry = { key, refs: 0, state: loading([]), listeners: new Set(), stop: null, starter };
      this.entries.set(key, entry as Entry<unknown>);
    }
    entry.refs++;
    if (entry.refs === 1) this.start(entry);
    return entry;
  }

  private release<Row>(entry: Entry<Row>): void {
    entry.refs--;
    if (entry.refs > 0) return;
    entry.stop?.();
    entry.stop = null;
    this.entries.delete(entry.key);
  }

  private start<Row>(entry: Entry<Row>): void {
    const client = this.client;
    if (!client || entry.stop) return;
    let live = true;
    const stop = entry.starter(
      client,
      (rows) => {
        if (live) this.emit(entry, ready(rows));
      },
      (error) => {
        if (!live) return;
        this.emit(entry, { status: 'error', data: entry.state.data, error: error.message || 'Could not load this.' });
      },
    );
    entry.stop = () => {
      live = false;
      stop();
    };
  }

  private restart<Row>(entry: Entry<Row>): void {
    entry.stop?.();
    entry.stop = null;
    this.emit(entry, { status: 'loading', data: entry.state.data, error: null });
    this.start(entry);
  }

  private emit<Row>(entry: Entry<Row>, state: Loadable<Row[]>): void {
    entry.state = state;
    for (const listener of entry.listeners) listener(state);
  }
}

/**
 * Combines loadables: `error` if any failed, `loading` if any is still loading, else `ready`.
 * The data is always computed, so a partly loaded screen can still render what it has.
 */
export function combine<S extends readonly Readable<Loadable<unknown>>[], T>(
  stores: S,
  fn: (data: { [K in keyof S]: S[K] extends Readable<Loadable<infer D>> ? D : never }) => T,
): Readable<Loadable<T>> {
  return derived(stores as unknown as Readable<Loadable<unknown>>[], (states) => {
    const data = states.map((s) => s.data) as { [K in keyof S]: S[K] extends Readable<Loadable<infer D>> ? D : never };
    const failed = states.find((s) => s.status === 'error');
    const status: LoadStatus = failed ? 'error' : states.some((s) => s.status === 'loading') ? 'loading' : 'ready';
    return { status, data: fn(data), error: failed?.error ?? null };
  });
}

/** A loadable with a "more is on its way" flag, for stores whose window can grow. */
export type Paged<T> = Loadable<T> & {
  /** True while a larger window is loading; the data shown is still the previous window. */
  loadingMore: boolean;
};

/**
 * Follows a store of arguments and shows the inner store those arguments make. When the arguments
 * change, the previous inner store stays subscribed and shown until the new one is ready, so
 * "load more" never empties the list in between.
 */
export function switchOn<A, T>(args: Readable<A>, make: (args: A) => Readable<Loadable<T>>, empty: T): Readable<Paged<T>> {
  return readable<Paged<T>>({ ...loading(empty), loadingMore: false }, (set) => {
    let current: { off: Unsubscribe; state: Loadable<T> } | null = null;
    let pending: { off: Unsubscribe; state: Loadable<T> } | null = null;

    const publish = () => {
      if (pending && current && current.state.status !== 'loading') {
        set({ ...current.state, loadingMore: true });
      } else if (current) {
        set({ ...current.state, loadingMore: false });
      }
    };

    const offArgs = args.subscribe((value) => {
      const holder = { off: (() => {}) as Unsubscribe, state: loading(empty) as Loadable<T> };
      const showingSomething = current !== null && current.state.status !== 'loading';
      if (showingSomething) {
        pending?.off();
        pending = holder;
      } else {
        current?.off();
        pending?.off();
        pending = null;
        current = holder;
      }
      holder.off = make(value).subscribe((state) => {
        holder.state = state;
        if (holder === pending && state.status !== 'loading') {
          current?.off();
          current = holder;
          pending = null;
        }
        publish();
      });
      publish();
    });

    return () => {
      offArgs();
      current?.off();
      pending?.off();
      current = null;
      pending = null;
    };
  });
}

/** The current value of a store, read once. */
export function peek<T>(store: Readable<T>): T {
  let value!: T;
  store.subscribe((v) => (value = v))();
  return value;
}

/**
 * Resolves with the first value of `store` that passes `test`, or rejects after `timeoutMs`.
 * Holds a subscription only while waiting.
 */
export function waitFor<T>(store: Readable<T>, test: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let off: Unsubscribe | null = null;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      off?.();
      reject(new Error('Timed out waiting for data from Dog Park.'));
    }, timeoutMs);
    off = store.subscribe((value) => {
      if (done || !test(value)) return;
      done = true;
      clearTimeout(timer);
      // The first call can arrive before `off` is assigned.
      void Promise.resolve().then(() => off?.());
      resolve(value);
    });
    if (done) off();
  });
}

/**
 * Keeps one inner store per key of `keys` subscribed (adding and dropping them as the keys change)
 * and shows their latest values by key. Used for "one small subscription per item" lists, such as
 * the newest message of each chat.
 */
export function fanOut<T>(keys: Readable<readonly string[]>, make: (key: string) => Readable<T>): Readable<ReadonlyMap<string, T>> {
  return readable<ReadonlyMap<string, T>>(new Map(), (set) => {
    const inner = new Map<string, { off: Unsubscribe; value: T | undefined; seen: boolean }>();
    let started = false;
    const publish = () => {
      const out = new Map<string, T>();
      for (const [key, entry] of inner) if (entry.seen) out.set(key, entry.value as T);
      set(out);
    };
    const offKeys = keys.subscribe((list) => {
      const wanted = new Set(list);
      for (const [key, entry] of inner) {
        if (!wanted.has(key)) {
          entry.off();
          inner.delete(key);
        }
      }
      for (const key of wanted) {
        if (inner.has(key)) continue;
        const entry: { off: Unsubscribe; value: T | undefined; seen: boolean } = { off: () => {}, value: undefined, seen: false };
        inner.set(key, entry);
        entry.off = make(key).subscribe((value) => {
          entry.value = value;
          entry.seen = true;
          if (started) publish();
        });
      }
      started = true;
      publish();
    });
    return () => {
      offKeys();
      for (const entry of inner.values()) entry.off();
      inner.clear();
    };
  });
}

/** Keeps a store's keys array identity stable while its content is unchanged, so `fanOut` does no work. */
export function stableKeys<T>(source: Readable<T>, pick: (value: T) => string[]): Readable<readonly string[]> {
  return readable<readonly string[]>([], (set) => {
    let last = '';
    return source.subscribe((value) => {
      const keys = [...new Set(pick(value))].sort();
      const joined = keys.join('\n');
      if (joined === last) return;
      last = joined;
      set(keys);
    });
  });
}
