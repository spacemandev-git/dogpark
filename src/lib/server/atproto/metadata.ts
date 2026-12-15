/**
 * Who this site is to a PDS: its client metadata, and the scopes it asks for.
 *
 * - On https (production, and the local network's https front) it is a confidential client:
 *   `client_id` is the URL of its own metadata document, it authenticates to the token endpoint
 *   with a JWT signed by its ES256 key (`private_key_jwt`), and its tokens are DPoP-bound.
 * - On plain `http://localhost` / `http://127.0.0.1` nothing outside the machine can fetch a
 *   metadata document, so it is an atproto loopback client: a public client whose `client_id`
 *   (`http://localhost?redirect_uri=…&scope=…`) is its whole metadata. The redirect must be to
 *   127.0.0.1, so a sign-in started on `localhost` moves to 127.0.0.1 first (see /login).
 *
 * Scopes. `account:email` lets us read the account's email and whether it is confirmed
 * (`com.atproto.server.getSession`, which strips both fields from a token without it).
 * On our own PDS we ask for `account:email?action=manage` instead (`manage` includes `read`), so
 * /auth/verify-email can send and check the confirmation code there
 * (`requestEmailConfirmation` / `confirmEmail` require `manage`).
 *
 * With the social space on (`socialEnabled`) every first rung also asks for `SOCIAL_SCOPE` (the
 * permission sets and group-host methods the social API acts through, listed once in
 * `@dogpark/shared`), and the metadata declares it. With it off, nothing here changes:
 * no repo writes are asked for or declared. The order a sign-in tries them in is `scopeLadder`.
 */

import { buildAtprotoLoopbackClientMetadata, type OAuthClientMetadataInput } from '@atproto/oauth-client';
import { SOCIAL_SCOPE } from '@dogpark/shared';

export const CALLBACK_PATH = '/auth/callback';
/** Where a handle change comes back (`handles/authorize.ts`): its own path, so sign-in's callback never sees one. */
export const HANDLE_CALLBACK_PATH = '/account/handle/callback';
export const CLIENT_METADATA_PATH = '/oauth/client-metadata.json';
export const JWKS_PATH = '/oauth/jwks.json';

export const SCOPE_SIGN_IN = 'atproto account:email';
export const SCOPE_OWN_PDS = 'atproto account:email?action=manage';
/**
 * For a sign-in server that answers `invalid_scope` to the granular scope (one that predates
 * permission scopes): the older, transitional way to ask for the same thing. Tried once, only
 * after the granular scope was refused, and never at our own PDS.
 */
export const SCOPE_SIGN_IN_FALLBACK = 'atproto transition:email';
/**
 * Changing a handle (`com.atproto.identity.updateHandle`): the reference PDS checks
 * `permissions.assertIdentity({ attr: 'handle' })`, and the permission spec says identity
 * permissions are asked for directly, never inside a permission set, and are not part of
 * `transition:generic`. Asked for only by the separate authorization a person starts on /account
 * to change their handle, never at sign-in (`handles/authorize.ts`).
 */
export const SCOPE_CHANGE_HANDLE = 'atproto identity:handle';
/**
 * Every scope a request may name must be declared in the metadata. Declaring one asks for nothing:
 * a consent screen shows only what one request names.
 */
export const SCOPE_DECLARED = 'atproto account:email account:email?action=manage transition:email identity:handle';

/** The first rung with the social space on: the sign-in scope and the social permissions. */
export const SCOPE_SIGN_IN_SOCIAL = `${SCOPE_SIGN_IN} ${SOCIAL_SCOPE}`;
export const SCOPE_OWN_PDS_SOCIAL = `${SCOPE_OWN_PDS} ${SOCIAL_SCOPE}`;
export const SCOPE_DECLARED_SOCIAL = `${SCOPE_DECLARED} ${SOCIAL_SCOPE}`;

/**
 * What one rung asks for, and what it means for the social space: `requested` when the scope
 * includes the social permissions (the callback still checks what was granted), `refused` when
 * a rung above it was turned away with `invalid_scope`, `off` when the social space is off.
 */
export interface ScopeRung {
	scope: string;
	social: 'requested' | 'refused' | 'off';
}

/**
 * The scopes a sign-in tries in order, each only after the one before it was answered
 * `invalid_scope`. `ownPds` is our own PDS (and account creation there), which is asked for
 * `manage` on the email and never for the transitional scope.
 *
 * - social off: today's scope, then (not at our PDS) today's fallback. Byte for byte as before.
 * - social on: the same, with the social scope on a first rung of its own above them.
 */
export function scopeLadder(options: { ownPds: boolean; social: boolean }): ScopeRung[] {
	const plain: ScopeRung[] = options.ownPds
		? [{ scope: SCOPE_OWN_PDS, social: 'off' }]
		: [
				{ scope: SCOPE_SIGN_IN, social: 'off' },
				{ scope: SCOPE_SIGN_IN_FALLBACK, social: 'off' }
			];
	if (!options.social) return plain;
	return [
		{ scope: options.ownPds ? SCOPE_OWN_PDS_SOCIAL : SCOPE_SIGN_IN_SOCIAL, social: 'requested' },
		...plain.map((rung) => ({ ...rung, social: 'refused' as const }))
	];
}

export type ClientMode = 'confidential' | 'loopback';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function clientModeFor(publicUrl: string): ClientMode {
	const url = new URL(publicUrl);
	if (url.protocol === 'https:') return 'confidential';
	if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return 'loopback';
	throw new Error(`PUBLIC_URL must be https, or http on localhost for development (got ${url.origin}).`);
}

/**
 * The origin a loopback sign-in must run on: the PDS only redirects to 127.0.0.1 or [::1], and
 * the browser must hold the sign-in cookie on that same origin.
 */
export function loopbackOrigin(publicUrl: string): string {
	const url = new URL(publicUrl);
	if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
	return url.origin;
}

export function clientMetadataFor(publicUrl: string, options: { social?: boolean } = {}): OAuthClientMetadataInput {
	const base = new URL(publicUrl).origin;
	const scope = options.social ? SCOPE_DECLARED_SOCIAL : SCOPE_DECLARED;
	if (clientModeFor(base) === 'loopback') {
		return buildAtprotoLoopbackClientMetadata({
			scope,
			redirect_uris: [`${loopbackOrigin(base)}${CALLBACK_PATH}`, `${loopbackOrigin(base)}${HANDLE_CALLBACK_PATH}`]
		});
	}
	return {
		client_id: `${base}${CLIENT_METADATA_PATH}`,
		client_name: 'Dog Park',
		client_uri: base,
		redirect_uris: [`${base}${CALLBACK_PATH}`, `${base}${HANDLE_CALLBACK_PATH}`],
		grant_types: ['authorization_code', 'refresh_token'],
		response_types: ['code'],
		scope,
		application_type: 'web',
		token_endpoint_auth_method: 'private_key_jwt',
		token_endpoint_auth_signing_alg: 'ES256',
		dpop_bound_access_tokens: true,
		jwks_uri: `${base}${JWKS_PATH}`
	} as OAuthClientMetadataInput;
}
