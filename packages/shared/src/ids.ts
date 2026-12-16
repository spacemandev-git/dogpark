/** Identifiers: DIDs, handles, record keys and `at:space/...` URIs. */

const DID_RE = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;
const HANDLE_RE =
  /^(?=.{3,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const NSID_RE = /^[a-zA-Z]([a-zA-Z0-9-]{0,62})?(\.[a-zA-Z]([a-zA-Z0-9-]{0,62})?)+$/;
/** Record key and space key syntax (atproto `rkey`): 1 to 512 of these characters, never `.` or `..`. */
const KEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

export function isDid(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && DID_RE.test(value);
}

export function isHandle(value: unknown): value is string {
  return typeof value === 'string' && HANDLE_RE.test(value);
}

export function isNsid(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 317 && NSID_RE.test(value);
}

export function isRecordKey(value: unknown): value is string {
  return typeof value === 'string' && KEY_RE.test(value) && value !== '.' && value !== '..';
}

export function normalizeHandle(value: string): string {
  return value.trim().replace(/^@/, '').toLowerCase();
}

export interface SpaceRef {
  /** DID of the space's authority. For a group space, the group's DID. */
  authority: string;
  /** Space type NSID, such as `space.dogpark.board`. */
  type: string;
  skey: string;
}

export interface SpaceRecordRef extends SpaceRef {
  /** DID of the account whose repo in the space holds the record (its author). */
  repo: string;
  collection: string;
  rkey: string;
}

const SPACE_PREFIX = 'at:space/';

export function spaceUri(ref: SpaceRef): string {
  return `${SPACE_PREFIX}${ref.authority}/${ref.type}/${ref.skey}`;
}

export function recordUri(ref: SpaceRecordRef): string {
  return `${spaceUri(ref)}/${ref.repo}/${ref.collection}/${ref.rkey}`;
}

/** Parses a space URI (3 segments) or a space record URI (6 segments). Returns null for anything else. */
export function parseSpaceUri(uri: string): SpaceRef | SpaceRecordRef | null {
  if (typeof uri !== 'string' || !uri.startsWith(SPACE_PREFIX)) return null;
  const parts = uri.slice(SPACE_PREFIX.length).split('/');
  if (parts.length !== 3 && parts.length !== 6) return null;
  const [authority, type, skey, repo, collection, rkey] = parts as [
    string,
    string,
    string,
    string?,
    string?,
    string?,
  ];
  if (!isDid(authority) || !isNsid(type) || !isRecordKey(skey)) return null;
  if (parts.length === 3) return { authority, type, skey };
  if (!isDid(repo) || !isNsid(collection) || !isRecordKey(rkey)) return null;
  return { authority, type, skey, repo, collection, rkey };
}

export function parseRecordUri(uri: string): SpaceRecordRef | null {
  const ref = parseSpaceUri(uri);
  return ref && 'rkey' in ref ? ref : null;
}

export function isSpaceRecordUri(uri: unknown): uri is string {
  return typeof uri === 'string' && parseRecordUri(uri) !== null;
}

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
let lastTidMicros = 0n;
const tidClockId = BigInt(Math.floor(Math.random() * 1024));

/**
 * A timestamp identifier (atproto TID): 13 base32-sortable characters that sort by creation time.
 * Used for record keys and channel space keys. Monotonic within a process.
 */
export function tid(nowMs: number = Date.now()): string {
  let micros = BigInt(nowMs) * 1000n;
  if (micros <= lastTidMicros) micros = lastTidMicros + 1n;
  lastTidMicros = micros;
  let value = (micros << 10n) | tidClockId;
  let out = '';
  for (let i = 0; i < 13; i++) {
    out = TID_ALPHABET[Number(value & 31n)]! + out;
    value >>= 5n;
  }
  return out;
}

/** When a TID says it was made, in milliseconds, or null when it is not one. */
export function tidTime(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[2-7a-j][2-7a-z]{12}$/.test(value)) return null;
  let bits = 0n;
  for (const char of value) bits = (bits << 5n) | BigInt(TID_ALPHABET.indexOf(char));
  return Number((bits >> 10n) / 1000n);
}

/** Composite primary keys used by the index, such as `<groupDid>#<memberDid>`. */
export function compositeId(...parts: (string | number | bigint)[]): string {
  return parts.join('#');
}

/** Role IDs follow `org.atgrp.role` keys: lowercase letters and `-`, 3 to 64 characters. */
const ROLE_ID_RE = /^[a-z][a-z-]{1,62}[a-z]$/;

export function isRoleId(value: unknown): value is string {
  return typeof value === 'string' && ROLE_ID_RE.test(value);
}

/**
 * Accented Latin letters and ligatures as plain ones, by table. `String.prototype.normalize`
 * would do most of it, but it does nothing on a JS engine built without Unicode tables, and
 * "Café Dogs" must become the same ID whatever runtime makes it.
 */
const LATIN_FOLDS: [RegExp, string][] = [
  [/[àáâãäåāăą]/g, 'a'],
  [/[çćĉċč]/g, 'c'],
  [/[ďđ]/g, 'd'],
  [/[èéêëēĕėęě]/g, 'e'],
  [/[ĝğġģ]/g, 'g'],
  [/[ìíîïĩīĭįı]/g, 'i'],
  [/[ĺļľł]/g, 'l'],
  [/[ñńņň]/g, 'n'],
  [/[òóôõöøōŏő]/g, 'o'],
  [/[ŕŗř]/g, 'r'],
  [/[śŝşš]/g, 's'],
  [/[ţťŧ]/g, 't'],
  [/[ùúûüũūŭůűų]/g, 'u'],
  [/[ýÿŷ]/g, 'y'],
  [/[źżž]/g, 'z'],
  [/ß/g, 'ss'],
  [/æ/g, 'ae'],
  [/œ/g, 'oe'],
];

/** Lowercases, and folds accented Latin letters to plain ones. The same on every runtime. */
export function foldLatin(text: string): string {
  // Combining marks first, so a letter typed as "e" plus an accent folds like the single character.
  let out = text.toLowerCase().replace(/[\u0300-\u036f]/g, '');
  for (const [pattern, plain] of LATIN_FOLDS) out = out.replace(pattern, plain);
  return out;
}

/** Derives a role ID from a display name: "Park Ranger 2" becomes `park-ranger`. Returns null if nothing usable is left. */
export function roleIdFromName(name: string): string | null {
  const id = foldLatin(name)
    .replace(/[^a-z]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return isRoleId(id) ? id : null;
}

/** A group's address is one DNS label under the group host's handle domain. */
const GROUP_ADDRESS_RE = /^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])$/;

export function isGroupAddress(value: unknown): value is string {
  return typeof value === 'string' && GROUP_ADDRESS_RE.test(value);
}

export function groupAddressFromName(name: string): string {
  return foldLatin(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}
