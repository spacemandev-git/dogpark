/**
 * The `org.atgrp.policy` of each `space.dogpark.*` space, worked out from the group's roles.
 *
 * Why this exists: on the group host, what a member may write *as the group* in a group space other
 * than meta and members comes only from that space's policy grants (`grant.permissions`). A role's
 * own permissions name what the app's powers mean, but do not by themselves let anyone write a
 * settings record or an event. So every time roles change, each `space.dogpark.*` space's policy is
 * rewritten so that each role holding a power is granted, in that space, the writes the power
 * stands for.
 */

import { BUILTIN_ROLES, NSID } from '@dogpark/shared';

export interface PolicyGrant {
  role: string;
  read?: boolean;
  write?: boolean;
  permissions?: string[];
}

export interface SpacePolicy {
  $type: 'org.atgrp.policy';
  publicRead?: boolean;
  grants: PolicyGrant[];
}

export interface RolePermissions {
  roleId: string;
  permissions: readonly string[];
}

/** The founder's marker for "any collection in any space" (see `ADMIN_MARKERS` in shared/powers). */
const ANY_COLLECTION = 'space:*?collection=*';

/** The permissions `role` holds that apply to writing as the group in a space of `spaceType`. */
export function grantPermissionsFor(role: RolePermissions, spaceType: string): string[] {
  const out = new Set<string>();
  for (const raw of role.permissions) {
    const permission = raw.trim();
    if (permission.startsWith(`space:${spaceType}?`) && permission.includes('collection=')) out.add(permission);
    if (permission === ANY_COLLECTION) out.add(`space:${spaceType}?collection=*`);
  }
  return [...out].sort();
}

type Access = { read: boolean; write: boolean };

function build(spaceType: string, roles: readonly RolePermissions[], access: (roleId: string) => Access | null, publicRead: boolean): SpacePolicy {
  const grants: PolicyGrant[] = [];
  for (const role of roles) {
    const a = access(role.roleId);
    const permissions = grantPermissionsFor(role, spaceType);
    if (!a && permissions.length === 0) continue;
    const grant: PolicyGrant = { role: role.roleId };
    // Acting as the group in a space needs the member to read it.
    if (a?.read || permissions.length > 0) grant.read = true;
    if (a?.write) grant.write = true;
    if (permissions.length > 0) grant.permissions = permissions;
    grants.push(grant);
  }
  // The host refuses more than 100 grants; groups never get near it, but keep the members' and
  // the indexer's grants first so they survive a truncation.
  grants.sort((x, y) => rank(x.role) - rank(y.role) || x.role.localeCompare(y.role));
  const policy: SpacePolicy = { $type: 'org.atgrp.policy', grants: grants.slice(0, 100) };
  if (publicRead) policy.publicRead = true;
  return policy;
}

function rank(roleId: string): number {
  if (roleId === BUILTIN_ROLES.member) return 0;
  if (roleId === BUILTIN_ROLES.app) return 1;
  if (roleId === BUILTIN_ROLES.admin) return 2;
  return 3;
}

/** Every member reads and writes posts and comments; the indexer reads. */
export function boardPolicy(roles: readonly RolePermissions[], isPublic: boolean): SpacePolicy {
  return build(
    NSID.boardSpace,
    roles,
    (roleId) =>
      roleId === BUILTIN_ROLES.member
        ? { read: true, write: true }
        : roleId === BUILTIN_ROLES.app
          ? { read: true, write: false }
          : null,
    isPublic,
  );
}

/** Events are the group's own records: members read them, nobody writes as themselves. */
export function eventsPolicy(roles: readonly RolePermissions[], isPublic: boolean): SpacePolicy {
  return build(
    NSID.eventsSpace,
    roles,
    (roleId) => (roleId === BUILTIN_ROLES.member || roleId === BUILTIN_ROLES.app ? { read: true, write: false } : null),
    isPublic,
  );
}

/**
 * A channel is open to every member when `readRoles` is empty, otherwise to holders of one of
 * those roles; admins always get in, so a channel can never be locked away from everyone.
 */
export function channelPolicy(roles: readonly RolePermissions[], readRoles: readonly string[]): SpacePolicy {
  const open = readRoles.length === 0;
  return build(
    NSID.channelSpace,
    roles,
    (roleId) => {
      if (roleId === BUILTIN_ROLES.app) return { read: true, write: false };
      if (open ? roleId === BUILTIN_ROLES.member : readRoles.includes(roleId) || roleId === BUILTIN_ROLES.admin) {
        return { read: true, write: true };
      }
      return null;
    },
    false,
  );
}

/** The roles a channel's policy lets read, as `GroupState.channels[].readRoles` names them. */
export function readRolesOf(policy: unknown): string[] {
  const grants = parseGrants(policy);
  if (grants.some((g) => g.role === BUILTIN_ROLES.member && g.read && g.write)) return [];
  const roles = grants
    .filter((g) => g.read && g.write && g.role !== BUILTIN_ROLES.admin && g.role !== BUILTIN_ROLES.app)
    .map((g) => g.role);
  // Not open to members and no other role named: admins only.
  return roles.length > 0 ? roles : [BUILTIN_ROLES.admin];
}

export function isPublicRead(policy: unknown): boolean {
  return !!policy && typeof policy === 'object' && (policy as { publicRead?: unknown }).publicRead === true;
}

export function parseGrants(policy: unknown): PolicyGrant[] {
  if (!policy || typeof policy !== 'object') return [];
  const grants = (policy as { grants?: unknown }).grants;
  if (!Array.isArray(grants)) return [];
  const out: PolicyGrant[] = [];
  for (const g of grants) {
    if (!g || typeof g !== 'object') continue;
    const { role, read, write, permissions } = g as Record<string, unknown>;
    if (typeof role !== 'string') continue;
    out.push({
      role,
      read: read === true,
      write: write === true,
      permissions: Array.isArray(permissions) ? permissions.filter((p): p is string => typeof p === 'string') : [],
    });
  }
  return out;
}

/** Whether two policies grant the same things, so an unchanged one is not rewritten. */
export function samePolicy(a: unknown, b: SpacePolicy): boolean {
  const norm = (p: unknown) =>
    JSON.stringify({
      publicRead: isPublicRead(p),
      grants: parseGrants(p)
        .map((g) => ({ role: g.role, read: !!g.read, write: !!g.write, permissions: [...(g.permissions ?? [])].sort() }))
        .sort((x, y) => x.role.localeCompare(y.role)),
    });
  return norm(a) === norm(b);
}
