/**
 * The body shared by posts, comments and channel messages: text, facets, media and an embed. Read
 * from untrusted input, sized against LIMITS, facets sanitized, mentions limited to people who can
 * read where the text is going, media resolved through the media service.
 */

import {
  isHttpUrl,
  LIMITS,
  NSID,
  sanitizeFacets,
  mentionedDids,
  type Embed,
  type Facet,
  type MediaRef,
} from '@dogpark/shared';
import type { Deps } from '../context.ts';
import { invalid } from '../errors.ts';
import type { Fields } from '../http/validate.ts';

export interface Content {
  text: string;
  facets: Facet[];
  media: MediaRef[];
  embed: Embed | undefined;
  /** DIDs mentioned in the kept facets. */
  mentions: string[];
}

/** Hosts whose players a client may put in an iframe. Anything else loses its `player`. */
const PLAYER_HOSTS = new Set([
  'www.youtube.com',
  'www.youtube-nocookie.com',
  'player.vimeo.com',
  'open.spotify.com',
  'w.soundcloud.com',
  'embed.music.apple.com',
  'bandcamp.com',
]);

const EMBED_KINDS = ['link', 'video', 'audio', 'rich'] as const;

function optText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : undefined;
}

/** Keeps only the known, well-formed parts of an embed. Null when nothing usable is left. */
export function sanitizeEmbed(raw: unknown): Embed | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('embed must be an object.');
  const value = raw as Record<string, unknown>;
  if (!isHttpUrl(value.url)) throw invalid('An embed needs an http or https link.');
  const kind = (EMBED_KINDS as readonly unknown[]).includes(value.kind) ? (value.kind as Embed['kind']) : 'link';
  const embed: Embed = { url: value.url, kind };
  const title = optText(value.title, 300);
  const description = optText(value.description, 1000);
  const siteName = optText(value.siteName, 100);
  if (title) embed.title = title;
  if (description) embed.description = description;
  if (siteName) embed.siteName = siteName;
  if (isHttpUrl(value.image)) embed.image = value.image;
  const player = value.player as Record<string, unknown> | undefined;
  if (player && typeof player === 'object' && isHttpUrl(player.url)) {
    const url = new URL(player.url);
    const width = Number(player.width);
    const height = Number(player.height);
    if (url.protocol === 'https:' && PLAYER_HOSTS.has(url.hostname) && Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width <= 4000 && height <= 4000) {
      embed.player = { url: player.url, width, height };
    }
  }
  return embed;
}

export interface ContentOptions {
  textMax: number;
  ownerDid: string;
  groupDid: string;
  /** Whether a mentioned person can read the place the text is written to. */
  canMention: (did: string) => boolean;
}

export function readContent(deps: Pick<Deps, 'media'>, body: Fields, options: ContentOptions): Content {
  const text = body.optString('text', { max: options.textMax, trim: false }) ?? '';
  const mediaIds = body.stringArray('mediaIds', { maxItems: LIMITS.attachmentsPerItem, maxLength: 128 });
  const embed = sanitizeEmbed(body.raw('embed'));
  if (text.trim() === '' && mediaIds.length === 0 && !embed) throw invalid('Write something or attach a file.');
  const facets = sanitizeFacets(text, body.raw('facets')).filter((facet) =>
    facet.features.every((f) => f.$type !== NSID.mention || options.canMention(f.did)),
  );
  const media = mediaIds.length > 0 ? deps.media.refsFor(mediaIds, options.ownerDid, { kind: 'group', id: options.groupDid }) : [];
  return { text, facets, media, embed, mentions: mentionedDids(facets) };
}

/** Record fields for a content body, leaving out empty optional parts. */
export function contentRecordFields(content: Content): { text: string; facets?: Facet[]; media?: MediaRef[]; embed?: Embed } {
  const out: { text: string; facets?: Facet[]; media?: MediaRef[]; embed?: Embed } = { text: content.text };
  if (content.facets.length > 0) out.facets = content.facets;
  if (content.media.length > 0) out.media = content.media;
  if (content.embed) out.embed = content.embed;
  return out;
}

/** Index columns for a content body. */
export function contentColumns(content: Content): { text: string; facets: string; media: string; embed: string } {
  return {
    text: content.text,
    facets: JSON.stringify(content.facets),
    media: JSON.stringify(content.media),
    embed: content.embed ? JSON.stringify(content.embed) : '',
  };
}

/**
 * Deletes the stored files a post, comment or channel message carried and no longer does: every
 * upload named in `before` (the index's `media` column) and not in `kept`. `before` can come from
 * a record another app wrote, so only the author's own uploads to this group are touched. Never
 * throws: by now the content itself is gone, and a file left behind is litter, not a failed request.
 */
export async function dropMedia(deps: Deps, authorDid: string, groupDid: string, before: string, kept: readonly MediaRef[] = []): Promise<void> {
  let refs: unknown;
  try {
    refs = JSON.parse(before || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(refs)) return;
  const keep = new Set(kept.map((ref) => ref.id));
  const ids = refs
    .map((ref: unknown) => (ref && typeof ref === 'object' ? (ref as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === 'string' && !keep.has(id))
    .filter((id) => {
      const row = deps.index.getMedia(id);
      return row?.ownerDid === authorDid && row.scopeKind === 'group' && row.scopeId === groupDid;
    });
  if (ids.length === 0) return;
  await deps.media.remove(ids).catch((error: unknown) => deps.log.warn('media: could not remove the files of deleted content', { error: String(error) }));
}

/** A short plain-text preview for notifications and the moderation queue. */
export function excerpt(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
