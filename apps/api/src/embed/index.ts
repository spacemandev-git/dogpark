/**
 * Link previews (`GET /api/embed`) and the preview image proxy (`GET /api/embed/image`). Both need
 * a signed-in viewer and are rate limited per person. `app.ts` imports `embedRoutes`.
 */

import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps, RoutesPart } from '../context.ts';
import { ApiError, invalid } from '../errors.ts';
import { RateLimiter, createEmbedder, type EmbedderOptions } from './service.ts';

/** Previews are fetched while someone types a post: generous, but not a crawler. */
const EMBED_PER_MINUTE = 30;
/** Images load as a feed scrolls, many per screen. */
const IMAGE_PER_MINUTE = 300;

export function createEmbedRoutes(deps: Deps, auth: AuthMiddleware, options: EmbedderOptions = {}): Hono<AppEnv> {
  const now = options.now ?? deps.now;
  const embedder = createEmbedder({ ...options, now });
  const embedLimit = new RateLimiter(EMBED_PER_MINUTE, 60_000, now);
  const imageLimit = new RateLimiter(IMAGE_PER_MINUTE, 60_000, now);
  const app = new Hono<AppEnv>();
  const limited = () => new ApiError('RateLimited', 'Too many link previews at once. Wait a moment and try again.');

  app.get('/api/embed', auth.requireViewer, async (c) => {
    const url = c.req.query('url');
    if (!url) throw invalid('Give the link to preview.');
    if (!embedLimit.take(c.var.viewer.did)) throw limited();
    return c.json({ embed: await embedder.embedFor(url) });
  });

  app.get('/api/embed/image', auth.requireViewer, async (c) => {
    const url = c.req.query('url');
    if (!url) throw invalid('Give the image to load.');
    if (!imageLimit.take(c.var.viewer.did)) throw limited();
    const bytes = await embedder.proxyImage(url);
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': 'image/webp',
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-site',
      },
    });
  });

  return app;
}

export const embedRoutes: RoutesPart = (deps, auth) => createEmbedRoutes(deps, auth);

export { createEmbedder, type EmbedderOptions };
