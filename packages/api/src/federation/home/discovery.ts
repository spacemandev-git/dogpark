/**
 * What anyone may ask this deployment without signing in (docs/federation.md, "Discovery"): what
 * it is, which communities it lists, and their groups. Nothing here says more than a signed-out
 * visitor of the community's own app could learn: only listed, active communities, and only the
 * groups such a visitor may know about. A group its community does not list is told only as a link
 * to it shows it (`GET /api/groups/lookup`): its name, picture and how people join.
 */

import type { Community } from '@dogpark/communities';
import type { GroupRow } from '@dogpark/index';
import { isDid, type FederationCommunity, type FederationGroup, type JoinPolicy, type Visibility } from '@dogpark/shared';
import type { Deps } from '../../context.ts';

export type DiscoveryDeps = Pick<Deps, 'index' | 'communities' | 'config'>;

export interface CommunityListing {
  /** Every community of this deployment, whatever its state. */
  all(): readonly Community[];
  /** The community's icon, as an absolute https URL. */
  iconUrl(community: Community): string;
}

/** A path of ours (`/media/<id>`) as an absolute URL other servers can fetch; anything else is left out. */
export function absoluteUrl(publicUrl: string, value: string): string {
  if (!value) return '';
  if (value.startsWith('/') && !value.startsWith('//')) return `${publicUrl.replace(/\/$/, '')}${value}`;
  return value.startsWith('https://') ? value : '';
}

export const shown = (community: Community | null): community is Community => !!community && community.listed && community.status === 'active';

export function federationCommunity(deps: DiscoveryDeps, listing: CommunityListing, community: Community): FederationCommunity {
  const home = community.homeGroupDid ? deps.index.getGroup(community.homeGroupDid) : undefined;
  return {
    host: community.primaryHost,
    name: community.name,
    description: community.description,
    iconUrl: listing.iconUrl(community),
    accent: community.brand.accent,
    homeGroupDid: community.homeGroupDid,
    memberCount: home ? home.memberCount : null,
  };
}

const visibilityOf = (row: GroupRow): Visibility => (row.visibility === 'public' ? 'public' : 'private');
const joinPolicyOf = (row: GroupRow): JoinPolicy => (row.joinPolicy === 'open' || row.joinPolicy === 'invite' ? row.joinPolicy : 'approval');

/** A group as another deployment sees it, or null when a signed-out visitor may not know of it. */
export function federationGroup(deps: DiscoveryDeps, row: GroupRow, homeOf?: string): FederationGroup | null {
  const owner = deps.communities.communityOf(row.did);
  // A group of a community that is not open to everyone is not told about either.
  if (owner && owner.status !== 'active') return null;
  const avatarUrl = absoluteUrl(deps.config.publicUrl, row.avatarUrl);
  // A community's home group is the community, which its listing already shows.
  const listed = row.listed || (!!owner && owner.homeGroupDid === row.did && shown(owner)) || homeOf === row.did;
  if (listed) {
    return {
      did: row.did,
      handle: row.handle,
      name: row.name,
      description: row.description,
      avatarUrl,
      visibility: visibilityOf(row),
      joinPolicy: joinPolicyOf(row),
      memberCount: row.memberCount,
      community: owner && shown(owner) ? owner.primaryHost : null,
    };
  }
  // As a link shows an unlisted group to someone it has no business with: a private one not at all.
  if (row.visibility !== 'public') return null;
  return {
    did: row.did,
    handle: row.handle,
    name: row.name,
    description: '',
    avatarUrl,
    visibility: 'public',
    joinPolicy: joinPolicyOf(row),
    memberCount: null,
    community: null,
  };
}

/** The group a DID or handle names, if the index has it. */
export function groupNamed(deps: DiscoveryDeps, named: string): GroupRow | undefined {
  const value = named.trim().replace(/^@/, '');
  if (!value || value.length > 253) return undefined;
  if (value.startsWith('did:')) return isDid(value) ? deps.index.getGroup(value) : undefined;
  const wanted = value.toLowerCase();
  for (const row of deps.index.allGroups()) if (row.handle.toLowerCase() === wanted) return row;
  return undefined;
}

/** A community's listed groups, the home group first. */
export function groupsOf(deps: DiscoveryDeps, community: Community): FederationGroup[] {
  const out: FederationGroup[] = [];
  for (const did of deps.communities.groupsOf(community.id)) {
    const row = deps.index.getGroup(did);
    if (!row) continue;
    const isHome = did === community.homeGroupDid;
    if (!isHome && !row.listed) continue;
    const group = federationGroup(deps, row, isHome ? did : undefined);
    if (group) out.push(group);
  }
  return out.sort((a, b) => (a.did === community.homeGroupDid ? -1 : b.did === community.homeGroupDid ? 1 : 0));
}
