/**
 * What this app keeps about its members' use of other deployments: the groups each added, and
 * which version of each home's terms they agreed to. Nothing of the homes' own content. The
 * Postgres store is the site's (`src/lib/server/social/federation/app-store.ts`, migration 0231);
 * the one here, in memory, is the specification the route tests run on.
 */

export interface AddedGroupRow {
  memberDid: string;
  /** The community whose app it was added in, '' for the platform's own. */
  scope: string;
  /** The home's host. */
  home: string;
  groupDid: string;
  handle: string;
  name: string;
  /** A path on this app, or empty: never another server's address. */
  avatar: string;
  communityHost: string | null;
  communityName: string | null;
  addedAt: number;
}

export interface FederationStore {
  /** What `memberDid` added in `scope`, newest first. */
  groupsOf(memberDid: string, scope: string): Promise<AddedGroupRow[]>;
  /** Every home `memberDid` has a group of, in any scope. */
  homesOf(memberDid: string): Promise<string[]>;
  /** Adds or refreshes a row; `addedAt` of a row already there is kept. */
  putGroup(row: AddedGroupRow): Promise<void>;
  /** Refreshes the name and picture of a group wherever anyone added it. */
  refreshGroup(home: string, groupDid: string, fields: Pick<AddedGroupRow, 'handle' | 'name' | 'avatar'>): Promise<void>;
  removeGroup(memberDid: string, scope: string, groupDid: string): Promise<boolean>;
  /** The terms version of `home` that `memberDid` accepted, or null. */
  termsOf(memberDid: string, home: string): Promise<string | null>;
  acceptTerms(memberDid: string, home: string, version: string, at: number): Promise<void>;
}

export function createMemoryFederationStore(): FederationStore {
  const groups = new Map<string, AddedGroupRow>();
  const terms = new Map<string, string>();
  const key = (member: string, scope: string, group: string) => `${member}\n${scope}\n${group}`;
  return {
    async groupsOf(memberDid, scope) {
      return [...groups.values()].filter((g) => g.memberDid === memberDid && g.scope === scope).sort((a, b) => b.addedAt - a.addedAt).map((g) => ({ ...g }));
    },
    async homesOf(memberDid) {
      return [...new Set([...groups.values()].filter((g) => g.memberDid === memberDid).map((g) => g.home))];
    },
    async putGroup(row) {
      const k = key(row.memberDid, row.scope, row.groupDid);
      const had = groups.get(k);
      groups.set(k, { ...row, addedAt: had?.addedAt ?? row.addedAt });
    },
    async refreshGroup(home, groupDid, fields) {
      for (const g of groups.values()) if (g.home === home && g.groupDid === groupDid) Object.assign(g, fields);
    },
    async removeGroup(memberDid, scope, groupDid) {
      return groups.delete(key(memberDid, scope, groupDid));
    },
    async termsOf(memberDid, home) {
      return terms.get(`${memberDid}\n${home}`) ?? null;
    },
    async acceptTerms(memberDid, home, version) {
      terms.set(`${memberDid}\n${home}`, version);
    },
  };
}
