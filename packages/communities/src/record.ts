/**
 * The public `space.dogpark.community` record (lexicons/space/dogpark/community.json): what a
 * listed community's home group publishes so other deployments can find it by domain, and what
 * each of its listed groups publishes to agree that it belongs. Building and checking it are pure.
 */

import type { Community, Did } from './types.ts';

export const COMMUNITY_NSID = 'space.dogpark.community';
export const COMMUNITY_RKEY = 'self';

export interface CommunityRecord {
  $type: typeof COMMUNITY_NSID;
  /** The home group's DID. In the home group's own repo it is that repo's DID. */
  home: Did;
  name?: string;
  description?: string;
  /** `https://<primary host>`. */
  appUrl?: string;
  iconUrl?: string;
  /** The DID of the deployment that serves the app (`did:web:<platform host>`). */
  serviceDid?: Did;
  groups?: Did[];
  updatedAt: string;
}

/** The record for a community's home group, or null for one that publishes nothing (unlisted). */
export function communityRecord(
  c: Community,
  groups: readonly Did[],
  opts: { origin: string; serviceDid: Did; now: number }
): CommunityRecord | null {
  if (!c.listed || !c.homeGroupDid || c.status === 'suspended') return null;
  return {
    $type: COMMUNITY_NSID,
    home: c.homeGroupDid,
    name: c.name,
    description: c.description,
    appUrl: opts.origin,
    ...(c.brand.iconVersion > 0 ? { iconUrl: `${opts.origin}/community-icon?v=${c.brand.iconVersion}` } : {}),
    serviceDid: opts.serviceDid,
    groups: groups.filter((g) => g !== c.homeGroupDid).slice(0, 500),
    updatedAt: new Date(opts.now).toISOString()
  };
}

/** The record a listed group (not the home group) publishes to name its community. */
export function groupMembershipRecord(homeGroupDid: Did, now: number): CommunityRecord {
  return { $type: COMMUNITY_NSID, home: homeGroupDid, updatedAt: new Date(now).toISOString() };
}

/**
 * Whether another deployment should believe that `groupDid` belongs to the community whose home
 * group is `homeDid`: the home group's record lists the group, and the group's own record names
 * the home group. Either side alone is a claim anyone could make.
 */
export function groupAgrees(
  homeDid: Did,
  homeRecord: unknown,
  groupDid: Did,
  groupRecord: unknown
): boolean {
  const h = homeRecord as Partial<CommunityRecord> | null;
  const g = groupRecord as Partial<CommunityRecord> | null;
  if (!h || h.$type !== COMMUNITY_NSID || h.home !== homeDid) return false;
  if (!Array.isArray(h.groups) || !h.groups.includes(groupDid)) return false;
  return !!g && g.$type === COMMUNITY_NSID && g.home === homeDid;
}
