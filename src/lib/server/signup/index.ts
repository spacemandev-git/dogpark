/**
 * Sign-up as this install is configured (CLAUDE.md, "Signing in"):
 * - `turnstile`: both Turnstile keys and the PDS admin password are set; the form passes
 *   Turnstile and `/signup/code` mints a one-use invite code;
 * - `invite`: no Turnstile keys (a self-hosted install); the person brings an invite code;
 * - `closed`: Turnstile keys without the admin password to mint codes with, which is a mistake in
 *   the settings. Sign-up is never open with no check at all.
 */

import { PDS_ADMIN_PASSWORD, PDS_HANDLE_DOMAIN, PDS_URL, TURNSTILE_SECRET_KEY, TURNSTILE_SITE_KEY } from '$app/env/private';
import { platformHost } from '../config.ts';
import { operator } from '../operator.ts';
import { pdsAdmin } from '../pds.ts';
import { createRateLimiter, mintSignupCode } from './code.ts';

export type SignupMode = 'turnstile' | 'invite' | 'closed';

const hasKeys = TURNSTILE_SITE_KEY !== '' || TURNSTILE_SECRET_KEY !== '';

export const signupMode: SignupMode = !hasKeys
	? 'invite'
	: TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY && PDS_ADMIN_PASSWORD
		? 'turnstile'
		: 'closed';

if (signupMode === 'closed') {
	console.error('[signup] closed: Turnstile needs TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY and PDS_ADMIN_PASSWORD together');
}

export const turnstileSiteKey = TURNSTILE_SITE_KEY;
export const handleDomain = PDS_HANDLE_DOMAIN;
/** Where the browser makes the account: our PDS answers CORS for createAccount. */
export const pdsUrl = PDS_URL;

// Ten tries in ten minutes per address: a person who mistypes gets several, a script does not.
const limiter = createRateLimiter({ max: 10, windowMs: 10 * 60_000 });

export function mintCode(bodyText: string, remoteIp: string | null) {
	return mintSignupCode(
		{ pdsUrl: PDS_URL, handleDomain: PDS_HANDLE_DOMAIN, turnstileSecret: TURNSTILE_SECRET_KEY, platformHost, terms: operator?.terms ?? null, pdsAdmin, limiter },
		bodyText,
		remoteIp
	);
}
