/**
 * The parts of sign-in that decide who someone is: the browser binding (login CSRF), and where the
 * issuer and email in a `SignInIdentity` come from. The PDS and the OAuth client are stand-ins;
 * scripts/atproto-dev/check.ts runs the same code against a real PDS.
 */

import { describe, expect, test } from 'bun:test';
import { OAuthCallbackError, type OAuthSession } from '@atproto/oauth-client';
import { isEmailTrusted } from '../core/signin.ts';
import { identityFor, readAccount, scopeAllowsEmailManage, type AccountSession } from './account.ts';
import { bindingMatches, bindingToken, decodeAppState, encodeAppState, hashBinding } from './binding.ts';
import type { AppOAuth } from './client.ts';
import { finishSignIn, SignInError } from './flow.ts';

const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';

describe('browser binding', () => {
	test('matches only the token whose hash is in the state', () => {
		const token = bindingToken(undefined);
		const state = decodeAppState(encodeAppState({ binding: hashBinding(token), returnTo: '/profile', intent: 'signin' }));
		expect(bindingMatches(state, token)).toBe(true);
		expect(bindingMatches(state, bindingToken(undefined))).toBe(false);
		expect(bindingMatches(state, undefined)).toBe(false);
		expect(bindingMatches(state, 'short')).toBe(false);
		expect(bindingMatches(null, token)).toBe(false);
	});

	test('a malformed app state is no state, a hand-off without a sound binding hash included', () => {
		const binding = hashBinding(bindingToken(undefined));
		expect(decodeAppState('{"binding":"zz","returnTo":"/","intent":"signin"}')).toBeNull();
		expect(decodeAppState('not json')).toBeNull();
		expect(decodeAppState(encodeAppState({ binding, returnTo: '/', intent: 'signin', handoff: { host: 'bonfire.dogpark.space', binding: 'nope' } }))).toBeNull();
		expect(decodeAppState(encodeAppState({ binding, returnTo: '/', intent: 'signin', handoff: { host: 'bonfire.dogpark.space', binding } }))?.handoff?.host).toBe('bonfire.dogpark.space');
		expect(decodeAppState(encodeAppState({ binding, returnTo: '/', intent: 'new', terms: '2026-12-15' }))?.terms).toBe('2026-12-15');
	});
});

/** A stand-in for the OAuth client that records whether a code was ever exchanged. */
function fakeOAuth(appState: string | undefined, callback: () => Promise<{ session: OAuthSession; state: string | null }>) {
	const exchanged: string[] = [];
	const deleted: string[] = [];
	const oauth = {
		stateStore: {
			get: async (key: string) => (key === 'known-state' ? { appState } : undefined),
			del: async (key: string) => void deleted.push(key)
		},
		client: {
			callback: async (params: URLSearchParams) => {
				exchanged.push(params.get('code') ?? '');
				return callback();
			},
			identityResolver: { resolve: async () => ({ did: DID, handle: 'alice.dogpark.space' }) }
		}
	} as unknown as AppOAuth;
	return { oauth, exchanged, deleted };
}

function fakeSession(options: { iss: string; aud: string; scope?: string; getSession: unknown; status?: number }): OAuthSession {
	return {
		did: DID,
		fetchHandler: async (path: string) => {
			expect(path).toBe('/xrpc/com.atproto.server.getSession');
			return new Response(JSON.stringify(options.getSession), { status: options.status ?? 200 });
		},
		getTokenInfo: async () => ({ iss: options.iss, aud: options.aud, scope: options.scope ?? 'atproto account:email', sub: DID })
	} as unknown as OAuthSession;
}

describe('finishing a sign-in', () => {
	const token = bindingToken(undefined);
	const appState = encodeAppState({ binding: hashBinding(token), returnTo: '/members', intent: 'signin' });
	const params = (extra: Record<string, string> = {}) =>
		new URLSearchParams({ state: 'known-state', code: 'the-code', iss: 'https://attacker.example', ...extra });

	test('a callback from another browser is refused before any code is exchanged', async () => {
		const { oauth, exchanged, deleted } = fakeOAuth(appState, () => {
			throw new Error('must not be called');
		});
		const err = await finishSignIn(oauth, params(), bindingToken(undefined)).catch((e) => e);
		expect(err).toBeInstanceOf(SignInError);
		expect(err.code).toBe('other-browser');
		expect(exchanged).toEqual([]);
		expect(deleted).toEqual(['known-state']);

		const noCookie = await finishSignIn(oauth, params(), undefined).catch((e) => e);
		expect(noCookie.code).toBe('other-browser');
		expect(exchanged).toEqual([]);
	});

	test('an unknown or missing state is "expired"', async () => {
		const { oauth, exchanged } = fakeOAuth(appState, () => {
			throw new Error('must not be called');
		});
		expect((await finishSignIn(oauth, new URLSearchParams({ state: 'nope', code: 'c' }), token).catch((e) => e)).code).toBe('expired');
		expect((await finishSignIn(oauth, new URLSearchParams({ code: 'c' }), token).catch((e) => e)).code).toBe('expired');
		expect(exchanged).toEqual([]);
	});

	test('cancelling at the PDS is "cancelled"', async () => {
		const p = params({ error: 'access_denied' });
		const { oauth } = fakeOAuth(appState, () => {
			throw new OAuthCallbackError(p);
		});
		expect((await finishSignIn(oauth, p, token).catch((e) => e)).code).toBe('cancelled');
	});

	test('the issuer is the one the tokens came from, never the query string', async () => {
		const session = fakeSession({
			iss: 'https://bsky.social',
			aud: 'https://puffball.us-east.host.bsky.network',
			getSession: { did: DID, handle: 'alice.bsky.social', email: 'Alice@Example.com', emailConfirmed: true }
		});
		const { oauth, exchanged } = fakeOAuth(appState, async () => ({ session, state: appState }));
		const done = await finishSignIn(oauth, params(), token);
		expect(exchanged).toEqual(['the-code']);
		expect(done.identity).toEqual({
			did: DID,
			handle: 'alice.dogpark.space', // the verified handle, not the one getSession reported
			pdsUrl: 'https://puffball.us-east.host.bsky.network',
			issuer: 'https://bsky.social',
			email: 'alice@example.com',
			emailConfirmed: true
		});
		expect(done.appState.returnTo).toBe('/members');
	});
});

describe('reading the account', () => {
	const policy = { trustedEmailIssuers: ['https://pds.dogpark.space', 'https://bsky.social'], adminEmails: [], adminDids: [] };

	test('no email scope granted: signs in with no email', async () => {
		const session = fakeSession({ iss: 'https://pds.dogpark.space', aud: 'https://pds.dogpark.space', getSession: { did: DID, handle: 'a.dogpark.space' } });
		const facts = await readAccount(session as AccountSession);
		expect(facts).toEqual({ email: null, emailConfirmed: false, handle: 'a.dogpark.space' });
	});

	test('"confirmed" without an email is not confirmed', async () => {
		const session = fakeSession({ iss: 'https://pds.dogpark.space', aud: 'https://pds.dogpark.space', getSession: { did: DID, emailConfirmed: true } });
		expect((await readAccount(session as AccountSession)).emailConfirmed).toBe(false);
	});

	test('an answer about another account, or a malformed one, is refused', async () => {
		const other = fakeSession({ iss: 'https://x.example', aud: 'https://x.example', getSession: { did: 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', email: 'a@b.co', emailConfirmed: true } });
		await expect(readAccount(other as AccountSession)).rejects.toThrow(/another account/);
		const junk = fakeSession({ iss: 'https://x.example', aud: 'https://x.example', getSession: { did: DID, emailConfirmed: 'yes' } });
		await expect(readAccount(junk as AccountSession)).rejects.toThrow(/unexpected/);
	});

	test('a confirmed email from a PDS we do not trust is not trusted', async () => {
		const session = fakeSession({
			iss: 'https://my-own-pds.example',
			aud: 'https://my-own-pds.example',
			getSession: { did: DID, email: 'boss@dogpark.space', emailConfirmed: true }
		});
		const identity = await identityFor(session as AccountSession, await readAccount(session as AccountSession), null);
		expect(identity.emailConfirmed).toBe(true);
		expect(isEmailTrusted(identity, policy)).toBe(false);

		const ours = fakeSession({
			iss: 'https://PDS.dogpark.space/',
			aud: 'https://pds.dogpark.space',
			getSession: { did: DID, email: 'boss@dogpark.space', emailConfirmed: true }
		});
		const trusted = await identityFor(ours as AccountSession, await readAccount(ours as AccountSession), null);
		expect(trusted.issuer).toBe('https://pds.dogpark.space');
		expect(isEmailTrusted(trusted, policy)).toBe(true);
	});

	test('the manage scope, in either spelling', () => {
		expect(scopeAllowsEmailManage('atproto account:email?action=manage')).toBe(true);
		expect(scopeAllowsEmailManage('atproto account?attr=email&action=manage')).toBe(true);
		expect(scopeAllowsEmailManage('atproto account:email')).toBe(false);
		expect(scopeAllowsEmailManage('atproto transition:email')).toBe(false);
		expect(scopeAllowsEmailManage('atproto account:repo?action=manage')).toBe(false);
	});
});
