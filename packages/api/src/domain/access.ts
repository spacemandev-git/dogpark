/**
 * Who may do what, decided from the index: memberships, the powers their roles carry, event hosts.
 * Routes check these before calling the gateway; the group host checks again for group-authored
 * writes, so these checks are about clear errors and about index-only actions (RSVPs, check-ins).
 */

import {
  areaDecisionMessage,
  BUILTIN_ROLES,
  checkArea,
  parseAreaColumn,
  parseLocationColumn,
  permissionsToPowers,
  POWERS,
  type Power,
} from '@dogpark/shared';
import type { ChannelRow, EventRow, GroupRow, MembershipRow, ServiceIndexReads } from '@dogpark/index';
import type { GroupState } from '../atproto/gateway.ts';
import { forbidden, notFound } from '../errors.ts';
import { outsideLimit } from './own-domain.ts';

/** Reads a JSON string array column, dropping anything that is not a string. */
export function jsonStrings(json: string): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Which groups are closed: those of a suspended community (`Communities.communityOf(...).status`),
 * from every community's app. Nothing in them is deleted, and `restore` opens them as they were.
 * Kept per index, because the checks below take only the index; `createApp` sets it from its
 * communities. The SQL side is `openGroupSql` in the site's `social/db/access.ts`.
 */
const closers = new WeakMap<ServiceIndexReads, (groupDid: string) => boolean>();

export function closeGroupsWhen(index: ServiceIndexReads, closed: (groupDid: string) => boolean): void {
  closers.set(index, closed);
}

/** Whether a group is closed (its community is suspended): no one reads it, writes in it or runs it here. */
export function isClosed(index: ServiceIndexReads, groupDid: string): boolean {
  // A request on a community's own domain finds every group outside that community closed too (own-domain.ts).
  return (closers.get(index)?.(groupDid) ?? false) || outsideLimit(groupDid);
}

/** The group, unless it is not indexed or is closed. Leaving a closed group reads `index.getGroup` itself. */
export function requireGroup(index: ServiceIndexReads, groupDid: string): GroupRow {
  const group = index.getGroup(groupDid);
  if (!group || isClosed(index, groupDid)) throw notFound('That group');
  return group;
}

export function rolesOf(index: ServiceIndexReads, groupDid: string, did: string): string[] | null {
  // No powers either in a group outside an own-domain request's community.
  if (outsideLimit(groupDid)) return null;
  const membership = index.getMembership(groupDid, did);
  return membership ? jsonStrings(membership.roles) : null;
}

export function powersOf(index: ServiceIndexReads, groupDid: string, did: string): Power[] {
  const roleIds = rolesOf(index, groupDid, did);
  if (!roleIds) return [];
  const held = new Set<Power>();
  for (const roleId of roleIds) {
    const role = index.getRole(groupDid, roleId);
    // The bot role's permissions are the service account's tool, never a power (`BOT_ROLE_PERMISSIONS`).
    if (!role || role.isBot) continue;
    for (const power of jsonStrings(role.powers)) if ((POWERS as readonly string[]).includes(power)) held.add(power as Power);
    // Roles written by other apps may carry the permissions without the index's `powers` column.
    for (const power of permissionsToPowers(jsonStrings(role.permissions))) held.add(power);
  }
  return POWERS.filter((p) => held.has(p));
}

/**
 * The same, from what the group host says now instead of from the index. For the one thing our
 * service account does on somebody's word that cannot be undone: the host cannot check them itself,
 * and the index may be minutes behind a change made in another app.
 */
export function powersNow(state: GroupState, did: string): Power[] {
  const member = state.members.find((m) => m.did === did);
  if (!member) return [];
  const permissions = state.roles.filter((role) => !role.isBot && member.roles.includes(role.roleId)).map((role) => permissionsToPowers(role.permissions));
  return POWERS.filter((power) => permissions.some((held) => held.includes(power)));
}

/** A member of a group that is open; in a closed group nobody counts as one. */
export function isMember(index: ServiceIndexReads, groupDid: string, did: string): boolean {
  return index.getMembership(groupDid, did) !== undefined && !isClosed(index, groupDid);
}

export function requireMember(index: ServiceIndexReads, groupDid: string, did: string): MembershipRow {
  const membership = index.getMembership(groupDid, did);
  if (!membership || isClosed(index, groupDid)) throw forbidden('Only members of this group can do that.');
  return membership;
}

export function hasPowerIn(index: ServiceIndexReads, groupDid: string, did: string, power: Power): boolean {
  return powersOf(index, groupDid, did).includes(power);
}

/** Throws unless `did` is a member holding at least one of `anyOf`. */
export function requirePower(index: ServiceIndexReads, groupDid: string, did: string, ...anyOf: Power[]): void {
  requireMember(index, groupDid, did);
  const held = powersOf(index, groupDid, did);
  if (!anyOf.some((p) => held.includes(p))) throw forbidden();
}

export function isAdmin(index: ServiceIndexReads, groupDid: string, did: string): boolean {
  return rolesOf(index, groupDid, did)?.includes(BUILTIN_ROLES.admin) ?? false;
}

/**
 * Why `did` may not write in a group because of its area, or null when they may. Holders of
 * `manageGroup` are exempt, so the people who set the area cannot lock themselves out of it.
 */
export function areaRefusal(index: ServiceIndexReads, group: Pick<GroupRow, 'did' | 'area'>, did: string): string | null {
  const area = parseAreaColumn(group.area);
  if (!area) return null;
  const exempt = hasPowerIn(index, group.did, did, 'manageGroup');
  const location = parseLocationColumn(index.getUserPrivate(did)?.location ?? '');
  return areaDecisionMessage(checkArea(area, location, exempt), area);
}

/** Members read every group they belong to; anyone signed in reads a public one. */
export function canReadGroup(index: ServiceIndexReads, group: GroupRow, did: string): boolean {
  if (isClosed(index, group.did)) return false;
  return group.visibility === 'public' || isMember(index, group.did, did);
}

export function canUseChannel(index: ServiceIndexReads, channel: ChannelRow, did: string): boolean {
  const roles = rolesOf(index, channel.groupDid, did);
  if (!roles || isClosed(index, channel.groupDid)) return false;
  const readRoles = jsonStrings(channel.readRoles);
  return readRoles.length === 0 || roles.includes(BUILTIN_ROLES.admin) || roles.some((r) => readRoles.includes(r));
}

/** Event admins: the event's hosts, and holders of `manageEvents` in its group. */
export function isEventAdmin(index: ServiceIndexReads, event: EventRow, did: string): boolean {
  if (isClosed(index, event.groupDid)) return false;
  if (jsonStrings(event.hosts).includes(did) && isMember(index, event.groupDid, did)) return true;
  return hasPowerIn(index, event.groupDid, did, 'manageEvents');
}

/** Role IDs `did` may assign and remove in a group, or `'*'` for any but the bot role. */
export function assignableRoles(index: ServiceIndexReads, groupDid: string, did: string): Set<string> | '*' {
  const out = new Set<string>();
  for (const roleId of rolesOf(index, groupDid, did) ?? []) {
    const role = index.getRole(groupDid, roleId);
    for (const id of role ? jsonStrings(role.canAssign) : []) {
      if (id === '*') return '*';
      out.add(id);
    }
  }
  return out;
}

/** Most holders of one power `holdersOf` names: those told of a join request, say. */
export const HOLDERS_MAX = 500;

/**
 * DIDs of members holding a power, for notifications: found through the roles that carry it (a
 * handful), never by walking the members. At most `HOLDERS_MAX`, those who run the group first.
 */
export async function holdersOf(index: ServiceIndexReads, groupDid: string, power: Power): Promise<string[]> {
  const roleIds = index
    .listRoles(groupDid)
    .filter((role) => !role.isBot && (jsonStrings(role.powers).includes(power) || permissionsToPowers(jsonStrings(role.permissions)).includes(power)))
    .map((role) => role.roleId);
  return (await index.listRoleHolders(groupDid, roleIds, HOLDERS_MAX)).map((m) => m.memberDid);
}
