/**
 * Sessions. A session token is 32 random bytes handed to the client once; the index keeps only its
 * SHA-256. Web clients hold it in an HttpOnly cookie, mobile clients as a bearer token. Sessions
 * last 30 days from their last use.
 */

import type { AppSessionRow } from '@dogpark/stdb';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Config } from '../config.ts';
import type { Deps } from '../context.ts';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A session is pushed out again at most this often, so busy clients do not write on every request. */
const SLIDE_AFTER_MS = 24 * 60 * 60 * 1000;

export function isSecureOrigin(config: Config): boolean {
  return config.publicUrl.startsWith('https://');
}

/** `__Host-` needs `Secure`, which browsers refuse over plain http in development. */
export function sessionCookieName(config: Config): string {
  return isSecureOrigin(config) ? '__Host-dp_session' : 'dp_session';
}

export function setSessionCookie(c: Context, config: Config, token: string, expiresAt: number, now: number): void {
  setCookie(c, sessionCookieName(config), token, {
    httpOnly: true,
    secure: isSecureOrigin(config),
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.max(0, Math.floor((expiresAt - now) / 1000)),
  });
}

export function clearSessionCookie(c: Context, config: Config): void {
  deleteCookie(c, sessionCookieName(config), { path: '/', secure: isSecureOrigin(config) });
}

/**
 * The cookie that ties a sign-in to the browser that started it. Without it, a callback link made
 * with someone else's account would sign in whoever opened it, as that other person.
 */
export function loginCookieName(config: Config): string {
  return isSecureOrigin(config) ? '__Host-dp_login' : 'dp_login';
}

export function setLoginCookie(c: Context, config: Config, nonce: string, ttlMs: number): void {
  setCookie(c, loginCookieName(config), nonce, {
    httpOnly: true,
    secure: isSecureOrigin(config),
    // Lax, not Strict: the way back from the account server is a navigation from another site.
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(ttlMs / 1000),
  });
}

/** Reads the sign-in cookie and clears it: one sign-in, one use. */
export function takeLoginCookie(c: Context, config: Config): string | undefined {
  const nonce = getCookie(c, loginCookieName(config));
  deleteCookie(c, loginCookieName(config), { path: '/', secure: isSecureOrigin(config) });
  return nonce;
}

export interface Sessions {
  create(did: string, client: 'web' | 'mobile'): Promise<{ token: string; tokenHash: string; expiresAt: number }>;
  /** The live session for a token, pushed out to 30 days from now when due. */
  lookup(token: string): Promise<{ row: AppSessionRow; slid: boolean } | null>;
  end(tokenHash: string): Promise<void>;
  /**
   * Signs a person out of every browser and phone: their sessions, the devices that get their
   * push notifications, and the realtime connections they have open.
   */
  endAll(did: string): Promise<void>;
}

export function createSessions(deps: Pick<Deps, 'index' | 'secrets' | 'now'>): Sessions {
  const { index, secrets, now } = deps;
  return {
    async create(did, client) {
      const token = secrets.randomToken(32);
      const tokenHash = secrets.hash(token);
      const createdAt = now();
      const expiresAt = createdAt + SESSION_TTL_MS;
      await index.putSession({ tokenHash, did, client, createdAt, expiresAt });
      return { token, tokenHash, expiresAt };
    },

    async lookup(token) {
      if (!token || token.length > 256) return null;
      const tokenHash = secrets.hash(token);
      const row = index.getSession(tokenHash);
      if (!row) return null;
      const at = now();
      if (row.expiresAt <= at) {
        await index.deleteSession(tokenHash).catch(() => undefined);
        return null;
      }
      if (row.expiresAt - at < SESSION_TTL_MS - SLIDE_AFTER_MS) {
        const updated = { ...row, expiresAt: at + SESSION_TTL_MS };
        await index.putSession(updated);
        return { row: updated, slid: true };
      }
      return { row, slid: false };
    },

    async end(tokenHash) {
      await index.deleteSession(tokenHash);
    },

    async endAll(did) {
      await index.deleteSessionsOf(did);
      // A session only gets someone a realtime token; the connection it opened does not need it
      // again. So the database is told too, or a device left signed in would keep reading.
      await index.revokeIdentity(did, now());
      for (const device of index.listPushDevices(did)) await index.deletePushDevice(device.id);
    },
  };
}
