/**
 * Safe rendering decisions for link previews and players. A player is only ever an iframe on one
 * of `PLAYER_ORIGINS` (`@dogpark/shared`, the list the API and the site's
 * Content-Security-Policy follow too), whatever the API or a record says.
 */

import { isHttpUrl, isPlayerUrl, type Embed } from '@dogpark/shared';
import { embedImageUrl, type MediaResolver } from './media.ts';

export interface SafePlayer {
  url: string;
  aspect: number;
}

export function safePlayer(embed: Embed): SafePlayer | null {
  const player = embed.player;
  if (!player || !isPlayerUrl(player.url)) return null;
  const url = new URL(player.url);
  const w = Number(player.width) || 16;
  const h = Number(player.height) || 9;
  return { url: url.href, aspect: Math.min(4, Math.max(0.5, w / h)) };
}

/** Preview images always go through the API's proxy. */
export function embedImageSrc(embed: Embed, media?: MediaResolver): string | null {
  return embed.image && isHttpUrl(embed.image) ? (media ? media.embedImage(embed.image) : embedImageUrl(embed.image)) : null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
