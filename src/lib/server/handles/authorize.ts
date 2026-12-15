/**
 * The second, separate authorization a person gives only to change their handle: `atproto
 * identity:handle` (`SCOPE_CHANGE_HANDLE`), never asked for at sign-in, so nobody sees "change your
 * handle" on a consent screen just to join a run club.
 *
 * It is the same OAuth client (`dogpark.space`, one `client_id`), but its sessions are kept apart:
 *
 * - its tokens live in this process's memory only, for the few seconds between the callback and
 *   the change, and are revoked straight after; sign-in's stored session is never replaced, so the
 *   social space's permissions stay as they were;
 * - its pending states carry a prefix, so sign-in's callback cannot find one, and it returns to
 *   its own path (`HANDLE_CALLBACK_PATH`).
 *
 * The callback is tied to the platform session that started it and to that person's DID, checked
 * before any code is exchanged and again against the DID the PDS issued tokens for: someone else's
 * callback link changes nothing.
 */

import { OAuthCallbackError, type OAuthSession, type Session, type SessionStore } from '@atproto/oauth-client';
import { dev } from '$app/env';
import { APP_SECRET, OAUTH_PRIVATE_JWK, PDS_URL, PLC_URL, PUBLIC_URL } from '$app/env/private';
import { sql } from '../db/index.ts';
import { createAppOAuth, type AppOAuth } from '../atproto/client.ts';
import { isInvalidScope } from '../atproto/flow.ts';
import { clientModeFor, HANDLE_CALLBACK_PATH, loopbackOrigin, SCOPE_CHANGE_HANDLE } from '../atproto/metadata.ts';
import { socialEnabled } from '../config.ts';
import { PdsRefusal, type HandlePds, type Target } from './change.ts';
import { encodeHandleState, stateBelongsTo, type HandleState } from './state.ts';

/** In memory: a handle session exists only while one request uses it. */
function memorySessions(): SessionStore {
	const map = new Map<string, Session>();
	return {
		set: async (sub, value) => void map.set(sub, value),
		get: async (sub) => map.get(sub),
		del: async (sub) => void map.delete(sub)
	};
}

let handleOAuth: Promise<AppOAuth> | undefined;

export function getHandleOAuth(): Promise<AppOAuth> {
	handleOAuth ??= createAppOAuth(sql, {
		publicUrl: PUBLIC_URL,
		appSecret: APP_SECRET,
		privateJwk: OAUTH_PRIVATE_JWK,
		pdsUrl: PDS_URL,
		plcUrl: PLC_URL,
		production: !dev,
		// The metadata must be sign-in's, byte for byte: it is one client.
		social: socialEnabled,
		separate: { sessionStore: memorySessions(), statePrefix: 'handle:' }
	}).catch((err) => {
		handleOAuth = undefined;
		throw err;
	});
	return handleOAuth;
}

export function handleRedirectUri(): string {
	const base = new URL(PUBLIC_URL).origin;
	const origin = clientModeFor(base) === 'loopback' ? loopbackOrigin(base) : base;
	return `${origin}${HANDLE_CALLBACK_PATH}`;
}

export class NeedsPermission extends Error {
	constructor() {
		super('The account server will not grant identity:handle.');
		this.name = 'NeedsPermission';
	}
}

/**
 * The URL of the person's PDS consent page for this one change. Throws `NeedsPermission` when
 * their server refuses the scope outright (`invalid_scope`).
 */
export async function startHandleAuthorization(
	oauth: AppOAuth,
	input: { did: string; sessionId: string; target: Target }
): Promise<URL> {
	try {
		return await oauth.client.authorize(input.did, {
			scope: SCOPE_CHANGE_HANDLE,
			state: encodeHandleState(input),
			redirect_uri: handleRedirectUri() as never
		});
	} catch (err) {
		if (isInvalidScope(err)) throw new NeedsPermission();
		throw err;
	}
}

export type FinishProblem = 'expired' | 'not-yours' | 'cancelled' | 'failed';

export class HandleAuthError extends Error {
	constructor(readonly code: FinishProblem) {
		super(code);
		this.name = 'HandleAuthError';
	}
}

export async function finishHandleAuthorization(
	oauth: AppOAuth,
	params: URLSearchParams,
	user: { did: string; sessionId: string }
): Promise<{ state: HandleState; session: OAuthSession }> {
	const key = params.get('state');
	if (!key || key.length > 200) throw new HandleAuthError('expired');
	const stored = await oauth.stateStore.get(key);
	if (!stored) throw new HandleAuthError('expired');
	const state = stateBelongsTo(stored.appState, user);
	if (!state) {
		await oauth.stateStore.del(key);
		throw new HandleAuthError('not-yours');
	}
	let session: OAuthSession;
	try {
		({ session } = await oauth.client.callback(params, { redirect_uri: handleRedirectUri() as never }));
	} catch (err) {
		if (err instanceof OAuthCallbackError && err.params.get('error') === 'access_denied') throw new HandleAuthError('cancelled');
		console.warn('[handles] callback failed:', err instanceof Error ? `${err.name}: ${err.message.slice(0, 200)}` : 'unknown');
		throw new HandleAuthError('failed');
	}
	if (session.did !== user.did) {
		await revokeQuietly(oauth, session.did);
		throw new HandleAuthError('not-yours');
	}
	return { state, session };
}

/** The PDS call, through the session just granted. A token without the permission is `needs-permission`. */
export function pdsThrough(session: OAuthSession): HandlePds {
	return {
		async updateHandle(handle) {
			const granted = await session.getTokenInfo(false).catch(() => null);
			if (granted && !granted.scope.split(' ').some((s) => s === 'identity:handle' || s === 'identity:*')) {
				throw new PdsRefusal(403, 'needs-permission');
			}
			const res = await session.fetchHandler('/xrpc/com.atproto.identity.updateHandle', {
				method: 'POST',
				headers: { accept: 'application/json', 'content-type': 'application/json' },
				body: JSON.stringify({ handle })
			});
			if (res.ok) return;
			const text = (await res.text()).slice(0, 4096);
			let code: string | null = null;
			let message = '';
			try {
				const json = JSON.parse(text) as { error?: unknown; message?: unknown };
				if (typeof json.error === 'string') code = json.error.slice(0, 100);
				if (typeof json.message === 'string') message = json.message.slice(0, 300);
			} catch {
				// Not JSON: the status says enough.
			}
			if (res.status === 403 && (code === 'ScopeMissingError' || /scope/i.test(message))) throw new PdsRefusal(403, 'needs-permission');
			throw new PdsRefusal(res.status, code, message);
		}
	};
}

export async function revokeQuietly(oauth: AppOAuth, did: string): Promise<void> {
	try {
		await oauth.client.revoke(did);
	} catch {
		// The tokens are in memory only and gone with it; the PDS expires them on its own.
	}
}
