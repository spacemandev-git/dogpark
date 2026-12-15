/**
 * Login CSRF: a sign-in finishes only in the browser that started it.
 *
 * Without this, someone could start a sign-in with their own account, stop before the callback,
 * and get another person's browser to open that callback link: that person would then be signed in
 * here as the attacker (and anything they did would land on the attacker's profile).
 *
 * So the platform's /login gives the browser a random token in a short-lived HttpOnly cookie (the
 * `login` cookie, `core/cookie-rules.ts`), and keeps only its SHA-256 inside the OAuth state (sealed
 * in `oauth_states`, with where to go afterwards). The callback reads the state before any code is
 * exchanged and refuses it unless the cookie it came with hashes to the same value.
 *
 * A sign-in started from a community's host also carries that host and the hash of the
 * community's own binding (`handoff`), so the callback can hand the person back there
 * (`core/handoff.ts`). The same token shape and hash serve both.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as v from 'valibot';

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** `new`: signing in to the account just made at /signup, which may still need its email confirmed. */
export type SignInIntent = 'signin' | 'new';

/** What rides along in the OAuth state (the library's `appState`). */
export interface AppState {
	/** SHA-256 (hex) of the browser's binding token. */
	binding: string;
	returnTo: string;
	intent: SignInIntent;
	/**
	 * Only with the social space on: whether this sign-in asked for the social permissions
	 * (`requested`), or asked without them because the server refused them (`refused`). The
	 * callback records which (`identity/access.ts`). Absent with the social space off.
	 */
	social?: 'requested' | 'refused';
	/** Set when the sign-in was for a community: hand the person back to `host` afterwards. */
	handoff?: { host: string; binding: string };
	/** The version of the terms agreed to on /signup, for the account the callback is about to make. */
	terms?: string;
}

const appStateSchema = v.object({
	binding: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
	returnTo: v.pipe(v.string(), v.maxLength(2000)),
	intent: v.picklist(['signin', 'new']),
	social: v.optional(v.picklist(['requested', 'refused'])),
	handoff: v.optional(
		v.object({
			host: v.pipe(v.string(), v.maxLength(260)),
			binding: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))
		})
	),
	terms: v.optional(v.pipe(v.string(), v.maxLength(40)))
});

export function hashBinding(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/** The browser's existing token if it has a sound one (so two tabs can sign in at once), else a new one. */
export function bindingToken(existing: string | undefined): string {
	return existing && TOKEN_SHAPE.test(existing) ? existing : randomBytes(32).toString('base64url');
}

export function encodeAppState(state: AppState): string {
	return JSON.stringify(state);
}

export function decodeAppState(raw: string | null | undefined): AppState | null {
	if (!raw) return null;
	try {
		const parsed = v.safeParse(appStateSchema, JSON.parse(raw));
		return parsed.success ? parsed.output : null;
	} catch {
		return null;
	}
}

/** True only when `cookieValue` is the token whose hash the state carries. */
export function bindingMatches(state: AppState | null, cookieValue: string | undefined): boolean {
	if (!state || !cookieValue || !TOKEN_SHAPE.test(cookieValue)) return false;
	const expected = Buffer.from(state.binding, 'hex');
	const actual = Buffer.from(hashBinding(cookieValue), 'hex');
	return expected.length === actual.length && timingSafeEqual(expected, actual);
}
