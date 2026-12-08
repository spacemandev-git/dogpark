/**
 * Rich text: plain text plus facets that mark mentions and links by UTF-8 byte range,
 * the same shape Bluesky uses, so byte offsets survive any client.
 */

import { NSID } from './constants.ts';
import { isDid } from './ids.ts';

export interface MentionFeature {
  $type: typeof NSID.mention;
  did: string;
}

export interface LinkFeature {
  $type: typeof NSID.link;
  uri: string;
}

export type FacetFeature = MentionFeature | LinkFeature;

export interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: FacetFeature[];
}

export interface RichText {
  text: string;
  facets?: Facet[];
}

/** Someone the composer resolved while the author typed: their handle as written and their DID. */
export interface ResolvedMention {
  handle: string;
  did: string;
}

export interface RichTextSegment {
  text: string;
  mention?: { did: string };
  link?: { uri: string };
}

/** UTF-8 byte length of the first `utf16Index` UTF-16 code units of `text`. */
export function utf8Offset(text: string, utf16Index: number): number {
  let bytes = 0;
  const end = Math.min(utf16Index, text.length);
  for (let i = 0; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      // A surrogate pair is one 4-byte code point. Count it at the high surrogate.
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

export function utf8Length(text: string): number {
  return utf8Offset(text, text.length);
}

/** The UTF-16 index at which the UTF-8 encoding of `text` reaches `byteOffset`. Clamps to the text. */
export function utf16Index(text: string, byteOffset: number): number {
  let bytes = 0;
  let i = 0;
  while (i < text.length && bytes < byteOffset) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
    i++;
  }
  return i;
}

const MENTION_RE =
  /(^|[\s(\[{"'])@((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)/g;
const URL_RE = /(^|[\s(\[{"'])(https?:\/\/[^\s<>"'`]+)/g;
const TRAILING_PUNCTUATION_RE = /[.,;:!?)\]}'"]+$/;

/** Finds `@handle` tokens in `text`, each with its UTF-16 range, the `@` included. */
export function findMentionTokens(text: string): { handle: string; start: number; end: number }[] {
  const tokens: { handle: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(MENTION_RE)) {
    const start = match.index! + match[1]!.length;
    tokens.push({ handle: match[2]!.toLowerCase(), start, end: start + 1 + match[2]!.length });
  }
  return tokens;
}

/**
 * Builds facets for `text`: a mention for each `@handle` the composer resolved, and a link for each URL.
 * An `@handle` that is not in `mentions` stays plain text.
 */
export function buildFacets(text: string, mentions: readonly ResolvedMention[] = []): Facet[] {
  const byHandle = new Map<string, string>();
  for (const m of mentions) {
    if (isDid(m.did)) byHandle.set(m.handle.replace(/^@/, '').toLowerCase(), m.did);
  }
  const facets: Facet[] = [];
  for (const token of findMentionTokens(text)) {
    const did = byHandle.get(token.handle);
    if (!did) continue;
    facets.push({
      index: { byteStart: utf8Offset(text, token.start), byteEnd: utf8Offset(text, token.end) },
      features: [{ $type: NSID.mention, did }],
    });
  }
  for (const match of text.matchAll(URL_RE)) {
    const uri = match[2]!.replace(TRAILING_PUNCTUATION_RE, '');
    if (!isHttpUrl(uri)) continue;
    const start = match.index! + match[1]!.length;
    facets.push({
      index: { byteStart: utf8Offset(text, start), byteEnd: utf8Offset(text, start + uri.length) },
      features: [{ $type: NSID.link, uri }],
    });
  }
  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** DIDs mentioned in `facets`, each once, in order of first mention. */
export function mentionedDids(facets: readonly Facet[] | undefined): string[] {
  const dids = new Set<string>();
  for (const facet of facets ?? []) {
    for (const feature of facet.features) {
      if (feature.$type === NSID.mention && isDid(feature.did)) dids.add(feature.did);
    }
  }
  return [...dids];
}

/** The first link in `facets`, which the composer offers to turn into an embed. */
export function firstLink(facets: readonly Facet[] | undefined): string | null {
  for (const facet of facets ?? []) {
    for (const feature of facet.features) {
      if (feature.$type === NSID.link) return feature.uri;
    }
  }
  return null;
}

/**
 * Drops facets that are malformed, out of range, overlapping, or carry anything but a valid mention or link.
 * Run on every record before it is stored or rendered, since facets arrive from other clients too.
 */
export function sanitizeFacets(text: string, facets: unknown): Facet[] {
  if (!Array.isArray(facets)) return [];
  const length = utf8Length(text);
  const clean: Facet[] = [];
  for (const raw of facets as Partial<Facet>[]) {
    const start = raw?.index?.byteStart;
    const end = raw?.index?.byteEnd;
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    if (start! < 0 || end! <= start! || end! > length) continue;
    const features: FacetFeature[] = [];
    for (const feature of Array.isArray(raw.features) ? raw.features : []) {
      if (feature?.$type === NSID.mention && isDid(feature.did)) {
        features.push({ $type: NSID.mention, did: feature.did });
      } else if (feature?.$type === NSID.link && isHttpUrl(feature.uri)) {
        features.push({ $type: NSID.link, uri: feature.uri });
      }
    }
    if (features.length > 0) clean.push({ index: { byteStart: start!, byteEnd: end! }, features: [features[0]!] });
  }
  clean.sort((a, b) => a.index.byteStart - b.index.byteStart);
  const out: Facet[] = [];
  let cursor = 0;
  for (const facet of clean) {
    if (facet.index.byteStart < cursor) continue;
    out.push(facet);
    cursor = facet.index.byteEnd;
  }
  return out;
}

/** Splits rich text into runs for rendering: plain runs, mentions and links, in order. */
export function segmentRichText(text: string, facets: readonly Facet[] | undefined): RichTextSegment[] {
  const clean = sanitizeFacets(text, facets ?? []);
  const segments: RichTextSegment[] = [];
  let cursor = 0;
  for (const facet of clean) {
    const start = utf16Index(text, facet.index.byteStart);
    const end = utf16Index(text, facet.index.byteEnd);
    if (start > cursor) segments.push({ text: text.slice(cursor, start) });
    const feature = facet.features[0]!;
    const run = text.slice(start, end);
    if (feature.$type === NSID.mention) segments.push({ text: run, mention: { did: feature.did } });
    else segments.push({ text: run, link: { uri: feature.uri } });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}
