/**
 * The community a request is for, and what that changes: which groups are listed to a viewer (the
 * community's own and the outside groups they added), how a group names its community, and the
 * plan's limits on anything new.
 *
 * Listing is all this decides. Who may read a group is decided by membership alone
 * (`access.ts`), and nothing here is ever consulted for that: a group left out of a list is still
 * readable by a direct link, and a group in a list is still unreadable to a non-member.
 */

import type { GroupCommunity, LimitDetails } from '@dogpark/shared';
import type { LimitName } from '@dogpark/communities';
import type { Context } from 'hono';
import type { AppEnv, Deps, RequestCommunity } from '../context.ts';
import { ApiError } from '../errors.ts';

/** The request's community, as the site resolved it from the host. Null on the platform's site. */
export function requestCommunity(c: Context<AppEnv>): RequestCommunity | null {
  return c.env?.community ?? null;
}

/**
 * The groups listed to `did` in a community's app: its own, and the outside groups they added.
 * Empty on the platform's site, where no community's groups are listed.
 */
export function listedGroups(deps: Pick<Deps, 'communities'>, communityId: string | null, did: string): Set<string> {
  if (!communityId) return new Set();
  return new Set([...deps.communities.groupsOf(communityId), ...deps.communities.addedGroups(communityId, did)]);
}

/** The groups listed to anyone in a community's app: its own, without anyone's added ones. */
export function ownGroups(deps: Pick<Deps, 'communities'>, communityId: string | null): Set<string> {
  return new Set(communityId ? deps.communities.groupsOf(communityId) : []);
}

/** The community a group belongs to, as a group's view names it. */
export function groupCommunity(deps: Pick<Deps, 'communities'>, groupDid: string): GroupCommunity | null {
  const community = deps.communities.communityOf(groupDid);
  if (!community) return null;
  return { id: community.id, name: community.name, origin: deps.communities.originOf(community.id), accent: community.brand.accent };
}

/** Whether `groupDid` is some community's home group, and so stands for that community. */
export function isHomeGroup(deps: Pick<Deps, 'communities'>, groupDid: string): boolean {
  return deps.communities.homeOf(groupDid) !== null;
}

const LIMIT_MESSAGES: Record<LimitName, string> = {
  members: 'This community is not taking new members right now. Try again later.',
  groups: 'This community cannot start more groups right now. Ask the people who run it.',
  storageBytes: 'There is no room left for new files here right now. Ask the people who run it.',
  uploadBytes: 'That file is larger than this community allows. Choose a smaller one.',
  customDomains: 'This community cannot add another address right now.',
};

/** The error for a limit that was met: plain words for the member, numbers for the admin's screen. */
export function limitReached(details: LimitDetails): ApiError {
  return new ApiError('LimitReached', LIMIT_MESSAGES[details.name], { details: { limit: details } });
}

/**
 * Refuses something new that the community's plan has no room for. A group that belongs to no
 * community (`communityId` null) has no plan and nothing to count against.
 */
export async function requireRoom(deps: Pick<Deps, 'limits'>, communityId: string | null, name: LimitName, adding = 1): Promise<void> {
  if (!communityId) return;
  const check = await deps.limits.check(communityId, name, adding);
  if (!check.ok) throw limitReached({ name: check.name, limit: check.limit, used: check.used });
}
