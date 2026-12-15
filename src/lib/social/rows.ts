/**
 * Reads the JSON columns of index rows into typed values. Rows can carry records written by
 * other apps, so every parser checks shapes and falls back to an empty value instead of throwing.
 */

import {
  FLAIR_COLORS,
  MEDIA_KINDS,
  POWERS,
  BUILTIN_ROLES,
  isHttpUrl,
  checkArea,
  areaDecisionMessage,
  hasPower,
  parseAreaColumn,
  type Embed,
  type EventLocation,
  type Facet,
  type FlairColor,
  type MediaRef,
  type Power,
  type GroupArea,
} from '@dogpark/shared';
import type { GroupRow, MembershipRow, RoleRow } from '@dogpark/index';
import type { GroupView, Posting, Viewer } from './types.ts';

function json(value: string): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Facets are sanitized again by `segmentRichText`; here we only make sure it is an array. */
export function parseFacets(value: string): Facet[] {
  const v = json(value);
  return Array.isArray(v) ? (v as Facet[]) : [];
}

export function parseMedia(value: string): MediaRef[] {
  const v = json(value);
  if (!Array.isArray(v)) return [];
  return v.filter(
    (m): m is MediaRef =>
      isRecord(m) &&
      typeof m.id === 'string' &&
      (MEDIA_KINDS as readonly unknown[]).includes(m.kind) &&
      typeof m.mime === 'string' &&
      typeof m.size === 'number',
  );
}

export function parseEmbed(value: string): Embed | null {
  const v = json(value);
  if (!isRecord(v) || !isHttpUrl(v.url)) return null;
  if (!['link', 'video', 'audio', 'rich'].includes(v.kind as string)) return null;
  const str = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : undefined);
  const player = isRecord(v.player) && typeof v.player.url === 'string' ? (v.player as Embed['player']) : undefined;
  return {
    url: v.url,
    kind: v.kind as Embed['kind'],
    title: str('title'),
    description: str('description'),
    siteName: str('siteName'),
    image: str('image'),
    player,
  };
}

export function parseLocation(value: string): EventLocation | null {
  const v = json(value);
  if (!isRecord(v) || typeof v.name !== 'string') return null;
  return {
    name: v.name,
    address: typeof v.address === 'string' ? v.address : undefined,
    url: isHttpUrl(v.url) ? v.url : undefined,
  };
}

export function parseStringList(value: string): string[] {
  const v = json(value);
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
}

export function parsePowers(value: string): Power[] {
  return parseStringList(value).filter((p): p is Power => (POWERS as readonly string[]).includes(p));
}

export function isFlairColor(value: string): value is FlairColor {
  return (FLAIR_COLORS as readonly string[]).includes(value);
}

/** The group's posting area, or null when every member may write (or the column is malformed). */
export function areaOf(group: GroupRow): GroupArea | null {
  return parseAreaColumn(group.area);
}

/**
 * Whether the viewer may write in a group. The live app gets this from the social client with the view;
 * fixtures leave it out, and this works it out the same way: members only, and the group's area
 * against the viewer's last location, which holders of `manageGroup` are exempt from.
 */
export function postingFor(view: GroupView, viewer: Viewer): Posting {
  if (view.posting) return view.posting;
  if (view.status !== 'member') return { allowed: false, reason: 'notMember', message: 'Join this group to post in it.' };
  const area = areaOf(view.group);
  const decision = checkArea(area, viewer.location, hasPower(view.powers, 'manageGroup'));
  return decision.allowed
    ? { allowed: true, reason: null, message: null }
    : { allowed: false, reason: decision.reason, message: areaDecisionMessage(decision, area) };
}

export function memberRoleIds(membership: MembershipRow | undefined): string[] {
  return membership ? parseStringList(membership.roles) : [];
}

/** The roles worth showing as flair next to a name: coloured, not the plain member role, in display order. */
export function flairsFor(roleIds: readonly string[], roles: readonly RoleRow[]): RoleRow[] {
  return roles
    .filter((r) => roleIds.includes(r.roleId) && !r.isBot && r.roleId !== BUILTIN_ROLES.member && isFlairColor(r.color))
    .sort((a, b) => a.position - b.position);
}

/** Every power held through any of `roleIds`. */
export function powersFor(roleIds: readonly string[], roles: readonly RoleRow[]): Power[] {
  const held = new Set<Power>();
  for (const role of roles) if (roleIds.includes(role.roleId)) for (const p of parsePowers(role.powers)) held.add(p);
  return POWERS.filter((p) => held.has(p));
}
