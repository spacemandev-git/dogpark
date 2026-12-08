/**
 * Safe rendering decisions for link previews and players. A player is only ever an iframe whose
 * origin is on this hard-coded list, whatever the API or a record says.
 */

import { isHttpUrl, type Embed } from '@dogpark/shared';
import { embedImageUrl } from './media.ts';

export const PLAYER_ORIGINS: ReadonlySet<string> = new Set([
  'https://www.youtube-nocookie.com',
  'https://www.youtube.com',
  'https://player.vimeo.com',
  'https://open.spotify.com',
  'https://w.soundcloud.com',
  'https://bandcamp.com',
]);

export interface SafePlayer {
  url: string;
  aspect: number;
}

export function safePlayer(embed: Embed): SafePlayer | null {
  const player = embed.player;
  if (!player || !isHttpUrl(player.url)) return null;
  let url: URL;
  try {
    url = new URL(player.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !PLAYER_ORIGINS.has(url.origin)) return null;
  const w = Number(player.width) || 16;
  const h = Number(player.height) || 9;
  return { url: url.href, aspect: Math.min(4, Math.max(0.5, w / h)) };
}

/** Preview images always go through the API's proxy. */
export function embedImageSrc(embed: Embed): string | null {
  return embed.image && isHttpUrl(embed.image) ? embedImageUrl(embed.image) : null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
