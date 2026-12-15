/**
 * Roles and powers.
 *
 * A group's roles are `org.atgrp.role` records on the group host; what a role may do is a list of
 * atproto permission strings. The app shows admins a short list of "powers" instead, and each power
 * stands for a fixed set of permission strings. A role holds a power when it holds every string of it.
 */

import { NSID } from './constants.ts';

export const POWERS = ['manageGroup', 'manageMembers', 'moderate', 'manageChannels', 'manageEvents'] as const;
export type Power = (typeof POWERS)[number];

export const POWER_INFO: Record<Power, { label: string; description: string }> = {
  manageGroup: {
    label: 'Manage group',
    description: 'Edit the name, description, privacy, posting area, roles and flairs.',
  },
  manageMembers: {
    label: 'Approve and manage members',
    description: 'Approve or decline join requests, invite people, assign roles and remove members.',
  },
  moderate: {
    label: 'Moderate',
    description: 'Hide posts, comments and messages, review reports and remove members.',
  },
  manageChannels: {
    label: 'Manage channels',
    description: 'Create, rename and delete live chat channels.',
  },
  manageEvents: {
    label: 'Manage events',
    description: 'Create and edit events, approve attendees and check people in.',
  },
};

/**
 * The permission strings behind each power, in the atproto permission grammar the group host reads.
 * A space scope with no `authority` means the group itself.
 */
export const POWER_PERMISSIONS: Record<Power, readonly string[]> = {
  manageGroup: [
    'include:org.atgrp.authManageAdmin',
    'space:*?manage=update',
    `space:${NSID.boardSpace}?collection=${NSID.settings}&collection=${NSID.flair}`,
  ],
  manageMembers: ['include:org.atgrp.authManageMembers'],
  moderate: ['include:org.atgrp.authModerate', `space:*?collection=${NSID.label}`],
  manageChannels: [
    'space:*?manage=create&manage=delete',
    'space:*?manage=update',
    `space:${NSID.channelSpace}?collection=${NSID.channelInfo}`,
  ],
  manageEvents: [`space:${NSID.eventsSpace}?collection=${NSID.event}`],
};

/** Roles every group made here has. `admin` and `member` come from the group host; `dogpark-app` is the indexer's. */
export const BUILTIN_ROLES = {
  admin: 'admin',
  member: 'member',
  /** Held by the service account alone, so the indexer can read every space of the group. */
  app: 'dogpark-app',
} as const;

/**
 * What the bot role holds on the group host besides reading. `authManageAdmin` is the only set
 * that carries `group.configure`, which deleting a group needs; the service account uses it to
 * delete a group for the admins of the community it belongs to (`deleteGroupForCommunity`), and
 * for nothing else. The app never derives a power from the bot role (`roleInput`), so the service
 * account is never counted, listed or notified as one of a group's admins.
 */
export const BOT_ROLE_PERMISSIONS = ['include:org.atgrp.authManageAdmin'] as const;

export function isBuiltinRole(roleId: string): boolean {
  return roleId === BUILTIN_ROLES.admin || roleId === BUILTIN_ROLES.member || roleId === BUILTIN_ROLES.app;
}

/** What the founder's `admin` role holds on a new group, which covers every power. */
const ADMIN_MARKERS = ['include:org.atgrp.authManageAdmin', 'space:*?collection=*'] as const;

export function powersToPermissions(powers: readonly Power[]): string[] {
  const out = new Set<string>();
  for (const power of POWERS) {
    if (powers.includes(power)) for (const permission of POWER_PERMISSIONS[power]) out.add(permission);
  }
  return [...out];
}

export function permissionsToPowers(permissions: readonly string[]): Power[] {
  const held = new Set(permissions.map((p) => p.trim()));
  if (ADMIN_MARKERS.every((marker) => held.has(marker))) return [...POWERS];
  // The admin set includes the members and moderation sets.
  if (held.has('include:org.atgrp.authManageAdmin')) {
    held.add('include:org.atgrp.authManageMembers');
    held.add('include:org.atgrp.authModerate');
  }
  return POWERS.filter((power) => POWER_PERMISSIONS[power].every((permission) => held.has(permission)));
}

/**
 * Replaces the power-backed permissions of a role and keeps any permission strings the app
 * does not manage, so a role edited by another app keeps what that app gave it.
 */
export function mergePowerPermissions(existing: readonly string[], powers: readonly Power[]): string[] {
  const managed = new Set<string>(POWERS.flatMap((power) => [...POWER_PERMISSIONS[power]]));
  const kept = existing.filter((permission) => !managed.has(permission.trim()));
  return [...new Set([...kept, ...powersToPermissions(powers)])];
}

export function hasPower(powers: readonly Power[] | undefined, power: Power): boolean {
  return !!powers && powers.includes(power);
}
