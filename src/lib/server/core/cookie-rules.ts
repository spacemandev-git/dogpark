/**
 * The names and attributes of every cookie the site sets (`cookies.ts` applies them).
 *
 * Communities are sibling hosts under one domain, so every cookie is host-only: no `Domain`, and
 * on https the `__Host-` prefix, with which the browser refuses a cookie that has a `Domain`, lacks
 * `Secure` or is off `/`, whoever tries to set it. A development server on plain http cannot set
 * `__Host-` cookies, so there the same cookies go by a plain name. All are HttpOnly and
 * SameSite=Lax: they ride along on a link into the site and on the PDS's redirect back, not on
 * another site's POST. (A sibling community counts as the same *site* to a browser, so Lax does
 * not stop its POSTs: the Origin check in `request-guard.ts` does.)
 */

import { SESSION_TTL_SECONDS } from './sessions.ts';

export type CookieName = 'session' | 'login' | 'handoff';

/** How long the two sign-in binding cookies live: as long as an OAuth state (making an account can take a while). */
export const BINDING_TTL_SECONDS = 60 * 60;

export function cookieName(name: CookieName, secure: boolean): string {
	return secure ? `__Host-dp_${name}` : `dp_${name}`;
}

export function cookieOptions(name: CookieName, secure: boolean, forDelete = false) {
	return {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure,
		...(forDelete ? {} : { maxAge: name === 'session' ? SESSION_TTL_SECONDS : BINDING_TTL_SECONDS })
	};
}
