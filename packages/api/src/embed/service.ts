/**
 * Link previews and the preview image proxy, with their caches. Everything the server fetches here
 * goes through `safeFetch`; nothing a remote page says is trusted beyond plain text fields and an
 * image URL that is itself re-checked when the proxy fetches it.
 */

import { mediaKindForMime, type Embed } from '@dogpark/shared';
import sharp from 'sharp';
import { ApiError } from '../errors.ts';
import { imageQueue } from '../media/process.ts';
import { absoluteUrl, decodeHtml, parsePage, tidy } from './parse.ts';
import { isAllowedOembed, matchProvider, type ProviderMatch } from './providers.ts';
import { BlockedUrl, checkUrl, safeFetch, type FetchGuard } from './ssrf.ts';

const PAGE_MAX_BYTES = 512 * 1024;
const OEMBED_MAX_BYTES = 64 * 1024;
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8_000;
/** Long edge of a proxied preview image. Cards show them at most about 600 CSS pixels wide. */
const PROXY_EDGE = 1200;
const PROXY_MAX_PIXELS = 40_000_000;
const DECODABLE = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif', 'tiff']);

/** A map that forgets its oldest entries past a bound, and any entry past its TTL. */
export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number; weight: number }>();
  private total = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxWeight = Infinity,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) {
      this.delete(key);
      return undefined;
    }
    // Re-insert to mark as recently used.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, ttlMs: number, weight = 1): void {
    if (weight > this.maxWeight) return;
    this.delete(key);
    this.entries.set(key, { value, expires: this.now() + ttlMs, weight });
    this.total += weight;
    while (this.entries.size > this.maxEntries || this.total > this.maxWeight) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.total -= entry.weight;
    this.entries.delete(key);
  }
}

/** A token bucket per person: `capacity` at once, refilled to it over `periodMs`. */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly capacity: number,
    private readonly periodMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  take(key: string): boolean {
    const t = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    bucket.tokens = Math.min(this.capacity, bucket.tokens + ((t - bucket.at) / this.periodMs) * this.capacity);
    bucket.at = t;
    if (bucket.tokens < 1) {
      this.buckets.set(key, bucket);
      return false;
    }
    bucket.tokens -= 1;
    this.buckets.delete(key);
    this.buckets.set(key, bucket);
    // Full buckets carry no information; drop the oldest when the map grows.
    if (this.buckets.size > 10_000) this.buckets.delete(this.buckets.keys().next().value!);
    return true;
  }
}

export interface EmbedderOptions extends FetchGuard {
  now?: () => number;
}

export interface Embedder {
  embedFor(url: string): Promise<Embed | null>;
  proxyImage(url: string): Promise<Uint8Array>;
}

export function createEmbedder(options: EmbedderOptions = {}): Embedder {
  const guard: FetchGuard = { resolve: options.resolve, allow: options.allow };
  const embeds = new TtlCache<Embed | null>(2_000, Infinity, options.now);
  const images = new TtlCache<Uint8Array>(500, 64 * 1024 * 1024, options.now);
  const inFlight = new Map<string, Promise<Embed | null>>();

  async function oembedMeta(endpoint: string): Promise<{ title: string; author: string; thumbnail: string }> {
    const empty = { title: '', author: '', thumbnail: '' };
    try {
      const res = await safeFetch(new URL(endpoint), { ...guard, accept: 'application/json', maxBytes: OEMBED_MAX_BYTES, timeoutMs: FETCH_TIMEOUT_MS });
      if (res.status !== 200 || res.truncated) return empty;
      const json = JSON.parse(new TextDecoder().decode(res.body)) as Record<string, unknown>;
      const text = (key: string) => (typeof json[key] === 'string' ? (json[key] as string) : '');
      // Only plain fields are used; oEmbed `html` is never read.
      return { title: tidy(text('title'), 300), author: tidy(text('author_name'), 100), thumbnail: absoluteUrl(text('thumbnail_url'), res.url) };
    } catch {
      return empty;
    }
  }

  async function providerEmbed(url: URL, provider: ProviderMatch): Promise<Embed> {
    const meta = await oembedMeta(provider.oembed);
    const embed: Embed = { url: url.href, kind: provider.kind, siteName: provider.name, player: provider.player };
    if (meta.title) embed.title = meta.title;
    if (meta.author) embed.description = meta.author;
    if (meta.thumbnail) embed.image = meta.thumbnail;
    return embed;
  }

  async function lookup(url: URL): Promise<Embed | null> {
    const provider = matchProvider(url);
    if (provider) return providerEmbed(url, provider);

    const res = await safeFetch(url, {
      ...guard,
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      maxBytes: PAGE_MAX_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
      // A direct link to media needs only its type; do not download it.
      wantBody: (type) => type.includes('html'),
      // A shortener or redirect may land on a provider; its player needs no fetch of the page.
      stopAt: (next) => matchProvider(next) !== null,
    });
    const landed = matchProvider(res.url);
    if (landed) return providerEmbed(url, landed);
    if (res.status >= 400) return null;

    const type = res.contentType.split(';')[0]!.trim();
    const kind = type ? mediaKindForMime(type) : null;
    const fileName = tidy(decodeURIComponent(res.url.pathname.split('/').pop() ?? ''), 200);
    if (kind === 'image') return { url: url.href, kind: 'link', title: fileName || res.url.hostname, siteName: res.url.hostname, image: res.url.href };
    if (kind === 'video') return { url: url.href, kind: 'video', title: fileName || res.url.hostname, siteName: res.url.hostname };
    if (kind === 'audio') return { url: url.href, kind: 'audio', title: fileName || res.url.hostname, siteName: res.url.hostname };
    if (!type.includes('html')) return null;

    const page = await parsePage(decodeHtml(res.body, res.contentType), res.url);
    const embed: Embed = { url: url.href, kind: 'link', siteName: page.siteName || res.url.hostname.replace(/^www\./, '') };
    if (page.title) embed.title = page.title;
    if (page.description) embed.description = page.description;
    if (page.image) embed.image = page.image;
    // Discovery is honoured only for an allow-listed provider's endpoint, and only for text fields.
    if (page.oembed && isAllowedOembed(new URL(page.oembed)) && (!embed.title || !embed.image)) {
      const meta = await oembedMeta(page.oembed);
      if (!embed.title && meta.title) embed.title = meta.title;
      if (!embed.image && meta.thumbnail) embed.image = meta.thumbnail;
    }
    if (!embed.title && !embed.description && !embed.image) return null;
    return embed;
  }

  return {
    async embedFor(raw) {
      let url: URL;
      try {
        url = checkUrl(raw);
      } catch (error) {
        throw new ApiError('InvalidRequest', (error as Error).message);
      }
      const key = url.href;
      const cached = embeds.get(key);
      if (cached !== undefined) return cached;
      let pending = inFlight.get(key);
      if (!pending) {
        pending = lookup(url)
          .catch((error: unknown) => {
            // Unreachable, refused or malformed sites just get no preview.
            if (error instanceof BlockedUrl) return null;
            throw error;
          })
          .then((embed) => {
            embeds.set(key, embed, embed ? 60 * 60_000 : 10 * 60_000);
            return embed;
          })
          .finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      return pending;
    },

    async proxyImage(raw) {
      let url: URL;
      try {
        url = checkUrl(raw);
      } catch (error) {
        throw new ApiError('InvalidRequest', (error as Error).message);
      }
      const cached = images.get(url.href);
      if (cached) return cached;
      let res;
      try {
        res = await safeFetch(url, {
          ...guard,
          accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9',
          maxBytes: IMAGE_MAX_BYTES,
          timeoutMs: FETCH_TIMEOUT_MS,
          wantBody: (type) => type.startsWith('image/') && !type.startsWith('image/svg'),
        });
      } catch (error) {
        if (error instanceof BlockedUrl) throw new ApiError('Forbidden', 'This image cannot be shown.');
        throw error;
      }
      if (res.status !== 200) throw new ApiError('UpstreamFailure', 'The image could not be loaded.');
      if (!res.contentType.startsWith('image/') || res.contentType.startsWith('image/svg')) {
        throw new ApiError('UnsupportedMedia', 'That link is not an image.');
      }
      if (res.truncated) throw new ApiError('PayloadTooLarge', 'The image is too large to preview.');
      // A small file can hold a very large picture, and a page of previews asks for many at once,
      // so decoding takes its turn with uploads' images instead of all happening together.
      if (!imageQueue.canAccept()) throw new ApiError('RateLimited', 'Lots of link pictures are being prepared right now. Try again in a moment.');
      let out: Uint8Array;
      try {
        out = await imageQueue.run(async () => {
          const input = sharp(res.body, { limitInputPixels: PROXY_MAX_PIXELS, animated: false, failOn: 'error' });
          const meta = await input.metadata();
          // Whatever the header claimed, only decode raster formats (SVG goes through librsvg; refuse it).
          if (!meta.format || !DECODABLE.has(meta.format)) throw new Error('not a raster image');
          // Re-encoding drops metadata and anything that is not pixels.
          return new Uint8Array(
            await input.rotate().resize(PROXY_EDGE, PROXY_EDGE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
          );
        });
      } catch {
        throw new ApiError('UnsupportedMedia', 'That link is not an image that can be shown here.');
      }
      images.set(url.href, out, 60 * 60_000, out.length);
      return out;
    },
  };
}
