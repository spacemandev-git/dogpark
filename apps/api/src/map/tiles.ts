/**
 * Map tiles for the group area picker, at `/map/tiles/:z/:x/:y.png`. Clients never call the tile
 * provider themselves: its address would then learn every viewer's IP and what part of the map
 * they looked at, and a web page would need it allowed as an image source. The API fetches each
 * tile once from the configured provider (`MAP_TILE_URL`), keeps a bounded in-memory copy, and
 * serves it to signed-in people the way `/media/*` serves files (session cookie or `?t=` token).
 *
 * The provider is configured, not chosen by a person, so it is called with plain `fetch` rather
 * than `guardedFetch`. OpenStreetMap's tile policy asks for a User-Agent naming the application;
 * it names Dog Park and its public address and nothing about the viewer.
 */

import { Hono, type Context } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { ApiError, notFound, upstream } from '../errors.ts';
import { RateLimiter, type RateRule } from '../http/rate-limit.ts';
import { readResponseBytesCapped } from '../http/streams.ts';

/** The template `MeResponse.map.tileUrl` hands clients, relative to the API's origin. */
export const MAP_TILE_PATH = '/map/tiles/{z}/{x}/{y}.png';
export const MAP_MAX_ZOOM = 19;

const TILE_MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
/** Tiles fetched from the provider per person; a cached tile costs the provider nothing and is not counted. */
const DEFAULT_MISS_LIMIT: RateRule = { limit: 300, windowMs: 60_000 };

export interface MapTileOptions {
  /** The provider is reached through this. Tests pass a fake; nothing in a test touches the network. */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  cacheMaxBytes?: number;
  missLimit?: RateRule;
}

/** A tile coordinate in range for its zoom, or null. */
export function tileCoordinate(z: string, x: string, file: string): { z: number; x: number; y: number } | null {
  const match = /^(\d{1,7})\.png$/.exec(file);
  if (!match || !/^\d{1,2}$/.test(z) || !/^\d{1,7}$/.test(x)) return null;
  const zoom = Number(z);
  const col = Number(x);
  const row = Number(match[1]);
  if (zoom > MAP_MAX_ZOOM) return null;
  const size = 2 ** zoom;
  return col < size && row < size ? { z: zoom, x: col, y: row } : null;
}

/** Least recently used first: a `Map` iterates in insertion order, and a hit is re-inserted. */
class TileCache {
  private readonly tiles = new Map<string, Uint8Array<ArrayBuffer>>();
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  get(key: string): Uint8Array<ArrayBuffer> | undefined {
    const tile = this.tiles.get(key);
    if (tile) {
      this.tiles.delete(key);
      this.tiles.set(key, tile);
    }
    return tile;
  }

  set(key: string, tile: Uint8Array<ArrayBuffer>): void {
    if (tile.byteLength > this.maxBytes) return;
    const old = this.tiles.get(key);
    if (old) {
      this.bytes -= old.byteLength;
      this.tiles.delete(key);
    }
    this.tiles.set(key, tile);
    this.bytes += tile.byteLength;
    for (const [oldest, value] of this.tiles) {
      if (this.bytes <= this.maxBytes) break;
      this.tiles.delete(oldest);
      this.bytes -= value.byteLength;
    }
  }
}

export function mapTileRoutes(deps: Pick<Deps, 'config' | 'media' | 'log' | 'now'>, auth: AuthMiddleware, options: MapTileOptions = {}): Hono<AppEnv> {
  const { config, media, log } = deps;
  const fetchTile = options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
  const cache = new TileCache(options.cacheMaxBytes ?? CACHE_MAX_BYTES);
  const misses = new RateLimiter(options.missLimit ?? DEFAULT_MISS_LIMIT, deps.now);
  // A map opening asks for the same tiles from many people at once; one fetch serves them all.
  const inFlight = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  const userAgent = `DogPark/1.0 (+${config.publicUrl})`;
  const app = new Hono<AppEnv>();

  /** The caller's DID from the `?t=` media token, or else from the session; a Response when refused. */
  async function callerOf(c: Context<AppEnv>): Promise<string | Response> {
    const token = c.req.query('t');
    if (token) {
      const did = media.didFromToken(token);
      if (!did) throw new ApiError('AuthRequired', 'This link has expired. Reload to see the map.');
      return did;
    }
    let did: string | null = null;
    const refused = await auth.requireViewer(c, async () => {
      did = c.var.viewer.did;
    });
    if (did) return did;
    return refused ?? new Response(null, { status: 401 });
  }

  async function download(tile: { z: number; x: number; y: number }): Promise<Uint8Array<ArrayBuffer>> {
    const url = config.map.tileUrl.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y));
    let response: Response;
    try {
      response = await fetchTile(url, {
        headers: { 'User-Agent': userAgent, Accept: 'image/png,image/*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      throw upstream('The map could not be loaded. Try again in a moment.', error);
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      throw notFound('That part of the map');
    }
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !type.startsWith('image/png')) {
      await response.body?.cancel().catch(() => undefined);
      log.warn('map tile refused by provider', { status: response.status, type });
      throw upstream('The map could not be loaded. Try again in a moment.');
    }
    const bytes = await readResponseBytesCapped(response, TILE_MAX_BYTES).catch((error: unknown) => {
      throw upstream('The map could not be loaded. Try again in a moment.', error);
    });
    if (!bytes || bytes.byteLength === 0) throw upstream('The map could not be loaded. Try again in a moment.');
    return bytes;
  }

  app.get('/map/tiles/:z/:x/:file', async (c) => {
    const caller = await callerOf(c);
    if (caller instanceof Response) return caller;
    const tile = tileCoordinate(c.req.param('z'), c.req.param('x'), c.req.param('file'));
    if (!tile) throw notFound('That part of the map');
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    let bytes = cache.get(key);
    if (!bytes) {
      let pending = inFlight.get(key);
      if (!pending) {
        misses.check(caller);
        pending = download(tile).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      bytes = await pending;
      cache.set(key, bytes);
    }
    return new Response(bytes, {
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(bytes.byteLength),
        // Private: the response needs a session, so no shared cache may keep it.
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-site',
      },
    });
  });

  return app;
}
