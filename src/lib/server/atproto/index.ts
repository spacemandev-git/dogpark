/**
 * The app's OAuth clients, built from the environment on first use: sign-in's (`getOAuth`) and,
 * over the same stored sessions, the social space's with a larger fetch budget (`getSocialOAuth`).
 * Routes import from here; scripts and tests build their own with `createAppOAuth` (`client.ts`).
 */

import { dev } from '$app/env';
import { APP_SECRET, OAUTH_PRIVATE_JWK, PDS_URL, PLC_URL, PUBLIC_URL } from '$app/env/private';
import { socialEnabled } from '../config.ts';
import { sql } from '../db/index.ts';
import { createAppOAuth, SOCIAL_FETCH_BUDGET, type AppOAuth, type OAuthSettings } from './client.ts';
import { parseClientKeys, type ClientKeys } from './keys.ts';
import { clientMetadataFor, clientModeFor, loopbackOrigin } from './metadata.ts';

function settings(): OAuthSettings {
	return {
		publicUrl: PUBLIC_URL,
		appSecret: APP_SECRET,
		privateJwk: OAUTH_PRIVATE_JWK,
		pdsUrl: PDS_URL,
		plcUrl: PLC_URL,
		production: !dev,
		social: socialEnabled
	};
}

let oauth: Promise<AppOAuth> | undefined;

export function getOAuth(): Promise<AppOAuth> {
	oauth ??= createAppOAuth(sql, settings()).catch((err) => {
		// Let the next request try again (after the environment is fixed) instead of caching the failure.
		oauth = undefined;
		throw err;
	});
	return oauth;
}

let socialOAuth: Promise<AppOAuth> | undefined;

/**
 * The client the social space acts for people through: the same stored sessions as sign-in's,
 * with `SOCIAL_FETCH_BUDGET` per call to their PDS instead of sign-in's 10 s / 1 MB.
 */
export function getSocialOAuth(): Promise<AppOAuth> {
	socialOAuth ??= createAppOAuth(sql, { ...settings(), fetchBudget: SOCIAL_FETCH_BUDGET }).catch((err) => {
		socialOAuth = undefined;
		throw err;
	});
	return socialOAuth;
}

let keys: Promise<ClientKeys> | undefined;

/** The public JWKS, or null when this is a loopback (development) client with no keys. */
export async function publicJwks(): Promise<ClientKeys['jwks'] | null> {
	if (clientModeFor(PUBLIC_URL) !== 'confidential') return null;
	keys ??= parseClientKeys(OAUTH_PRIVATE_JWK);
	return (await keys).jwks;
}

/** The metadata document, or null for a loopback client (whose client_id is its metadata). */
export function clientMetadata() {
	return clientModeFor(PUBLIC_URL) === 'confidential' ? clientMetadataFor(PUBLIC_URL, { social: socialEnabled }) : null;
}

/**
 * For a loopback client: the origin sign-in must start on (127.0.0.1 rather than localhost), or
 * null when the request is already there or this is not a loopback client.
 */
export function signInOriginFor(requestOrigin: string): string | null {
	if (clientModeFor(PUBLIC_URL) !== 'loopback') return null;
	const wanted = loopbackOrigin(PUBLIC_URL);
	return new URL(requestOrigin).hostname === new URL(wanted).hostname ? null : wanted;
}

export { SignInError, type SignInErrorCode } from './flow.ts';
