/**
 * Sign-up as this install is configured (CLAUDE.md, "Signing in"):
 * - `turnstile`: both Turnstile keys and the PDS admin password are set; the form passes
 *   Turnstile and `/signup/code` mints a one-use invite code;
 * - `invite`: no Turnstile keys (a self-hosted install), or `SIGNUP_INVITE_ONLY=1` (what to set when
 *   spam gets through); the person brings an invite code from a site admin (`/admin/invites`);
 * - `closed`: Turnstile keys without the admin password to mint codes with, which is a mistake in
 *   the settings. Sign-up is never open with no check at all.
 */

import { PDS_ADMIN_PASSWORD, PDS_HANDLE_DOMAIN, PDS_URL, SIGNUP_INVITE_ONLY, SIGNUPS_PER_DAY, TURNSTILE_SECRET_KEY, TURNSTILE_SITE_KEY } from '$app/env/private';
import { platformHost } from '../config.ts';
import { operator } from '../operator.ts';
import { pdsAdmin } from '../pds.ts';
import { createRateLimiter, mintSignupCode } from './code.ts';

export type SignupMode = 'turnstile' | 'invite' | 'closed';

const hasKeys = TURNSTILE_SITE_KEY !== '' || TURNSTILE_SECRET_KEY !== '';

export const signupMode: SignupMode = !hasKeys || SIGNUP_INVITE_ONLY === '1'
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
const DAY = 24 * 60 * 60_000;
const daily = {
	// Twenty people can join from one venue's Wi-Fi in a day.
	perAddress: createRateLimiter({ max: 20, windowMs: DAY }),
	total: createRateLimiter({ max: SIGNUPS_PER_DAY, windowMs: DAY })
};

export async function mintCode(bodyText: string, remoteIp: string | null) {
	const result = await mintSignupCode(
		{ pdsUrl: PDS_URL, handleDomain: PDS_HANDLE_DOMAIN, turnstileSecret: TURNSTILE_SECRET_KEY, platformHost, terms: operator?.terms ?? null, pdsAdmin, limiter, daily },
		bodyText,
		remoteIp
	);
	if (!result.ok && result.reason === 'full-today') console.warn('[signup] a daily limit on new accounts was reached (SIGNUPS_PER_DAY, or 20 from one address)');
	return result;
}
