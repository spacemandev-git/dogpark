/**
 * The contract between communities (this package) and everything that asks about them: the site's
 * hooks and pages, and the social API. What a community is, and why it is a group, is in CLAUDE.md.
 *
 * Reads are synchronous. The implementation keeps every community, host and group link in memory
 * (there is one process and the sets are small) and refreshes them when it writes.
 */

/** A DID. */
export type Did = string;

export type CommunityStatus =
  /** Made, but its home group or handle is not there yet. Only the person who made it sees it. */
  | 'provisioning'
  | 'active'
  /** Switched off by a site admin. Its hosts answer with a plain notice; nothing is deleted. */
  | 'suspended';

/** How a community looks. The app derives both its light and dark palettes from `accent`. */
export interface CommunityBrand {
  /** `#rrggbb`. */
  accent: string;
  /** 0: no icon of its own, so its initials on `accent` stand in. Goes up on every change. */
  iconVersion: number;
}

export interface Community {
  id: string;
  /** The label in `<slug>.dogpark.space`. Never reused for another community. */
  slug: string;
  name: string;
  description: string;
  status: CommunityStatus;
  plan: string;
  /** The group whose members are this community's members. Null only while `provisioning`. */
  homeGroupDid: Did | null;
  /** Whether Dog Park's directory shows it. An unlisted community still opens by its address. */
  listed: boolean;
  brand: CommunityBrand;
  /** The host links are built from: the custom domain once it works, else the subdomain. */
  primaryHost: string;
  /** Every host that answers as this community, `primaryHost` included. */
  hosts: readonly string[];
  createdBy: Did;
  /** Milliseconds since the epoch. */
  createdAt: number;
}

/** What a `Host` header names. */
export type Site =
  | { kind: 'platform' }
  | {
      kind: 'community';
      community: Community;
      /**
       * Set when this host still names the community but should not serve it: a custom domain
       * after the plan that allowed it ended. The app answers with a redirect to this origin plus
       * the request's path. Addition (not in the first draft of the contract).
       */
      redirectTo?: string;
    }
  | { kind: 'unknown' };

/**
 * The most a community's plan allows. `null` is no limit. A limit stops something new and never
 * touches what is already there.
 */
export interface PlanLimits {
  members: number | null;
  /** Groups beside the home group. */
  groups: number | null;
  storageBytes: number | null;
  /** Largest single upload before compression. */
  uploadBytes: number;
  customDomains: number;
}

export interface Usage {
  /** People in the home group, leaving out bots. */
  members: number;
  groups: number;
  /** Bytes of media stored in the community's groups. Encrypted chat files count for nobody. */
  storageBytes: number;
}

export type LimitName = 'members' | 'groups' | 'storageBytes' | 'uploadBytes' | 'customDomains';

/** The answer to "may this community have one more?". `limit` and `used` are for the message. */
export type LimitCheck =
  /** `warning` is set when this one more reaches 80% of the limit or beyond. Addition. */
  | { ok: true; warning?: { name: LimitName; limit: number; used: number } }
  | { ok: false; name: LimitName; limit: number; used: number };

/** What the social API asks. `communityId` always comes from the request's host, never the client's word. */
export interface CommunityDirectory {
  byId(communityId: string): Community | null;
  /** The community a group belongs to, or null for a group that belongs to none here. */
  communityOf(groupDid: Did): Community | null;
  /**
   * The community whose home group this is, or null. A home group is the community itself and must
   * not be deleted while the community exists: ask this before deleting any group. Addition.
   */
  homeOf(groupDid: Did): string | null;
  /** A community's groups, the home group first. */
  groupsOf(communityId: string): readonly Did[];
  /** Outside groups this person added to this community's app. */
  addedGroups(communityId: string, did: Did): readonly Did[];
  /** Every community in whose app this person added this group (not the one it belongs to). */
  addedIn(groupDid: Did, did: Did): readonly string[];
  addGroup(communityId: string, did: Did, groupDid: Did): Promise<void>;
  removeAddedGroup(communityId: string, did: Did, groupDid: Did): Promise<void>;
  /** Records that a new group belongs to a community. */
  claimGroup(communityId: string, groupDid: Did): Promise<void>;
  /** A group was deleted: forgets it everywhere, people's added groups included. */
  forgetGroup(groupDid: Did): Promise<void>;
  /**
   * Called after a group joined or left a community, so that open pages can follow. Returns how to
   * stop. Optional: a directory that never moves groups need not have it.
   */
  onChange?(listener: (change: { communityId: string; did?: Did }) => void): () => void;
  /** `https://<primaryHost>`, for links that leave the app. `http` and a port in development. */
  originOf(communityId: string): string;
}

export interface CommunityLimits {
  of(communityId: string): PlanLimits;
  usage(communityId: string): Promise<Usage>;
  /** Asked before the thing is made. `adding` is how many, or how many bytes; 1 when left out. */
  check(communityId: string, name: LimitName, adding?: number): Promise<LimitCheck>;
}

export interface Communities extends CommunityDirectory {
  /** Exact, lowercase, port ignored. A suspended or provisioning community still answers as itself. */
  siteFor(host: string): Site;
  bySlug(slug: string): Community | null;
  limits: CommunityLimits;
  /**
   * The DID a member handle under a community's own domain names (`name.their.domain`), for that
   * host's `/.well-known/atproto-did`. Null when there is none or it has run out. Addition.
   */
  handleFor(host: string): Did | null;
}
