/**
 * The sign-in flow on top of the OAuth client: starting one (which scope, which server, with the
 * browser binding in the state), finishing one (binding first, then the code exchange, then what
 * the PDS says about the account), and reading an account again later for /auth/recheck.
 *
 * Nothing here touches SvelteKit or the accounts table; the routes do that, so this can be tested
 * against a fake client and run from scripts.
 */

import { OAuthCallbackError, type OAuthSession } from '@atproto/oauth-client';
import { normalizeOrigin } from '../core/signin.ts';
import type { SignInIdentity } from '../core/types.ts';
import { identityFor, readAccount, type AccountFacts } from './account.ts';
import { bindingMatches, decodeAppState, encodeAppState, type AppState, type SignInIntent } from './binding.ts';
import type { AppOAuth } from './client.ts';
import type { Identifier } from './input.ts';
import { scopeLadder, type ScopeRung } from './metadata.ts';

export type SignInErrorCode =
	| 'unknown-handle'
	| 'pds-unreachable'
	| 'cancelled'
	| 'expired'
	| 'other-browser'
	| 'failed'
	| 'session-gone';

export class SignInError extends Error {
	constructor(
		readonly code: SignInErrorCode,
		options?: { cause?: unknown }
	) {
		super(code, options);
		this.name = 'SignInError';
	}
}

/** What went wrong, for the server log: the error's name and message, never tokens or params. */
function describe(err: unknown): string {
	if (err instanceof Error) return `${err.name}: ${err.message.slice(0, 300)}`;
	return String(err).slice(0, 300);
}

const ownIssuers = new WeakMap<AppOAuth, Promise<string | null>>();

/** The issuer of our own PDS, looked up once. Null if it could not be reached (then nothing is "ours"). */
function ownIssuer(oauth: AppOAuth): Promise<string | null> {
	let found = ownIssuers.get(oauth);
	if (!found) {
		found = oauth.client.oauthResolver
			.resolveFromService(oauth.pdsUrl)
			.then((r) => normalizeOrigin(r.metadata.issuer))
			.catch(() => {
				ownIssuers.delete(oauth);
				return null;
			});
		ownIssuers.set(oauth, found);
	}
	return found;
}

export interface StartInput {
	intent: SignInIntent;
	/**
	 * The handle or DID typed in, or the account just made at /signup. The client puts the handle
	 * in `login_hint`, so the PDS's page asks only for the new password.
	 */
	identifier: Identifier | null;
	returnTo: string;
	/** SHA-256 of the browser's binding token (`binding.ts`). */
	bindingHash: string;
	/** `socialEnabled`: also ask for what the social space needs (`scopeLadder`). */
	social?: boolean;
	/** The community host to hand the person to afterwards, and its browser binding hash. */
	handoff?: AppState['handoff'];
	/** The terms agreed to on /signup. */
	terms?: string;
}

/** The URL to send the browser to: the PDS's sign-in page. Accounts are made at /signup, never with `prompt=create`. */
export async function startSignIn(oauth: AppOAuth, input: StartInput): Promise<URL> {
	const social = input.social ?? false;
	const stateFor = (rung: ScopeRung) =>
		encodeAppState({
			binding: input.bindingHash,
			returnTo: input.returnTo,
			intent: input.intent,
			...(input.handoff ? { handoff: input.handoff } : {}),
			...(input.terms ? { terms: input.terms } : {}),
			// Left out entirely with the social space off, so the state is what it always was.
			...(rung.social === 'off' ? {} : { social: rung.social })
		});

	if (!input.identifier) throw new SignInError('unknown-handle');
	const target = input.identifier.value;
	try {
		await oauth.client.identityResolver.resolve(target);
	} catch (err) {
		throw new SignInError('unknown-handle', { cause: err });
	}

	let issuer: string;
	try {
		const { metadata } = await oauth.client.oauthResolver.resolveFromIdentity(target);
		issuer = normalizeOrigin(metadata.issuer);
	} catch (err) {
		console.warn('[auth] could not reach the sign-in server for an account:', describe(err));
		throw new SignInError('pds-unreachable', { cause: err });
	}
	// Only our own PDS is asked for `manage` on the email: that is what /auth/verify-email needs,
	// and nobody else's consent screen should show it.
	const ladder = scopeLadder({ ownPds: issuer === (await ownIssuer(oauth)), social });
	try {
		// A server that does not know a scope answers `invalid_scope`: ask for less rather than
		// turning the person away. What comes back is read the same (`readAccount`).
		return await climb(ladder, (rung) => oauth.client.authorize(target, { scope: rung.scope, state: stateFor(rung) }));
	} catch (err) {
		console.warn('[auth] could not start a sign-in:', describe(err));
		throw new SignInError('pds-unreachable', { cause: err });
	}
}

/**
 * Tries each rung in turn, going down only on `invalid_scope`; anything else, or the last refusal,
 * is thrown.
 *
 * A refusal because our own client metadata, as the server holds it, does not declare the scope is
 * not the server saying no to the social permissions: it fetched the metadata before the social
 * space was switched on (or before its scope changed) and caches it, ten minutes on the reference
 * PDS. The rungs below are then asked without a social mark, so the callback records no refusal
 * and the person is asked to sign in again later rather than told their server cannot do it.
 */
async function climb(ladder: ScopeRung[], attempt: (rung: ScopeRung) => Promise<URL>): Promise<URL> {
	let stale = false;
	for (let i = 0; ; i++) {
		const rung = ladder[i]!;
		try {
			return await attempt(stale && rung.social === 'refused' ? { ...rung, social: 'off' } : rung);
		} catch (err) {
			if (i + 1 >= ladder.length || !isInvalidScope(err)) throw err;
			if (rung.social === 'requested' && isUndeclaredScope(err)) {
				stale = true;
				console.warn('[auth] the sign-in server holds old client metadata without the social scope; signing in without it');
			}
		}
	}
}

/** True for the OAuth error a server gives when it does not accept a scope we asked for. */
export function isInvalidScope(err: unknown): boolean {
	return typeof err === 'object' && err !== null && (err as { error?: unknown }).error === 'invalid_scope';
}

/**
 * True for an `invalid_scope` given because the server's copy of our client metadata does not
 * declare the scope (the reference PDS: `Scope "…" is not declared in the client metadata`).
 */
export function isUndeclaredScope(err: unknown): boolean {
	if (!isInvalidScope(err)) return false;
	const e = err as { errorDescription?: unknown; message?: unknown };
	const text = `${typeof e.errorDescription === 'string' ? e.errorDescription : ''} ${typeof e.message === 'string' ? e.message : ''}`;
	return /not declared in the client metadata/i.test(text);
}

export interface FinishedSignIn {
	identity: SignInIdentity;
	facts: AccountFacts;
	appState: AppState;
	session: OAuthSession;
}

/**
 * Checks that the callback belongs to this browser, then exchanges the code and reads the account.
 * The binding is checked against the stored state before anything is exchanged, so a callback
 * link from someone else's sign-in never gets as far as a token.
 */
export async function finishSignIn(
	oauth: AppOAuth,
	params: URLSearchParams,
	bindingCookie: string | undefined
): Promise<FinishedSignIn> {
	const stateKey = params.get('state');
	if (!stateKey || stateKey.length > 200) throw new SignInError('expired');
	const stored = await oauth.stateStore.get(stateKey);
	if (!stored) throw new SignInError('expired');
	const appState = decodeAppState(stored.appState);
	if (!bindingMatches(appState, bindingCookie)) {
		await oauth.stateStore.del(stateKey);
		throw new SignInError('other-browser');
	}

	let session: OAuthSession;
	try {
		({ session } = await oauth.client.callback(params));
	} catch (err) {
		if (err instanceof OAuthCallbackError && err.params.get('error') === 'access_denied') {
			throw new SignInError('cancelled', { cause: err });
		}
		console.warn('[auth] callback failed:', describe(err));
		throw new SignInError('failed', { cause: err });
	}

	const { identity, facts } = await describeAccount(oauth, session);
	return { identity, facts, appState: appState as AppState, session };
}

/** What the PDS says about the account now, as an identity for `completeSignIn`. */
export async function describeAccount(
	oauth: AppOAuth,
	session: OAuthSession
): Promise<{ identity: SignInIdentity; facts: AccountFacts }> {
	let facts: AccountFacts;
	try {
		facts = await readAccount(session);
	} catch (err) {
		// The sign-in itself is good; without getSession we just know nothing about the email.
		console.warn('[auth] getSession failed:', describe(err));
		facts = { email: null, emailConfirmed: false, handle: null };
	}
	let handle: string | null = null;
	try {
		const info = await oauth.client.identityResolver.resolve(session.did);
		handle = info.handle === 'handle.invalid' ? null : info.handle;
	} catch (err) {
		console.warn('[auth] could not resolve the handle of a signed-in account:', describe(err));
	}
	return { identity: await identityFor(session, facts, handle), facts };
}

/** The stored OAuth session for `did`, refreshed if needed, or `session-gone`. */
export async function restoreSession(oauth: AppOAuth, did: string): Promise<OAuthSession> {
	try {
		return await oauth.client.restore(did, 'auto');
	} catch (err) {
		throw new SignInError('session-gone', { cause: err });
	}
}

/** Revokes the tokens at the PDS and forgets them here. Never throws. */
export async function forgetSession(oauth: AppOAuth, did: string): Promise<void> {
	try {
		await oauth.client.revoke(did);
	} catch (err) {
		console.warn('[auth] revoking an OAuth session failed:', describe(err));
	}
}
