/**
 * What a home keeps about members of other deployments who visit its groups (docs/federation.md,
 * "Neither copies"): who they are, which app they came from, the terms they accepted, when they
 * were last here, and the site admins' blocks. The site keeps it in Postgres
 * (`src/lib/server/social/federation/home-store.ts`); `createMemoryHomeStore` is the same rules in
 * memory, for the route tests.
 */

export interface FederationPerson {
  did: string;
  handle: string;
  displayName: string;
  /** Their app, `did:web:<host>`, as they said. */
  app: string;
  /** The host of their account server, from their DID document. */
  pdsHost: string;
  termsVersion: string | null;
  firstSeen: number;
  lastSeen: number;
  blockedAt: number | null;
}

export interface BlockedHost {
  host: string;
  blockedAt: number;
}

export interface FederationHomeStore {
  /** Whether this DID has an account on this site, and whether a site admin suspended it. Null: none. */
  localAccount(did: string): Promise<{ suspended: boolean } | null>;
  person(did: string): Promise<FederationPerson | null>;
  /** Notes a new session: makes the row, or brings it up to date. Never touches a block. */
  seen(person: Omit<FederationPerson, 'firstSeen' | 'lastSeen' | 'blockedAt'>, at: number): Promise<void>;
  /** The visitors seen most recently, blocked ones included. */
  recent(limit: number): Promise<FederationPerson[]>;
  /**
   * DIDs of visitors last seen before `before`, longest gone first, at most `limit`: candidates for
   * removing their user rows, which the caller checks one by one. Blocked ones are left out. The
   * Postgres store also leaves out those with no user row, and those with a membership or a post,
   * so a batch is not spent on people who would be kept.
   */
  idle(before: number, limit: number): Promise<string[]>;
  /** `by` is the site admin's account, when there is one. */
  block(did: string, by: string | null, at: number): Promise<void>;
  unblock(did: string): Promise<void>;
  blockedHosts(): Promise<BlockedHost[]>;
  blockHost(host: string, by: string | null, at: number): Promise<void>;
  unblockHost(host: string): Promise<void>;
}

/** The store in memory. `accounts` stands for the site's accounts: DID to whether it is suspended. */
export function createMemoryHomeStore(accounts: Map<string, boolean> = new Map()): FederationHomeStore & { accounts: Map<string, boolean> } {
  const people = new Map<string, FederationPerson>();
  const hosts = new Map<string, BlockedHost>();
  return {
    accounts,
    async localAccount(did) {
      const suspended = accounts.get(did);
      return suspended === undefined ? null : { suspended };
    },
    async person(did) {
      const row = people.get(did);
      return row ? { ...row } : null;
    },
    async seen(person, at) {
      const before = people.get(person.did);
      people.set(person.did, { ...person, firstSeen: before?.firstSeen ?? at, lastSeen: at, blockedAt: before?.blockedAt ?? null });
    },
    async recent(limit) {
      return [...people.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, limit).map((row) => ({ ...row }));
    },
    async idle(before, limit) {
      return [...people.values()]
        .filter((row) => row.lastSeen < before && row.blockedAt === null)
        .sort((a, b) => a.lastSeen - b.lastSeen)
        .slice(0, limit)
        .map((row) => row.did);
    },
    async block(did, _by, at) {
      const row = people.get(did);
      // A person can be blocked before they ever come, by their DID.
      people.set(did, row ? { ...row, blockedAt: at } : { did, handle: '', displayName: '', app: '', pdsHost: '', termsVersion: null, firstSeen: at, lastSeen: at, blockedAt: at });
    },
    async unblock(did) {
      const row = people.get(did);
      if (row) row.blockedAt = null;
    },
    async blockedHosts() {
      return [...hosts.values()].sort((a, b) => b.blockedAt - a.blockedAt);
    },
    async blockHost(host, _by, at) {
      if (!hosts.has(host)) hosts.set(host, { host, blockedAt: at });
    },
    async unblockHost(host) {
      hosts.delete(host);
    },
  };
}
