/**
 * An in-memory `CommunityDirectory` and `CommunityLimits` for tests of the API, the index and the
 * hub. It keeps what `@dogpark/communities` keeps (communities, which groups belong to which,
 * what each person added where) and nothing else, so tests exercise the social code alone.
 *
 * Usage is not stored: the test passes how to count it (`usage`), as the real implementation
 * counts from the index.
 */

import type { Communities, Community, CommunityDirectory, CommunityLimits, LimitCheck, LimitName, Limits, Usage } from '@dogpark/communities';

export interface DirectoryChange {
  communityId: string;
  /** Set when only one person's view of the community changed (they added or removed a group). */
  did?: string;
}

export interface FakeCommunities extends CommunityDirectory, Pick<Communities, 'siteFor' | 'bySlug'> {
  limits: CommunityLimits & {
    /** Sets one community's limits; what is left out keeps the default (no limit). */
    set(communityId: string, limits: Partial<Limits>): void;
  };
  /** Adds a community. Its origin is `http://<slug>.test`. */
  add(input: { id: string; name?: string; slug?: string; homeGroupDid?: string | null; accent?: string; origin?: string }): Community;
  setHome(communityId: string, groupDid: string): void;
  /** Suspends or restores a community, as a site admin does (`Communities.suspend`, `restore`). */
  setStatus(communityId: string, status: Community['status']): void;
  /** Moves a group to another community, as a transfer does. */
  moveGroup(groupDid: string, toCommunityId: string): void;
  /** Called after every change, as the runtime's hub wants to hear. */
  onChange(listener: (change: DirectoryChange) => void): () => void;
}

const UNLIMITED: Limits = { members: null, groups: null, storageBytes: null, uploadBytes: 100 * 1024 * 1024, customDomains: 0 };

export function createFakeCommunities(options: { usage?: (communityId: string, home: string | null, groups: readonly string[]) => Usage | Promise<Usage> } = {}): FakeCommunities {
  const communities = new Map<string, Community>();
  const origins = new Map<string, string>();
  /** group DID -> community ID */
  const owner = new Map<string, string>();
  /** community ID -> its groups, in the order they were claimed */
  const groups = new Map<string, string[]>();
  /** `${communityId}\0${did}` -> groups added */
  const added = new Map<string, string[]>();
  const limitsSet = new Map<string, Partial<Limits>>();
  const listeners = new Set<(change: DirectoryChange) => void>();

  const emit = (change: DirectoryChange) => {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        // A listener's failure is its own.
      }
    }
  };
  const groupsOf = (id: string): readonly string[] => {
    const own = groups.get(id) ?? [];
    const home = communities.get(id)?.homeGroupDid;
    return home ? [home, ...own.filter((g) => g !== home)] : [...own];
  };
  const unclaim = (groupDid: string) => {
    const from = owner.get(groupDid);
    if (!from) return;
    owner.delete(groupDid);
    groups.set(
      from,
      (groups.get(from) ?? []).filter((g) => g !== groupDid),
    );
  };

  const of = (id: string): Limits => ({ ...UNLIMITED, ...limitsSet.get(id) });
  const usage = async (id: string): Promise<Usage> => {
    if (options.usage) return options.usage(id, communities.get(id)?.homeGroupDid ?? null, groupsOf(id));
    const home = communities.get(id)?.homeGroupDid;
    return { members: 0, groups: groupsOf(id).filter((g) => g !== home).length, storageBytes: 0 };
  };

  const fake: FakeCommunities = {
    byId: (id) => communities.get(id) ?? null,
    communityOf: (groupDid) => {
      const id = owner.get(groupDid);
      return id ? (communities.get(id) ?? null) : null;
    },
    homeOf: (groupDid) => {
      const id = owner.get(groupDid);
      return id && communities.get(id)?.homeGroupDid === groupDid ? id : null;
    },
    groupsOf,
    addedGroups: (id, did) => [...(added.get(`${id}\u0000${did}`) ?? [])],
    addedIn(groupDid, did) {
      const out: string[] = [];
      for (const [key, list] of added) {
        const [id, who] = key.split('\u0000') as [string, string];
        if (who === did && list.includes(groupDid)) out.push(id);
      }
      return out;
    },
    async addGroup(id, did, groupDid) {
      const key = `${id}\u0000${did}`;
      const list = added.get(key) ?? [];
      if (!list.includes(groupDid)) added.set(key, [...list, groupDid]);
      emit({ communityId: id, did });
    },
    async removeAddedGroup(id, did, groupDid) {
      const key = `${id}\u0000${did}`;
      added.set(
        key,
        (added.get(key) ?? []).filter((g) => g !== groupDid),
      );
      emit({ communityId: id, did });
    },
    async claimGroup(id, groupDid) {
      unclaim(groupDid);
      owner.set(groupDid, id);
      groups.set(id, [...(groups.get(id) ?? []), groupDid]);
      emit({ communityId: id });
    },
    async forgetGroup(groupDid) {
      const from = owner.get(groupDid);
      unclaim(groupDid);
      const touched = new Set<string>(from ? [from] : []);
      for (const [key, list] of added) {
        if (!list.includes(groupDid)) continue;
        added.set(
          key,
          list.filter((g) => g !== groupDid),
        );
        touched.add(key.split('\u0000')[0]!);
      }
      for (const id of touched) emit({ communityId: id });
    },
    siteFor(host) {
      const wanted = host.toLowerCase().replace(/:\d+$/, '');
      for (const community of communities.values()) if (community.hosts.includes(wanted)) return { kind: 'community', community };
      return { kind: 'unknown' };
    },
    bySlug: (slug) => [...communities.values()].find((c) => c.slug === slug) ?? null,
    originOf: (id) => origins.get(id) ?? `http://${communities.get(id)?.slug ?? id}.test`,

    limits: {
      of,
      usage,
      async check(id: string, name: LimitName, adding = 1): Promise<LimitCheck> {
        const limits = of(id);
        if (name === 'uploadBytes') return adding <= limits.uploadBytes ? { ok: true } : { ok: false, name, limit: limits.uploadBytes, used: adding };
        if (name === 'customDomains') return { ok: true };
        const limit = limits[name];
        if (limit === null) return { ok: true };
        const used = (await usage(id))[name];
        return used + adding <= limit ? { ok: true } : { ok: false, name, limit, used };
      },
      personalStorageBytes: null,
      set(id, limits) {
        limitsSet.set(id, { ...limitsSet.get(id), ...limits });
      },
    },

    add(input) {
      const slug = input.slug ?? input.id;
      const community: Community = {
        id: input.id,
        slug,
        name: input.name ?? input.id,
        description: '',
        status: 'active',
        homeGroupDid: input.homeGroupDid ?? null,
        listed: true,
        brand: { accent: input.accent ?? '#88aaff', iconVersion: 0 },
        primaryHost: `${slug}.test`,
        hosts: [`${slug}.test`],
        createdBy: 'did:plc:founder',
        createdAt: 0,
      };
      communities.set(community.id, community);
      if (input.origin) origins.set(community.id, input.origin);
      if (community.homeGroupDid) owner.set(community.homeGroupDid, community.id);
      return community;
    },
    setHome(id, groupDid) {
      const community = communities.get(id);
      if (!community) throw new Error(`no community ${id}`);
      unclaim(groupDid);
      communities.set(id, { ...community, homeGroupDid: groupDid });
      owner.set(groupDid, id);
      emit({ communityId: id });
    },
    setStatus(id, status) {
      const community = communities.get(id);
      if (!community) throw new Error(`no community ${id}`);
      communities.set(id, { ...community, status });
      emit({ communityId: id });
    },
    moveGroup(groupDid, to) {
      const from = owner.get(groupDid);
      unclaim(groupDid);
      owner.set(groupDid, to);
      groups.set(to, [...(groups.get(to) ?? []), groupDid]);
      if (from) emit({ communityId: from });
      emit({ communityId: to });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return fake;
}
