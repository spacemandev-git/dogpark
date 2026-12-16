/**
 * Settings derived from the environment, in the shapes the rest of the server wants them.
 * `src/env.ts` validates the raw variables; this turns them into policy.
 */

import { dev } from '$app/env';
import {
	ADMIN_EMAILS,
	FLY_API_URL,
	FLY_APP_NAME,
	FLY_CERTS_TOKEN,
	DEV_AUTH,
	PDS_URL,
	PUBLIC_URL,
	SELF_HOSTED,
	SELF_HOSTED_OPEN_START,
	SITE_ADMIN_DIDS,
	SOCIAL_ENABLED,
	TRUSTED_EMAIL_ISSUERS
} from '$app/env/private';
import { BLUESKY_ISSUER, normalizeOrigin } from './core/signin.ts';
import type { SignInPolicy } from './core/types.ts';

/** Whose word about a confirmed email we take, and who is a site admin. See `core/signin.ts`. */
export const signInPolicy: SignInPolicy = {
	trustedEmailIssuers: (TRUSTED_EMAIL_ISSUERS.length ? TRUSTED_EMAIL_ISSUERS : [PDS_URL, BLUESKY_ISSUER]).map(normalizeOrigin),
	adminEmails: ADMIN_EMAILS,
	adminDids: SITE_ADMIN_DIDS
};

/**
 * /dev/login signs anyone in as any email, so it exists only on a development server that asked
 * for it. A production build never has it, whatever the environment says.
 */
export const devAuthEnabled = dev && DEV_AUTH === '1';

/** The issuer /dev/login pretends to be. Trusted there, so a dev sign-in can become a site admin. */
export const DEV_ISSUER = 'https://dev.invalid';

/**
 * Whether the social space is on. Unset, it is on for a dev server and off in a production build,
 * so turning it on in production is a decision (`SOCIAL_ENABLED=1` in fly.toml).
 */
export const socialEnabled = SOCIAL_ENABLED === '' ? dev : SOCIAL_ENABLED === '1' || SOCIAL_ENABLED === 'true';

/**
 * The largest request body the site's own pages and endpoints accept (an avatar is a phone photo
 * of up to 5 MB plus the multipart envelope). The social space's two upload routes take more.
 */
export const SITE_BODY_LIMIT = 6 * 1024 * 1024;

export const publicUrl = PUBLIC_URL;
/** Empty while building, when there is no PUBLIC_URL yet. */
export const platformUrl = new URL(URL.canParse(PUBLIC_URL) ? PUBLIC_URL : 'http://localhost');
/** The platform's host name, without a port. Community hosts are `<slug>.<platformHost>`. */
export const platformHost = platformUrl.hostname.toLowerCase();
/** https everywhere but a development server on http, where `__Host-` cookies cannot be set. */
export const secureCookies = platformUrl.protocol === 'https:';

/**
 * A server someone runs for their own community: no limits, and site admins may make as many
 * communities as they like. The hosted platform has the limits in `@dogpark/communities`.
 */
export const selfHosted = SELF_HOSTED === '1';

/** Whether anyone signed in may start a community: always on the platform, by setting when self-hosted. */
export const anyoneMayStart = !selfHosted || SELF_HOSTED_OPEN_START === '1';

/** Cloudflare Turnstile: its script and its frame, on /signup. */
const TURNSTILE = 'https://challenges.cloudflare.com';

/** Fly's certificate API for custom domains, when there is a token for it; null turns custom domains off. */
export interface CertificatesConfig {
	token: string;
	app: string;
	apiUrl: string;
}

export const certificatesConfig: CertificatesConfig | null =
	FLY_CERTS_TOKEN && FLY_APP_NAME
		? { token: FLY_CERTS_TOKEN, app: FLY_APP_NAME, apiUrl: (FLY_API_URL || 'https://api.machines.dev').replace(/\/+$/, '') }
		: null;

/** What the platform's own pages may load or post to beyond every page's policy (`csp.ts`). */
export const platformCsp: Readonly<Record<string, readonly string[]>> = {
	'script-src': [TURNSTILE],
	'frame-src': [TURNSTILE],
	// /signup makes the account at our PDS from the browser.
	'connect-src': [new URL(PDS_URL || 'http://localhost').origin],
	// Sign-in posts to this site, which answers with a redirect to the person's own PDS, and
	// "Continue to <community>" with one to the community's host. Browsers hold both to
	// `form-action`. Only a development server, or a local network's PDS, is on plain http.
	'form-action': [
		'https:',
		...(dev ? ['http://*.localhost:*', 'http://127.0.0.1:*', 'http://localhost:*'] : []),
		...(PDS_URL.startsWith('http://') ? [new URL(PDS_URL).origin] : [])
	]
};

/** The origin a host of this deployment answers on: the platform's scheme and port. */
export function originOfHost(host: string): string {
	return `${platformUrl.protocol}//${host}${platformUrl.port ? `:${platformUrl.port}` : ''}`;
}
