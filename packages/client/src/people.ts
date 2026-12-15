/**
 * The people directory: resolves DIDs to public `user` rows so any list can show names and avatars.
 *
 * Stores ask for the DIDs they show (`track`), reference counted. Requests made in the same tick are
 * batched into one `subscribeUsers` call over the whole wanted set, and a DID wanted by ten lists is
 * subscribed once. Rows stay cached after nobody wants them any more, so going back to a screen
 * shows names at once.
 */

import { derived, readable, writable, type Readable } from 'svelte/store';
import type { Unsubscribe, UserRow } from '@dogpark/index';
import type { RealtimeHub } from './live.ts';
import { waitFor } from './live.ts';

/** What a UI needs to show a person. Falls back to the handle or DID while the row loads. */
export interface Person {
  did: string;
  handle: string;
  displayName: string;
  avatarUrl: string;
  /** False until the person's `user` row has arrived (or if they never used the social space). */
  known: boolean;
  /** Encrypted-chat public key, base64url. Empty if they have not set up encrypted chat. */
  e2eePublicKey: string;
}

export function personFrom(did: string, row: UserRow | undefined): Person {
  if (!row) return { did, handle: '', displayName: shortDid(did), avatarUrl: '', known: false, e2eePublicKey: '' };
  return {
    did,
    handle: row.handle,
    displayName: row.displayName || row.handle || shortDid(did),
    avatarUrl: row.avatarUrl,
    known: true,
    e2eePublicKey: row.e2eePublicKey,
  };
}

function shortDid(did: string): string {
  const tail = did.split(':').pop() ?? did;
  return tail.length > 10 ? `${tail.slice(0, 8)}…` : tail;
}

export type PeopleMap = ReadonlyMap<string, UserRow>;

export class People {
  private readonly wanted = new Map<string, number>();
  private readonly cache = writable<Map<string, UserRow>>(new Map());
  /** DIDs the live subscription has answered for at least once (whether or not a row exists). */
  private readonly covered = writable<ReadonlySet<string>>(new Set());
  private subscribedKey = '';
  private current: Unsubscribe | null = null;
  private pending: Unsubscribe | null = null;
  private flushScheduled = false;

  /** Every row resolved so far. */
  readonly users: Readable<PeopleMap>;

  constructor(private readonly hub: RealtimeHub) {
    this.users = { subscribe: this.cache.subscribe };
    hub.onClient((client) => {
      if (!client) this.covered.set(new Set());
    });
  }

  /** Asks for these DIDs to be resolved and kept live until the returned function is called. */
  track(dids: Iterable<string>): () => void {
    const list = [...new Set(dids)].filter(Boolean);
    let changed = false;
    for (const did of list) {
      const count = this.wanted.get(did) ?? 0;
      this.wanted.set(did, count + 1);
      if (count === 0) changed = true;
    }
    if (changed) this.scheduleFlush();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      let shrank = false;
      for (const did of list) {
        const count = (this.wanted.get(did) ?? 1) - 1;
        if (count <= 0) {
          this.wanted.delete(did);
          shrank = true;
        } else this.wanted.set(did, count);
      }
      if (shrank) this.scheduleFlush();
    };
  }

  /** One person, live while subscribed. */
  person(did: string): Readable<Person> {
    return this.attach(readable(did), (d) => [d], (d, users) => personFrom(d, users.get(d)));
  }

  /** Several people, live while subscribed. */
  many(dids: readonly string[]): Readable<ReadonlyMap<string, Person>> {
    return this.attach(readable(dids), (d) => d, (d, users) => new Map(d.map((did) => [did, personFrom(did, users.get(did))])));
  }

  /** The cached row of a person, if any. Does not subscribe. */
  cached(did: string): UserRow | undefined {
    let row: UserRow | undefined;
    this.cache.subscribe((m) => (row = m.get(did)))();
    return row;
  }

  /**
   * Resolves these DIDs once: waits until the live subscription has answered for all of them and
   * returns the rows that exist. A DID with no row (someone who never used the social space) is absent.
   */
  async fetch(dids: readonly string[], timeoutMs = 10_000): Promise<Map<string, UserRow>> {
    const release = this.track(dids);
    try {
      await waitFor(this.covered, (set) => dids.every((d) => set.has(d)), timeoutMs);
      const out = new Map<string, UserRow>();
      this.cache.subscribe((m) => {
        for (const did of dids) {
          const row = m.get(did);
          if (row) out.set(did, row);
        }
      })();
      return out;
    } finally {
      release();
    }
  }

  /**
   * Makes a store that follows `source`, keeps the people `pick` names tracked while it has
   * subscribers, and rebuilds its value with `build` whenever the source or any of those rows changes.
   */
  attach<T, U>(source: Readable<T>, pick: (value: T) => Iterable<string>, build: (value: T, users: PeopleMap) => U): Readable<U> {
    const combined = derived([source, this.cache], ([value, users]) => ({ value, users }));
    return readable<U>(undefined as unknown as U, (set) => {
      let release: (() => void) | null = null;
      let trackedKey = '';
      const off = combined.subscribe(({ value, users }) => {
        const dids = [...new Set(pick(value))].sort();
        const key = dids.join(' ');
        if (key !== trackedKey) {
          const previous = release;
          release = this.track(dids);
          previous?.();
          trackedKey = key;
        }
        set(build(value, users));
      });
      return () => {
        off();
        release?.();
      };
    });
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    void Promise.resolve().then(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }

  private flush(): void {
    const dids = [...this.wanted.keys()].sort();
    const key = dids.join(' ');
    if (key === this.subscribedKey) return;
    this.subscribedKey = key;
    this.pending?.();
    this.pending = null;
    if (dids.length === 0) {
      this.current?.();
      this.current = null;
      return;
    }
    // The new subscription replaces the old one only once it has delivered, so no name blinks out.
    let delivered = false;
    let unsubscribe: Unsubscribe | null = null;
    const stop = () => unsubscribe?.();
    unsubscribe = this.hub.users(dids).subscribe((state) => {
      if (state.status !== 'ready') return;
      this.cache.update((map) => {
        const next = new Map(map);
        for (const row of state.data) next.set(row.did, row);
        return next;
      });
      this.covered.update((set) => new Set([...set, ...dids]));
      if (!delivered) {
        delivered = true;
        if (this.pending === stop) {
          this.current?.();
          this.current = stop;
          this.pending = null;
        }
      }
    });
    if (delivered) {
      this.current?.();
      this.current = stop;
    } else {
      this.pending = stop;
    }
  }
}
