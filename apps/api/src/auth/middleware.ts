/**
 * `AuthMiddleware`: finds the session from `Authorization: Bearer` or the session cookie and sets
 * `c.var.viewer`. Also home of the cookie Origin check, which runs on every request so that the
 * colleagues' route parts get it too.
 */

import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Config } from '../config.ts';
import type { AppEnv, AuthMiddleware, Deps, Viewer } from '../context.ts';
import { ApiError } from '../errors.ts';
import type { RateLimiter } from '../http/rate-limit.ts';
import { sessionCookieName, setSessionCookie, type Sessions } from './sessions.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1]! : null;
}

/** Origins allowed to make credentialed, state-changing requests. */
export function allowedOrigins(config: Config): Set<string> {
  return new Set([config.publicUrl, ...config.corsOrigins]);
}

/**
 * A state-changing request authenticated by the session cookie must carry an `Origin` we serve or
 * trust. SameSite=Lax already blocks most cross-site posts; this closes the rest (and same-site
 * subdomains). Bearer-token requests are exempt: a browser never attaches those by itself.
 */
export function originGuard(config: Config): MiddlewareHandler {
  const allowed = allowedOrigins(config);
  const cookieName = sessionCookieName(config);
  return async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method) && !bearerToken(c.req.header('authorization')) && getCookie(c, cookieName)) {
      const origin = c.req.header('origin');
      if (!origin || !allowed.has(origin)) {
        throw new ApiError('Forbidden', 'This request came from a page Dog Park does not trust. Reload Dog Park and try again.');
      }
    }
    await next();
  };
}

export function createAuthMiddleware(
  deps: Pick<Deps, 'config' | 'index' | 'now'>,
  sessions: Sessions,
  writeLimiter: RateLimiter,
): AuthMiddleware {
  const cookieName = sessionCookieName(deps.config);

  const resolve = async (c: Parameters<MiddlewareHandler<AppEnv>>[0]): Promise<Viewer> => {
    const bearer = bearerToken(c.req.header('authorization'));
    const token = bearer ?? getCookie(c, cookieName) ?? null;
    if (!token) throw new ApiError('AuthRequired', 'Sign in to continue.');
    const found = await sessions.lookup(token);
    if (!found) throw new ApiError('AuthRequired', 'Your session has ended. Sign in again.');
    const { row, slid } = found;
    const user = deps.index.getUser(row.did);
    if (!user) throw new ApiError('AuthRequired', 'Your session has ended. Sign in again.');
    if (slid && !bearer) setSessionCookie(c, deps.config, token, row.expiresAt, deps.now());
    if (!SAFE_METHODS.has(c.req.method)) writeLimiter.check(row.did);
    return {
      did: row.did,
      handle: user.handle,
      onboarded: deps.index.getUserPrivate(row.did)?.onboarded ?? false,
      client: row.client === 'mobile' ? 'mobile' : 'web',
      sessionHash: row.tokenHash,
    };
  };

  return {
    requireViewer: async (c, next) => {
      c.set('viewer', await resolve(c));
      await next();
    },
    requireOnboarded: async (c, next) => {
      const viewer = await resolve(c);
      if (!viewer.onboarded) throw new ApiError('NotOnboarded', 'Finish setting up your profile first.');
      c.set('viewer', viewer);
      await next();
    },
    optionalViewer: async (c, next) => {
      try {
        c.set('viewer', await resolve(c));
      } catch (error) {
        // No session, or one that has ended: a visitor. Anything else is a real failure.
        if (!(error instanceof ApiError) || error.code !== 'AuthRequired') throw error;
      }
      await next();
    },
  };
}
