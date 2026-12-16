/**
 * Validation and canonical serialization of `ChatPayload`. Decrypted payloads come from other
 * people's clients, so they are checked as strictly as anything from the network: a payload that
 * decrypts but is malformed is refused whole, and unknown fields are dropped.
 */

import { LIMITS, MEDIA_KINDS, isHttpUrl, sanitizeFacets, type ChatPayload, type EncryptedMediaRef, type Embed, type MediaKind } from '@dogpark/shared';
import { fromBase64url } from './bytes.ts';
import { CryptoError } from './errors.ts';

/** Largest serialized payload accepted, before padding. Text is at most 4,000 characters; the rest is media references and an embed. */
export const PAYLOAD_MAX_BYTES = 64 * 1024;

const EMBED_KINDS = ['link', 'video', 'audio', 'rich'] as const;

function fail(message: string): never {
  throw new CryptoError('InvalidPayload', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number, what: string): string {
  if (typeof value !== 'string' || value.length > max) fail(`${what} is invalid.`);
  return value;
}

function optStr(value: unknown, max: number, what: string): string | undefined {
  return value === undefined ? undefined : str(value, max, what);
}

function int(value: unknown, min: number, max: number, what: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) fail(`${what} is invalid.`);
  return value as number;
}

function optInt(value: unknown, min: number, max: number, what: string): number | undefined {
  return value === undefined ? undefined : int(value, min, max, what);
}

function keyString(value: unknown, length: number, what: string): string {
  if (typeof value !== 'string') fail(`${what} is invalid.`);
  let ok = false;
  try {
    ok = fromBase64url(value).length === length;
  } catch {
    ok = false;
  }
  if (!ok) fail(`${what} is invalid.`);
  return value;
}

const ID_MAX = 128;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
const DIMENSION_MAX = 100_000;

function mediaRef(raw: unknown): EncryptedMediaRef {
  if (!isRecord(raw)) fail('An attachment is invalid.');
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(MEDIA_KINDS as readonly string[]).includes(kind)) fail('Attachment kind is invalid.');
  const mime = str(raw.mime, 255, 'Attachment type');
  if (!MIME.test(mime)) fail('Attachment type is invalid.');
  const ref: EncryptedMediaRef = {
    id: str(raw.id, ID_MAX, 'Attachment ID'),
    kind: kind as MediaKind,
    mime,
    size: int(raw.size, 0, LIMITS.attachmentMaxBytes, 'Attachment size'),
    key: keyString(raw.key, 32, 'Attachment key'),
    nonce: keyString(raw.nonce, 24, 'Attachment nonce'),
  };
  if (ref.id.length === 0) fail('Attachment ID is invalid.');
  const name = optStr(raw.name, 255, 'Attachment name');
  if (name !== undefined) ref.name = name;
  const width = optInt(raw.width, 1, DIMENSION_MAX, 'Attachment width');
  if (width !== undefined) ref.width = width;
  const height = optInt(raw.height, 1, DIMENSION_MAX, 'Attachment height');
  if (height !== undefined) ref.height = height;
  const durationMs = optInt(raw.durationMs, 0, 2 ** 40, 'Attachment duration');
  if (durationMs !== undefined) ref.durationMs = durationMs;
  if (raw.thumb !== undefined) {
    const t = raw.thumb;
    if (!isRecord(t)) fail('Attachment preview is invalid.');
    ref.thumb = {
      id: str(t.id, ID_MAX, 'Preview ID'),
      key: keyString(t.key, 32, 'Preview key'),
      nonce: keyString(t.nonce, 24, 'Preview nonce'),
      width: int(t.width, 1, DIMENSION_MAX, 'Preview width'),
      height: int(t.height, 1, DIMENSION_MAX, 'Preview height'),
    };
    if (ref.thumb.id.length === 0) fail('Preview ID is invalid.');
  }
  return ref;
}

/**
 * The types a decrypted chat file may be shown as, in a tab of its own: raster pictures and video,
 * which a browser shows without running anything. The type is the sender's word, so any other
 * (a page, an SVG, a PDF) is saved as plain bytes instead of opened on the app's origin. The
 * payload still accepts any type, so older messages keep their files.
 */
const OPENABLE = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
]);

/** How a device opens a decrypted chat file: in a tab, as `type`, or (`tab` false) as a download. */
export function chatFileOpening(ref: Pick<EncryptedMediaRef, 'kind' | 'mime'>): { tab: boolean; type: string } {
  const mime = ref.mime.toLowerCase();
  const tab = (ref.kind === 'image' || ref.kind === 'video') && OPENABLE.has(mime) && mime.startsWith(`${ref.kind}/`);
  return tab ? { tab, type: mime } : { tab, type: 'application/octet-stream' };
}

function embed(raw: unknown): Embed {
  if (!isRecord(raw)) fail('The link preview is invalid.');
  if (!isHttpUrl(raw.url)) fail('The link preview URL is invalid.');
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(EMBED_KINDS as readonly string[]).includes(kind)) fail('The link preview kind is invalid.');
  const out: Embed = { url: raw.url, kind: kind as Embed['kind'] };
  const title = optStr(raw.title, 1000, 'Link preview title');
  if (title !== undefined) out.title = title;
  const description = optStr(raw.description, 5000, 'Link preview description');
  if (description !== undefined) out.description = description;
  const siteName = optStr(raw.siteName, 300, 'Link preview site name');
  if (siteName !== undefined) out.siteName = siteName;
  if (raw.image !== undefined) {
    if (!isHttpUrl(raw.image)) fail('The link preview image is invalid.');
    out.image = raw.image;
  }
  if (raw.player !== undefined) {
    const p = raw.player;
    if (!isRecord(p) || !isHttpUrl(p.url)) fail('The link preview player is invalid.');
    out.player = { url: p.url, width: int(p.width, 1, DIMENSION_MAX, 'Player width'), height: int(p.height, 1, DIMENSION_MAX, 'Player height') };
  }
  return out;
}

/**
 * Checks that `value` is a well-formed `ChatPayload` and returns a clean copy: unknown fields
 * dropped, facets sanitized with the shared rich-text rules. Throws `InvalidPayload` otherwise.
 * Text length is counted in Unicode code points.
 */
export function validateChatPayload(value: unknown): ChatPayload {
  if (!isRecord(value)) fail('The message is not an object.');
  if (value.v !== 1) throw new CryptoError('UnsupportedVersion', 'This message was written by a newer version of Dog Park.');
  if (typeof value.text !== 'string') fail('The message text is invalid.');
  const text = value.text;
  if (text.length > LIMITS.messageTextMax * 2 || [...text].length > LIMITS.messageTextMax) fail('The message text is too long.');
  const out: ChatPayload = { v: 1, text };
  if (value.facets !== undefined) {
    if (!Array.isArray(value.facets) || value.facets.length > 200) fail('The message formatting is invalid.');
    const facets = sanitizeFacets(text, value.facets);
    if (facets.length > 0) out.facets = facets;
  }
  if (value.media !== undefined) {
    if (!Array.isArray(value.media) || value.media.length > LIMITS.attachmentsPerItem) fail('The attachments are invalid.');
    if (value.media.length > 0) out.media = value.media.map(mediaRef);
  }
  if (value.embed !== undefined) out.embed = embed(value.embed);
  const replyTo = optInt(value.replyTo, 1, Number.MAX_SAFE_INTEGER, 'Reply reference');
  if (replyTo !== undefined) out.replyTo = replyTo;
  if (out.text.length === 0 && !out.media && !out.embed) fail('The message is empty.');
  return out;
}

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit order, no whitespace, `undefined`
 * fields omitted. Equal payloads always serialize to equal bytes.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new CryptoError('InvalidInput', 'Numbers must be finite.');
    const json = JSON.stringify(value);
    if (json === undefined) throw new CryptoError('InvalidInput', 'Value cannot be serialized.');
    return json;
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const entries = Object.keys(value)
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}
