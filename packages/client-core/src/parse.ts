/**
 * Safe readers for the JSON columns of SpacetimeDB rows. Rows mirror records other apps wrote, so
 * any JSON column may be missing or malformed; each reader answers a usable empty value instead of
 * throwing.
 */

import {
  FLAIR_COLORS,
  MEDIA_KINDS,
  POWERS,
  isHttpUrl,
  permissionsToPowers,
  sanitizeFacets,
  type Embed,
  type EventLocation,
  type Facet,
  type FlairColor,
  type MediaRef,
  type Power,
} from '@dogpark/shared';

export function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function parseStringArray(text: string): string[] {
  const value = parseJson(text);
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function parseFacets(text: string, facetsJson: string): Facet[] {
  return sanitizeFacets(text, parseJson(facetsJson));
}

export function parseMedia(json: string): MediaRef[] {
  const value = parseJson(json);
  if (!Array.isArray(value)) return [];
  const out: MediaRef[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as Record<string, unknown>;
    if (typeof m.id !== 'string' || !m.id) continue;
    if (typeof m.kind !== 'string' || !(MEDIA_KINDS as readonly string[]).includes(m.kind)) continue;
    const ref: MediaRef = {
      id: m.id,
      kind: m.kind as MediaRef['kind'],
      mime: typeof m.mime === 'string' ? m.mime : '',
      size: typeof m.size === 'number' ? m.size : 0,
    };
    if (typeof m.width === 'number') ref.width = m.width;
    if (typeof m.height === 'number') ref.height = m.height;
    if (typeof m.durationMs === 'number') ref.durationMs = m.durationMs;
    if (typeof m.name === 'string') ref.name = m.name;
    if (typeof m.alt === 'string') ref.alt = m.alt;
    out.push(ref);
  }
  return out;
}

export function parseEmbed(json: string): Embed | null {
  const value = parseJson(json);
  if (!value || typeof value !== 'object') return null;
  const e = value as Record<string, unknown>;
  if (!isHttpUrl(e.url)) return null;
  const kind = e.kind === 'video' || e.kind === 'audio' || e.kind === 'rich' ? e.kind : 'link';
  const embed: Embed = { url: e.url, kind };
  if (typeof e.title === 'string') embed.title = e.title;
  if (typeof e.description === 'string') embed.description = e.description;
  if (typeof e.siteName === 'string') embed.siteName = e.siteName;
  if (isHttpUrl(e.image)) embed.image = e.image;
  const player = e.player as Record<string, unknown> | undefined;
  if (player && isHttpUrl(player.url) && typeof player.width === 'number' && typeof player.height === 'number') {
    embed.player = { url: player.url, width: player.width, height: player.height };
  }
  return embed;
}

export function parseLocation(json: string): EventLocation | null {
  const value = parseJson(json);
  if (!value || typeof value !== 'object') return null;
  const l = value as Record<string, unknown>;
  if (typeof l.name !== 'string') return null;
  const location: EventLocation = { name: l.name };
  if (typeof l.address === 'string') location.address = l.address;
  if (isHttpUrl(l.url)) location.url = l.url;
  if (typeof l.latitude === 'number') location.latitude = l.latitude;
  if (typeof l.longitude === 'number') location.longitude = l.longitude;
  return location;
}

/** A role's powers: what its `powers` column lists, plus what its raw permission strings amount to. */
export function parsePowers(powersJson: string, permissionsJson: string): Power[] {
  const listed = parseStringArray(powersJson).filter((p): p is Power => (POWERS as readonly string[]).includes(p));
  const derivedPowers = permissionsToPowers(parseStringArray(permissionsJson));
  const held = new Set<Power>([...listed, ...derivedPowers]);
  return POWERS.filter((p) => held.has(p));
}

export function parseFlairColor(value: string): FlairColor | null {
  return (FLAIR_COLORS as readonly string[]).includes(value) ? (value as FlairColor) : null;
}
