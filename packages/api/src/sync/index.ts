/**
 * Keeping the index in step with atproto: the reconciler, and the endpoints the group host calls
 * when a space we registered for changes (`com.atproto.space.confirmRegistration` and
 * `com.atproto.space.notifySpaceUpdate`).
 */

import { parseSpaceUri, type SpaceRef } from '@dogpark/shared';
import { Hono } from 'hono';
import type { AppEnv, Deps, Reconciler } from '../context.ts';
import { clientIp, RateLimiter } from '../http/rate-limit.ts';
import { readTextCapped } from '../http/streams.ts';

export { createReconciler } from './reconciler.ts';
export { blockedAuthors } from './blocks.ts';

/** Same purpose as the live gateway's notify registrations: a token is valid for one space only. */
const NOTIFY_PURPOSE = 'space-notify';
const MAX_BODY_BYTES = 64 * 1024;
/**
 * Anyone can call these endpoints, and a caller is only known to be the group host once its token
 * has been checked. The limit is far above what one group host sends and far below a flood.
 */
const NOTICES_PER_MINUTE = 1200;

type Body = Record<string, unknown>;

async function readBody(req: Request): Promise<Body | null> {
  const text = await readTextCapped(req, MAX_BODY_BYTES).catch(() => null);
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Body) : null;
  } catch {
    return null;
  }
}

/** The space a request names, when its token is the one we registered for it. */
function authenticatedSpace(deps: Deps, body: Body): SpaceRef | null {
  const { space, token } = body;
  if (typeof space !== 'string' || typeof token !== 'string' || token.length > 512 || space.length > 2048) return null;
  const ref = parseSpaceUri(space);
  if (!ref || 'rkey' in ref) return null;
  return deps.secrets.verify(NOTIFY_PURPOSE, space, token) ? { authority: ref.authority, type: ref.type, skey: ref.skey } : null;
}

const refuse = (message: string) => ({ error: 'InvalidRequest', message });

export function syncRoutes(deps: Deps, reconciler: Reconciler): Hono<AppEnv> {
  const { log } = deps;
  const app = new Hono<AppEnv>();
  const limiter = new RateLimiter({ limit: NOTICES_PER_MINUTE, windowMs: 60_000 }, deps.now);
  app.use('/xrpc/*', async (c, next) => {
    limiter.check(clientIp(c));
    await next();
  });

  app.post('/xrpc/com.atproto.space.confirmRegistration', async (c) => {
    const body = await readBody(c.req.raw);
    const space = body && authenticatedSpace(deps, body);
    const challenge = body?.challenge;
    if (!space || typeof challenge !== 'string' || challenge.length > 512) {
      return c.json(refuse('That registration is not one this app asked for.'), 400);
    }
    return c.json({ challenge });
  });

  app.post('/xrpc/com.atproto.space.notifySpaceUpdate', async (c) => {
    const body = await readBody(c.req.raw);
    const space = body && authenticatedSpace(deps, body);
    // A refusal tells the host to drop the registration, which is right for one we never made.
    if (!body || !space) return c.json(refuse('That notification is not for a registration this app made.'), 400);
    const update = body.update && typeof body.update === 'object' ? (body.update as Body) : {};
    const kind = typeof update.$type === 'string' ? update.$type : '';
    // Answer at once; the host sends each notice once, and the work can take a while.
    // A lapsed registration's notice comes in place of a change, so the space is read as well.
    const rev = typeof update.spaceRev === 'string' && update.spaceRev.length <= 64 ? update.spaceRev : undefined;
    const work = kind.endsWith('#registrationExpired')
      ? Promise.all([deps.gateway.watchSpace(space), reconciler.reconcileSpace(space)])
      : kind.endsWith('#spaceDeleted')
        ? reconciler.reconcileGroup(space.authority)
        : reconciler.reconcileSpace(space, rev);
    work.catch((e: unknown) => log.warn('notified reconcile failed', { kind, error: e instanceof Error ? e.message : String(e) }));
    return c.json({});
  });

  return app;
}
