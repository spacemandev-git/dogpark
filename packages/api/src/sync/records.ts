/**
 * Checking records read from spaces before they reach the index. Anything in a space may have been
 * written by another app, so every field is checked for shape and size here; a record that does
 * not hold up comes back as null and is skipped, never thrown on.
 */

import {
  areaFromRecord,
  FLAIR_COLORS,
  LIMITS,
  MEDIA_KINDS,
  parseRecordUri,
  sanitizeFacets,
  type EventLocation,
  type Facet,
  type FlairColor,
  type MediaRef,
  type GroupArea,
} from '@dogpark/shared';
import type { Deps } from '../context.ts';
import { sanitizeEmbed } from '../domain/content.ts';

type Obj = Record<string, unknown>;

export const asObj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

/** A record's time, or null if it is not one. A time far in the future is clamped to now. */
export function recordTime(v: unknown, now: number): number | null {
  if (typeof v !== 'string' || v.length > 64) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t < 0) return null;
  return Math.min(t, now + 5 * 60_000);
}

function optString(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/**
 * Media references, kept only when each names a ready, unencrypted upload to our media service made by
 * `ownerDid` for this group: a record cannot borrow someone else's file, nor a chat's.
 */
export function cleanMedia(deps: Pick<Deps, 'index'>, raw: unknown, ownerDid: string, groupDid: string): MediaRef[] {
  if (!Array.isArray(raw)) return [];
  const out: MediaRef[] = [];
  for (const item of raw.slice(0, LIMITS.attachmentsPerItem)) {
    const ref = cleanMediaRef(deps, item, ownerDid, groupDid);
    if (ref) out.push(ref);
  }
  return out;
}

export function cleanMediaRef(deps: Pick<Deps, 'index'>, raw: unknown, ownerDid: string | null, groupDid: string): MediaRef | null {
  const v = asObj(raw);
  if (!v || typeof v.id !== 'string' || v.id.length > 128) return null;
  const row = deps.index.getMedia(v.id);
  if (!row || row.status !== 'ready' || row.encrypted || row.scopeKind !== 'group' || row.scopeId !== groupDid) return null;
  if (ownerDid && row.ownerDid !== ownerDid) return null;
  if (!(MEDIA_KINDS as readonly string[]).includes(row.kind)) return null;
  // The row is the truth about the file; the record only chooses which file and its alt text.
  const ref: MediaRef = { id: row.id, kind: row.kind as MediaRef['kind'], mime: row.mime, size: row.size };
  if (row.sha256) ref.sha256 = row.sha256;
  if (row.width) ref.width = row.width;
  if (row.height) ref.height = row.height;
  if (row.durationMs) ref.durationMs = row.durationMs;
  if (row.name) ref.name = row.name;
  if (typeof v.alt === 'string' && v.alt) ref.alt = v.alt.slice(0, 2000);
  return ref;
}

export interface ContentColumns {
  text: string;
  facets: string;
  media: string;
  embed: string;
  facetList: Facet[];
}

/** The body shared by posts, comments and messages. Null when it is malformed or empty. */
export function contentOf(deps: Pick<Deps, 'index'>, v: Obj, max: number, authorDid: string, groupDid: string): ContentColumns | null {
  if (v.text !== undefined && typeof v.text !== 'string') return null;
  const text = typeof v.text === 'string' ? v.text : '';
  if (text.length > max) return null;
  const facetList = sanitizeFacets(text, v.facets);
  const media = cleanMedia(deps, v.media, authorDid, groupDid);
  let embed;
  try {
    embed = sanitizeEmbed(v.embed);
  } catch {
    embed = undefined;
  }
  if (text.trim() === '' && media.length === 0 && !embed) return null;
  return {
    text,
    facets: JSON.stringify(facetList),
    media: JSON.stringify(media),
    embed: embed ? JSON.stringify(embed) : '',
    facetList,
  };
}

/** A URI that names a record of `collection` in the space `spaceUriPrefix` (`at:space/.../`). */
export function recordUriIn(v: unknown, spaceUriPrefix: string, collection: string): string | null {
  if (typeof v !== 'string' || !v.startsWith(spaceUriPrefix)) return null;
  const ref = parseRecordUri(v);
  return ref && ref.collection === collection ? v : null;
}

export interface SettingsFields {
  visibility: 'public' | 'private';
  listed: boolean;
  area: GroupArea | null;
  avatar: MediaRef | null;
  banner: MediaRef | null;
  createGroups: '' | 'managers';
}

export function settingsOf(deps: Pick<Deps, 'index'>, raw: unknown, groupDid: string): SettingsFields | null {
  const v = asObj(raw);
  if (!v) return null;
  return {
    visibility: v.visibility === 'public' ? 'public' : 'private',
    listed: v.listed === true,
    area: areaFromRecord(v.area),
    avatar: cleanMediaRef(deps, v.avatar, null, groupDid),
    banner: cleanMediaRef(deps, v.banner, null, groupDid),
    createGroups: v.createGroups === 'managers' ? 'managers' : '',
  };
}

export function flairOf(raw: unknown): { color: FlairColor; emoji: string } | null {
  const v = asObj(raw);
  if (!v || !(FLAIR_COLORS as readonly unknown[]).includes(v.color)) return null;
  const emoji = typeof v.emoji === 'string' ? [...v.emoji].slice(0, 8).join('') : '';
  return { color: v.color as FlairColor, emoji };
}

export function channelInfoOf(raw: unknown, now: number): { name: string; description: string; createdAt: number } | null {
  const v = asObj(raw);
  if (!v || typeof v.name !== 'string' || !v.name.trim()) return null;
  return {
    name: v.name.slice(0, LIMITS.channelNameMax),
    description: optString(v.description, 2000),
    createdAt: recordTime(v.createdAt, now) ?? now,
  };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A coordinate as a record carries it: a decimal string (records hold no floats), or a number from an older writer. */
function coordinate(v: unknown, limit: number): number | undefined {
  const n = typeof v === 'string' && v.length <= 32 ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined;
}

function locationOf(raw: unknown): EventLocation | null {
  const v = asObj(raw);
  if (!v || typeof v.name !== 'string') return null;
  const loc: EventLocation = { name: v.name.slice(0, 300) };
  if (typeof v.address === 'string' && v.address) loc.address = v.address.slice(0, 500);
  if (typeof v.url === 'string' && /^https?:\/\//.test(v.url) && v.url.length <= 2000) loc.url = v.url;
  const latitude = coordinate(v.latitude, 90);
  const longitude = coordinate(v.longitude, 180);
  if (latitude !== undefined && longitude !== undefined) {
    loc.latitude = latitude;
    loc.longitude = longitude;
  }
  return loc;
}

export interface EventColumns {
  name: string;
  description: string;
  bannerUrl: string;
  startsAt: number;
  endsAt: number;
  timezone: string;
  location: string;
  showAttendees: boolean;
  shareable: boolean;
  requiresApproval: boolean;
  capacity: number;
  hosts: string;
  createdAt: number;
  cancelled: boolean;
}

export function eventOf(deps: Pick<Deps, 'index' | 'media'>, raw: unknown, groupDid: string, now: number): EventColumns | null {
  const v = asObj(raw);
  if (!v || typeof v.name !== 'string' || !v.name.trim() || v.name.length > LIMITS.eventNameMax) return null;
  const startsAt = recordTime(v.startsAt, Number.MAX_SAFE_INTEGER);
  if (startsAt === null) return null;
  const endsAt = v.endsAt === undefined ? 0 : recordTime(v.endsAt, Number.MAX_SAFE_INTEGER);
  if (endsAt === null || (endsAt && endsAt < startsAt)) return null;
  if (typeof v.timezone !== 'string' || v.timezone.length > 64 || !isTimeZone(v.timezone)) return null;
  const location = v.location === undefined ? null : locationOf(v.location);
  const banner = cleanMediaRef(deps, v.banner, null, groupDid);
  const capacity = typeof v.capacity === 'number' && Number.isInteger(v.capacity) && v.capacity > 0 ? Math.min(v.capacity, 1_000_000) : 0;
  const hosts = Array.isArray(v.hosts) ? v.hosts.filter((h): h is string => typeof h === 'string' && h.startsWith('did:') && h.length <= 2048).slice(0, 50) : [];
  return {
    name: v.name,
    description: optString(v.description, LIMITS.eventDescriptionMax),
    bannerUrl: banner ? deps.media.url(banner.id) : '',
    startsAt,
    endsAt,
    timezone: v.timezone,
    location: location ? JSON.stringify(location) : '',
    showAttendees: v.showAttendees === true,
    shareable: v.shareable === true,
    requiresApproval: v.requiresApproval === true,
    capacity,
    hosts: JSON.stringify(hosts),
    createdAt: recordTime(v.createdAt, now) ?? now,
    cancelled: v.cancelled === true,
  };
}
