/**
 * Media HTTP routes: `/api/media*` (upload, encrypted upload, info) and `/media/:id` (the bytes).
 *
 * Timeouts: an upload request stays open while the file is processed, which for a large video is
 * minutes (each ffmpeg run is killed after TRANSCODE_TIMEOUT_MS, 20 minutes). Bun's idle timeout
 * is lifted for that one request through `server.timeout(request, 0)`, and `slow-answer.ts` keeps
 * proxies on the way from cutting it; the composition root must also set `maxRequestBodySize` above 500 MB, since Bun's default is 128 MB.
 */

import { Hono, type Context } from 'hono';
import type { MediaRow } from '@dogpark/index';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { ApiError, invalid, notFound } from '../errors.ts';
import { isFederatedSession } from '../federation/home/index.ts';
import { boundaryOf } from './multipart.ts';
import { coreOf, createMediaCore, type MediaCore } from './service.ts';
import { slowAnswer } from './slow-answer.ts';

interface BunServerLike {
  timeout?: (request: Request, seconds: number) => void;
}

/**
 * Lifts Bun's idle timeout (255 s at most) for one long request, so a video that transcodes for
 * longer is not cut off. `c.env` is the Bun server itself, or `{ server }` as `src/index.ts`
 * passes it. A no-op when not served by Bun (tests call `app.request`).
 */
function keepAlive(c: Context<AppEnv>): void {
  try {
    const env = c.env as (BunServerLike & { server?: BunServerLike }) | undefined;
    const server = typeof env?.timeout === 'function' ? env : env?.server;
    server?.timeout?.call(server, c.req.raw, 0);
  } catch {
    // Not running under Bun.serve.
  }
}

/** The types the browser may render. Everything else is a download, and nothing is ever HTML or SVG inline. */
const INLINE = /^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm)|audio\/(mpeg|mp4|aac|ogg|wav|webm))$/;

export function createMediaRoutes(deps: Deps, auth: AuthMiddleware, core: MediaCore = coreOf(deps.media) ?? createMediaCore(deps)): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.post('/api/media', auth.requireOnboarded, async (c) => {
    const boundary = boundaryOf(c.req.header('content-type') ?? '');
    if (!boundary) throw invalid('Send the file as a multipart form.');
    const declared = Number(c.req.header('content-length') ?? '');
    if (Number.isFinite(declared) && declared > core.limits.hard + 64 * 1024) {
      throw new ApiError('PayloadTooLarge', `Files over ${Math.round(core.limits.hard / 1024 / 1024)} MB cannot be uploaded.`);
    }
    const body = c.req.raw.body;
    if (!body) throw invalid('Choose a file to upload.');
    keepAlive(c);
    const received = Promise.withResolvers<void>();
    // A member of another deployment (a session the federation home made) uploads only to groups here.
    // On a community's own domain, files for the person's profile, which shows everywhere, are not taken (own-domain.ts).
    const options = { profile: !isFederatedSession(c.var.viewer.sessionId) && !c.env?.community?.ownDomain };
    return slowAnswer(core.upload(c.var.viewer.did, body, boundary, received.resolve, options), received.promise);
  });

  app.post('/api/media/encrypted', auth.requireOnboarded, async (c) => {
    const declared = Number(c.req.header('content-length') ?? '');
    if (Number.isFinite(declared) && declared > core.limits.encrypted) {
      throw new ApiError('PayloadTooLarge', 'Files over 25 MB cannot be sent in an encrypted chat, because the server cannot compress what it cannot read.');
    }
    const body = c.req.raw.body;
    if (!body) throw invalid('The file is empty.');
    keepAlive(c);
    const result = await core.uploadEncrypted(c.var.viewer.did, c.req.query('chatId') ?? '', c.req.query('kind') ?? '', body);
    return c.json(result);
  });

  app.get('/api/media/:id', auth.requireViewer, async (c) => {
    const row = core.deps.index.getMedia(c.req.param('id'));
    if (!row || !(await core.canRead(row, c.var.viewer.did))) throw notFound('That file');
    return c.json(core.info(row));
  });

  // Only encrypted chat attachments, and only by whoever uploaded them: nothing on the server
  // says which message carries one, so the uploader's own client is the only judge of that.
  // Uploads to groups and profiles are named by records, and go when those do.
  app.delete('/api/media/:id', auth.requireOnboarded, async (c) => {
    const row = core.deps.index.getMedia(c.req.param('id'));
    if (!row || row.ownerDid !== c.var.viewer.did || row.scopeKind !== 'chat' || !row.encrypted) throw notFound('That file');
    await core.service.remove([row.id]);
    return c.json({ ok: true as const });
  });

  /**
   * The caller's DID from the session (the site's cookie, which `<img>` and `<video>` send on
   * their own). Answers a Response when the auth middleware refused the request.
   */
  async function callerOf(c: Context<AppEnv>): Promise<string | Response> {
    let did: string | null = null;
    const refused = await auth.requireViewer(c, async () => {
      did = c.var.viewer.did;
    });
    if (did) return did;
    return refused ?? new Response(null, { status: 401 });
  }

  const serve = (thumb: boolean) => async (c: Context<AppEnv>) => {
    const row = core.deps.index.getMedia(c.req.param('id') ?? '');
    // The one way to a file without signing in: an event's share link, for that event's banner.
    const shared = row !== undefined && core.sharedBanner(row, c.req.query('share') ?? '');
    if (!shared) {
      const caller = await callerOf(c);
      if (caller instanceof Response) return caller;
      if (!row || !(await core.canRead(row, caller))) throw notFound('That file');
    }
    if (!row || row.status !== 'ready') throw notFound('That file');
    const key = thumb ? row.thumbKey : row.storageKey;
    if (!key) throw notFound('That file');
    const object = await core.storage.open(key);
    if (!object) throw notFound('That file');
    const response = respondWithObject(c.req.raw, row, thumb, object, core.deps.secrets.hash(key));
    const traffic = deps.traffic;
    return traffic ? countSent(response, (bytes) => traffic.sent(row, bytes)) : response;
  };

  app.get('/media/:id', serve(false));
  app.get('/media/:id/thumb', serve(true));
  return app;
}

/** Builds the byte response: strong ETag, conditional GET, a single Range, and safe headers. */
export function respondWithObject(
  request: Request,
  row: MediaRow,
  thumb: boolean,
  object: { size: number; stream(start: number, end: number): ReadableStream<Uint8Array> },
  keyHash: string,
): Response {
  const mime = row.encrypted ? 'application/octet-stream' : thumb ? 'image/webp' : row.mime;
  // Content at a key never changes (a new upload gets a new key), so these tags are strong.
  const etag = thumb || !row.sha256 ? `"k${keyHash.slice(0, 40)}"` : `"${row.sha256}"`;
  const headers = new Headers({
    'Content-Type': mime,
    ETag: etag,
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-site',
    'Accept-Ranges': 'bytes',
  });
  const inline = !row.encrypted && INLINE.test(mime);
  headers.set('Content-Disposition', inline ? 'inline' : contentDisposition(row.name || 'file'));

  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
    headers.delete('Content-Disposition');
    return new Response(null, { status: 304, headers });
  }

  const size = object.size;
  const rangeHeader = request.headers.get('range');
  const ifRange = request.headers.get('if-range');
  if (rangeHeader && (!ifRange || ifRange === etag)) {
    const range = parseRange(rangeHeader, size);
    if (range === 'unsatisfiable') {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      headers.set('Content-Length', String(range.end - range.start + 1));
      const body = request.method === 'HEAD' ? null : object.stream(range.start, range.end + 1);
      return new Response(body, { status: 206, headers });
    }
  }
  headers.set('Content-Length', String(size));
  return new Response(request.method === 'HEAD' ? null : object.stream(0, size), { status: 200, headers });
}

/**
 * The same response, with its body counted as it is read: what was sent, so a range counts its
 * part and a cancelled download what it got. Pulls one chunk at a time as the client takes them,
 * so the count follows the client, not a buffer. Reports once, at the end or the cancel.
 */
export function countSent(response: Response, report: (bytes: number) => void): Response {
  const source = response.body;
  if (!source) return response;
  const reader = source.getReader();
  let sent = 0;
  let reported = false;
  const finish = () => {
    if (reported) return;
    reported = true;
    try {
      report(sent);
    } catch {
      // Counting never breaks a download.
    }
  };
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            finish();
            controller.close();
            return;
          }
          sent += value.byteLength;
          controller.enqueue(value);
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { status: response.status, headers: response.headers });
}

/**
 * One `bytes=` range, inclusive. Null means "serve the whole thing" (no range, a malformed header,
 * or several ranges, which RFC 9110 lets a server ignore).
 */
export function parseRange(header: string, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, a, b] = match;
  if (!a && !b) return null;
  if (!a) {
    const suffix = Number(b);
    if (suffix === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  if (start >= size) return 'unsatisfiable';
  const end = b ? Math.min(Number(b), size - 1) : size - 1;
  if (end < start) return null;
  return { start, end };
}

function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
