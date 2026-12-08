/**
 * Sign-in. `GET /auth/login` sends the browser to the person's PDS (or Dog Park's, to sign up);
 * `GET /auth/callback` finishes, makes the user row and a session, then either sets the cookie
 * (web) or hands the app a one-time code through `dogpark://auth` (mobile), which
 * `POST /api/auth/exchange` trades for a bearer token. OAuth state and one-time codes are sealed
 * into `kv_secret` with an expiry and deleted when used.
 *
 * A sign-in finishes only where it started. The browser that opens `/auth/login` gets a cookie the
 * callback must bring back, so a callback link made with another account signs nobody in. A phone
 * app also sends the SHA-256 of a secret it keeps (`challenge`) and must show the secret itself
 * to exchange the code, because any app on the phone can register for `dogpark://` and see it.
 */

import { isDid, isHandle, normalizeHandle } from '@dogpark/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { ApiError, invalid, notFound } from '../errors.ts';
import { clientIp, type RateLimiter } from '../http/rate-limit.ts';
import { readJson, readQuery } from '../http/validate.ts';
import { clearSessionCookie, setLoginCookie, setSessionCookie, takeLoginCookie, type Sessions } from './sessions.ts';

const STATE_TTL_MS = 15 * 60 * 1000;
const CODE_TTL_MS = 2 * 60 * 1000;
export const MOBILE_REDIRECT = 'dogpark://auth';

interface LoginState {
  client: 'web' | 'mobile';
  returnTo: string;
  /** SHA-256 of the nonce in the sign-in cookie of the browser that started. */
  browser: string;
  /** Mobile: SHA-256 of the app's secret, which the code exchange must present. */
  challenge?: string;
}

/** What a mobile sign-in code stands for. */
interface AuthCode {
  did: string;
  challenge: string;
}

const CHALLENGE = /^[0-9a-f]{64}$/;

/** A same-origin path to land on after sign-in. Anything else becomes `/`. */
export function safeReturnTo(value: string | undefined): string {
  if (!value || value.length > 512) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f\\]/.test(value)) return '/';
  return value;
}

/** A display name to start with: the first label of the handle. */
export function defaultDisplayName(handle: string): string {
  return (handle.split('.')[0] ?? handle).slice(0, 64);
}

/** Creates the user rows on first sign-in, and keeps the handle current on later ones. */
export async function upsertUser(deps: Pick<Deps, 'index' | 'now'>, did: string, handle: string): Promise<void> {
  const { index } = deps;
  const at = deps.now();
  const existing = index.getUser(did);
  if (!existing) {
    await index.putUser({ did, handle, displayName: defaultDisplayName(handle), avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: at, updatedAt: at });
  } else if (existing.handle !== handle) {
    await index.putUser({ ...existing, handle, updatedAt: at });
  }
  if (!index.getUserPrivate(did)) {
    await index.putUserPrivate({ did, zip: '', zipUpdatedAt: 0, onboarded: false, keyBackup: '', location: '' });
  }
}

export function authRoutes(deps: Deps, auth: AuthMiddleware, sessions: Sessions, signInLimiter: RateLimiter): Hono<AppEnv> {
  const { index, secrets, gateway, config, log, now } = deps;
  const app = new Hono<AppEnv>();

  const limitByIp = (c: Context) => signInLimiter.check(clientIp(c));

  const failRedirect = (c: Context, client: 'web' | 'mobile', message: string) => {
    if (client === 'mobile') return c.redirect(`${MOBILE_REDIRECT}?error=${encodeURIComponent(message)}`, 302);
    return c.redirect(`/?authError=${encodeURIComponent(message)}`, 302);
  };

  app.get('/auth/login', async (c) => {
    limitByIp(c);
    const query = readQuery(c);
    const client = query.optOneOf('client', ['web', 'mobile'] as const) ?? 'web';
    const mode = query.optOneOf('mode', ['signin', 'signup'] as const) ?? 'signin';
    // A handle or a DID. Without one, sign-in starts at Dog Park's own PDS.
    const rawHandle = query.optString('identifier', { max: 253 });
    let identifier: string | undefined;
    if (rawHandle) {
      const handle = normalizeHandle(rawHandle);
      if (!isHandle(handle) && !isDid(handle)) return failRedirect(c, client, 'Enter a handle like alice.bsky.social.');
      identifier = handle;
    }
    const challenge = query.optString('challenge', { max: 64 });
    if (client === 'mobile' && !(challenge && CHALLENGE.test(challenge))) {
      return failRedirect(c, client, 'This version of Dog Park cannot sign in. Update the app and try again.');
    }
    const state = secrets.randomToken(24);
    const nonce = secrets.randomToken(24);
    const value: LoginState = {
      client,
      returnTo: safeReturnTo(query.optString('returnTo', { max: 512 })),
      browser: secrets.hash(nonce),
      ...(client === 'mobile' && challenge ? { challenge } : {}),
    };
    await index.putSecret({ key: `oauth-state:${secrets.hash(state)}`, value: await secrets.seal('oauth-state', JSON.stringify(value)), expiresAt: now() + STATE_TTL_MS });
    try {
      const url = await gateway.authorizeUrl({ ...(identifier ? { identifier } : {}), mode, state });
      setLoginCookie(c, config, nonce, STATE_TTL_MS);
      return c.redirect(url, 302);
    } catch (error) {
      log.warn('sign-in could not start', { error });
      const message = error instanceof ApiError && error.status < 500 ? error.message : 'We could not reach your account server. Check your handle and try again.';
      return failRedirect(c, client, message);
    }
  });

  app.get('/auth/callback', async (c) => {
    limitByIp(c);
    const params = new URL(c.req.url).searchParams;
    const nonce = takeLoginCookie(c, config);
    let account;
    try {
      account = await gateway.completeAuthorization(params);
    } catch (error) {
      log.warn('sign-in did not complete', { error });
      return failRedirect(c, 'web', 'Sign-in did not finish. Please try again.');
    }
    const key = `oauth-state:${secrets.hash(account.state)}`;
    const stored = index.getSecret(key);
    await index.deleteSecret(key).catch(() => undefined);
    const opened = stored && stored.expiresAt > now() ? await secrets.open('oauth-state', stored.value) : null;
    if (!opened) return failRedirect(c, 'web', 'Sign-in took too long. Please try again.');
    const state = JSON.parse(opened) as LoginState;
    // Checked before anything is made for the account: this browser must be the one that started.
    if (!nonce || secrets.hash(nonce) !== state.browser) {
      log.warn('sign-in finished in another browser', { client: state.client });
      return failRedirect(c, state.client, 'Sign-in has to finish in the browser it started in. Please try again.');
    }

    await upsertUser(deps, account.did, account.handle);
    if (state.client === 'mobile') {
      const code = secrets.randomToken(32);
      const record: AuthCode = { did: account.did, challenge: state.challenge ?? '' };
      await index.putSecret({
        key: `auth-code:${secrets.hash(code)}`,
        value: await secrets.seal('auth-code', JSON.stringify(record)),
        expiresAt: now() + CODE_TTL_MS,
      });
      return c.redirect(`${MOBILE_REDIRECT}?code=${encodeURIComponent(code)}`, 302);
    }
    const session = await sessions.create(account.did, 'web');
    setSessionCookie(c, config, session.token, session.expiresAt, now());
    log.info('signed in', { did: account.did, client: 'web' });
    return c.redirect(state.returnTo, 302);
  });

  app.post('/api/auth/exchange', async (c) => {
    limitByIp(c);
    const body = await readJson(c);
    const code = body.string('code', { max: 128 });
    const verifier = body.string('verifier', { max: 128 });
    const key = `auth-code:${secrets.hash(code)}`;
    const stored = index.getSecret(key);
    if (!stored) throw new ApiError('AuthRequired', 'That sign-in code is not valid. Sign in again.');
    // One use only, whether or not it is still fresh.
    await index.deleteSecret(key);
    const opened = stored.expiresAt > now() ? await secrets.open('auth-code', stored.value) : null;
    if (!opened) throw new ApiError('AuthRequired', 'That sign-in code has expired. Sign in again.');
    const { did, challenge } = JSON.parse(opened) as AuthCode;
    // The code came through a link any app on the phone may have seen; the secret did not.
    if (!challenge || secrets.hash(verifier) !== challenge) throw new ApiError('AuthRequired', 'That sign-in code is not valid. Sign in again.');
    if (!index.getUser(did)) throw new ApiError('AuthRequired', 'That sign-in code is not valid. Sign in again.');
    const session = await sessions.create(did, 'mobile');
    log.info('signed in', { did, client: 'mobile' });
    return c.json({ sessionToken: session.token, expiresAt: session.expiresAt });
  });

  app.post('/api/auth/logout', auth.requireViewer, async (c) => {
    await sessions.end(c.var.viewer.sessionHash);
    clearSessionCookie(c, config);
    return c.json({ ok: true as const });
  });

  app.post('/api/auth/logout-all', auth.requireViewer, async (c) => {
    await sessions.endAll(c.var.viewer.did);
    clearSessionCookie(c, config);
    log.info('signed out everywhere', { did: c.var.viewer.did });
    return c.json({ ok: true as const });
  });

  app.post('/api/auth/dev-login', async (c) => {
    if (!config.devAuth) throw notFound('That page');
    limitByIp(c);
    const body = await readJson(c);
    let handle = normalizeHandle(body.string('handle', { max: 200 }));
    if (!handle.includes('.')) handle = `${handle}.test`;
    if (!isHandle(handle)) throw invalid('Use letters, digits and dashes for a development handle, like "alice".');
    // Through the gateway, as a real sign-in would go: with DEV_AUTH it is the memory gateway,
    // whose authorize URL already carries everything `completeAuthorization` needs.
    const url = await gateway.authorizeUrl({ identifier: handle, mode: 'signin', state: secrets.randomToken(16) });
    const account = await gateway.completeAuthorization(new URL(url).searchParams);
    await upsertUser(deps, account.did, account.handle);
    const client = c.req.header('origin') ? 'web' : 'mobile';
    const session = await sessions.create(account.did, client);
    if (client === 'web') setSessionCookie(c, config, session.token, session.expiresAt, now());
    return c.json({ sessionToken: session.token, expiresAt: session.expiresAt });
  });

  return app;
}
