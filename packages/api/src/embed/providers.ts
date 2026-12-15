/**
 * The players the app will put in an iframe. A player URL is always rebuilt here from an ID taken
 * out of the link, on the provider's own embed host, never copied from a page, so a page cannot
 * smuggle another origin into a client's iframe. Each host is one of `PLAYER_ORIGINS` in
 * `@dogpark/shared`, which clients and the site's Content-Security-Policy also follow;
 * `matchProvider` drops a player on any other, and a test holds the two lists equal.
 */

import { isPlayerUrl, type Embed } from '@dogpark/shared';

export interface ProviderMatch {
  name: string;
  kind: Embed['kind'];
  player: NonNullable<Embed['player']>;
  /** The provider's oEmbed endpoint for this item, for its title and thumbnail. */
  oembed: string;
}

const host = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function youtube(url: URL): ProviderMatch | null {
  const h = host(url);
  let id: string | null = null;
  let vertical = false;
  if (h === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (h === 'youtube.com' || h === 'music.youtube.com' || h === 'youtube-nocookie.com') {
    const [, first, second] = url.pathname.split('/');
    if (first === 'watch') id = url.searchParams.get('v');
    else if (first === 'shorts') {
      id = second ?? null;
      vertical = true;
    } else if (first === 'embed' || first === 'live' || first === 'v') id = second ?? null;
  }
  if (!id || !YOUTUBE_ID.test(id)) return null;
  const watch = `https://www.youtube.com/watch?v=${id}`;
  return {
    name: 'YouTube',
    kind: 'video',
    player: { url: `https://www.youtube-nocookie.com/embed/${id}`, width: vertical ? 315 : 560, height: vertical ? 560 : 315 },
    oembed: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
  };
}

function vimeo(url: URL): ProviderMatch | null {
  const h = host(url);
  let match: RegExpExecArray | null = null;
  if (h === 'vimeo.com') match = /^\/(?:channels\/[\w-]+\/)?(\d{1,12})(?:\/([0-9a-f]{6,20}))?\/?$/.exec(url.pathname);
  else if (h === 'player.vimeo.com') match = /^\/video\/(\d{1,12})\/?$/.exec(url.pathname);
  if (!match) return null;
  const id = match[1]!;
  // Unlisted videos need their privacy hash in the player URL.
  const hash = match[2] ?? (/^[0-9a-f]{6,20}$/.test(url.searchParams.get('h') ?? '') ? url.searchParams.get('h') : null);
  return {
    name: 'Vimeo',
    kind: 'video',
    player: { url: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ''}`, width: 640, height: 360 },
    oembed: `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(`https://vimeo.com/${id}${hash ? `/${hash}` : ''}`)}`,
  };
}

function spotify(url: URL): ProviderMatch | null {
  if (host(url) !== 'open.spotify.com') return null;
  const match = /^\/(?:intl-[a-z-]{2,8}\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{22})\/?$/.exec(url.pathname);
  if (!match) return null;
  const [, type, id] = match;
  const compact = type === 'track' || type === 'episode';
  return {
    name: 'Spotify',
    kind: 'audio',
    player: { url: `https://open.spotify.com/embed/${type}/${id}`, width: 456, height: compact ? 152 : 352 },
    oembed: `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/${type}/${id}`)}`,
  };
}

function soundcloud(url: URL): ProviderMatch | null {
  if (host(url) !== 'soundcloud.com') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const valid = /^[A-Za-z0-9_-]{1,100}$/;
  const isSet = segments.length === 3 && segments[1] === 'sets';
  if (!(segments.length === 2 || isSet) || !segments.every((s) => valid.test(s))) return null;
  // SoundCloud has no IDs in its links; its player takes the canonical track URL, which we rebuild from checked parts.
  const canonical = `https://soundcloud.com/${segments.join('/')}`;
  return {
    name: 'SoundCloud',
    kind: 'audio',
    player: { url: `https://w.soundcloud.com/player/?url=${encodeURIComponent(canonical)}&visual=false`, width: 400, height: isSet ? 450 : 166 },
    oembed: `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(canonical)}`,
  };
}

function loom(url: URL): ProviderMatch | null {
  if (host(url) !== 'loom.com') return null;
  const match = /^\/(?:share|embed)\/([0-9a-f]{32})\/?$/.exec(url.pathname);
  if (!match) return null;
  const id = match[1]!;
  return {
    name: 'Loom',
    kind: 'video',
    player: { url: `https://www.loom.com/embed/${id}`, width: 640, height: 360 },
    oembed: `https://www.loom.com/v1/oembed?url=${encodeURIComponent(`https://www.loom.com/share/${id}`)}`,
  };
}

export function matchProvider(url: URL): ProviderMatch | null {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const match = youtube(url) ?? vimeo(url) ?? spotify(url) ?? soundcloud(url) ?? loom(url);
  // A player no client would frame is no player.
  return match && isPlayerUrl(match.player.url) ? match : null;
}

/** Hosts whose oEmbed endpoints a page may point us at through discovery. */
const OEMBED_HOSTS = ['youtube.com', 'vimeo.com', 'open.spotify.com', 'soundcloud.com', 'loom.com'];

export function isAllowedOembed(url: URL): boolean {
  if (url.protocol !== 'https:') return false;
  const h = url.hostname.toLowerCase().replace(/^www\./, '');
  return OEMBED_HOSTS.includes(h);
}
