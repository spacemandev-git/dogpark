/** Setting, reading and clearing the site's cookies, by the rules in `core/cookie-rules.ts`. */

import type { Cookies } from '@sveltejs/kit';
import { secureCookies } from './config.ts';
import { cookieName, cookieOptions, type CookieName } from './core/cookie-rules.ts';

export function setCookie(cookies: Cookies, name: CookieName, value: string): void {
	cookies.set(cookieName(name, secureCookies), value, cookieOptions(name, secureCookies));
}

export function clearCookie(cookies: Cookies, name: CookieName): void {
	cookies.delete(cookieName(name, secureCookies), cookieOptions(name, secureCookies, true));
}

export function readCookie(cookies: Cookies, name: CookieName): string | undefined {
	return cookies.get(cookieName(name, secureCookies));
}
