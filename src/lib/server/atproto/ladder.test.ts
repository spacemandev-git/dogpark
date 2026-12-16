/**
 * The scopes a sign-in asks for, rung by rung: what each rung's request carries, that only
 * `invalid_scope` moves down a rung, and what the state records for the callback. The PDS is a
 * stand-in.
 */

import { describe, expect, test } from 'bun:test';
import { SOCIAL_SCOPE } from '@dogpark/shared';
import { decodeAppState } from './binding.ts';
import type { AppOAuth } from './client.ts';
import { isUndeclaredScope, SignInError, startSignIn } from './flow.ts';
import {
	clientMetadataFor,
	SCOPE_DECLARED_SOCIAL,
	SCOPE_OWN_PDS,
	SCOPE_OWN_PDS_SOCIAL,
	SCOPE_SIGN_IN,
	SCOPE_SIGN_IN_FALLBACK,
	SCOPE_SIGN_IN_SOCIAL,
	scopeLadder
} from './metadata.ts';

const OWN = 'https://pds.dogpark.space';
const BINDING = 'a'.repeat(64);

interface Asked {
	target: string;
	scope: string;
	social: string | undefined;
	prompt: string | undefined;
}

/** A sign-in server that refuses with `invalid_scope` any scope containing one of `refuse`. */
function fakeServer(options: { issuer: string; refuse?: string[]; fail?: Error }) {
	const asked: Asked[] = [];
	const oauth = {
		pdsUrl: OWN,
		client: {
			identityResolver: { resolve: async () => ({ did: 'did:plc:x', handle: 'alice.example.com' }) },
			oauthResolver: {
				resolveFromIdentity: async () => ({ metadata: { issuer: options.issuer } }),
				resolveFromService: async () => ({ metadata: { issuer: OWN } })
			},
			authorize: async (target: string, opts: { scope: string; state: string; prompt?: string }) => {
				asked.push({ target, scope: opts.scope, social: decodeAppState(opts.state)?.social, prompt: opts.prompt });
				if (options.fail) throw options.fail;
				if ((options.refuse ?? []).some((part) => opts.scope.includes(part))) {
					throw Object.assign(new Error('invalid_scope'), { error: 'invalid_scope' });
				}
				return new URL(`${options.issuer}/oauth/authorize?request_uri=x`);
			}
		}
	} as unknown as AppOAuth;
	return { oauth, asked };
}

const signIn = {
	intent: 'signin' as const,
	identifier: { kind: 'handle' as const, value: 'alice.example.com' },
	returnTo: '/g/dogs',
	bindingHash: BINDING,
	social: true
};

describe('the scope ladder', () => {
	test('what each rung asks for, word for word', () => {
		expect(scopeLadder({ ownPds: false, social: true })).toEqual([
			{ scope: `atproto account:email ${SOCIAL_SCOPE}`, social: 'requested' },
			{ scope: 'atproto account:email', social: 'refused' },
			{ scope: 'atproto transition:email', social: 'refused' }
		]);
		expect(scopeLadder({ ownPds: true, social: true })).toEqual([
			{ scope: `atproto account:email?action=manage ${SOCIAL_SCOPE}`, social: 'requested' },
			{ scope: 'atproto account:email?action=manage', social: 'refused' }
		]);
	});

	test('the metadata declares every rung', () => {
		const on = clientMetadataFor('https://dogpark.space', { social: true });
		expect(on.scope).toBe(SCOPE_DECLARED_SOCIAL);
		const declared = new Set(on.scope!.split(' '));
		for (const scope of [SCOPE_SIGN_IN_SOCIAL, SCOPE_OWN_PDS_SOCIAL, SCOPE_SIGN_IN, SCOPE_OWN_PDS, SCOPE_SIGN_IN_FALLBACK]) {
			for (const part of scope.split(' ')) expect(declared.has(part)).toBe(true);
		}
		const loopback = new URL(clientMetadataFor('http://localhost:5173', { social: true }).client_id!);
		expect(loopback.searchParams.get('scope')).toBe(SCOPE_DECLARED_SOCIAL);
	});
});

describe('starting a sign-in, rung by rung', () => {
	test('rung 1: a server that accepts the social scope is asked for it, and the state says so', async () => {
		const { oauth, asked } = fakeServer({ issuer: 'https://bsky.social' });
		const url = await startSignIn(oauth, signIn);
		expect(url.origin).toBe('https://bsky.social');
		expect(asked.map((a) => [a.scope, a.social])).toEqual([[SCOPE_SIGN_IN_SOCIAL, 'requested']]);
	});

	test('rung 2: a server that refuses the social scope is asked for today\'s scope, marked refused', async () => {
		const { oauth, asked } = fakeServer({ issuer: 'https://other.example', refuse: ['include:'] });
		await startSignIn(oauth, signIn);
		expect(asked.map((a) => [a.scope, a.social])).toEqual([
			[SCOPE_SIGN_IN_SOCIAL, 'requested'],
			[SCOPE_SIGN_IN, 'refused']
		]);
	});

	test('rung 3: a server that knows neither gets today\'s fallback, still marked refused', async () => {
		const { oauth, asked } = fakeServer({ issuer: 'https://old.example', refuse: ['include:', 'account:email'] });
		await startSignIn(oauth, signIn);
		expect(asked.map((a) => [a.scope, a.social])).toEqual([
			[SCOPE_SIGN_IN_SOCIAL, 'requested'],
			[SCOPE_SIGN_IN, 'refused'],
			[SCOPE_SIGN_IN_FALLBACK, 'refused']
		]);
	});

	test('a server holding our metadata from before a scope change: the next rung, with no social mark', async () => {
		// The reference PDS caches client metadata for ten minutes. Until it fetches it again, the
		// social scope is "not declared"; that is no refusal by the server and must not be recorded.
		const asked: [string, string | undefined][] = [];
		const oauth = {
			pdsUrl: OWN,
			client: {
				identityResolver: { resolve: async () => ({ did: 'did:plc:x', handle: 'alice.example.com' }) },
				oauthResolver: {
					resolveFromIdentity: async () => ({ metadata: { issuer: 'https://bsky.social' } }),
					resolveFromService: async () => ({ metadata: { issuer: OWN } })
				},
				authorize: async (_target: string, opts: { scope: string; state: string }) => {
					asked.push([opts.scope, decodeAppState(opts.state)?.social]);
					if (opts.scope.includes('include:')) {
						throw Object.assign(new Error('OAuth "invalid_scope" error'), {
							error: 'invalid_scope',
							errorDescription: 'Scope "include:space.dogpark.authFull" is not declared in the client metadata'
						});
					}
					if (opts.scope.includes('account:email') && opts.scope !== SCOPE_SIGN_IN) throw new Error('unexpected');
					return new URL('https://bsky.social/oauth/authorize?request_uri=x');
				}
			}
		} as unknown as AppOAuth;
		await startSignIn(oauth, signIn);
		expect(asked).toEqual([
			[SCOPE_SIGN_IN_SOCIAL, 'requested'],
			[SCOPE_SIGN_IN, undefined]
		]);
		expect(isUndeclaredScope({ error: 'invalid_scope', errorDescription: 'Unknown permission set' })).toBe(false);
		expect(isUndeclaredScope({ error: 'invalid_request', errorDescription: 'not declared in the client metadata' })).toBe(false);
	});

	test('past the last rung, or any error but invalid_scope, is "pds-unreachable" without going further', async () => {
		const all = fakeServer({ issuer: 'https://old.example', refuse: ['atproto'] });
		await expect(startSignIn(all.oauth, signIn)).rejects.toMatchObject({ code: 'pds-unreachable' });
		expect(all.asked).toHaveLength(3);
		const down = fakeServer({ issuer: 'https://down.example', fail: new Error('connect ECONNREFUSED') });
		const err = await startSignIn(down.oauth, signIn).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(SignInError);
		expect(down.asked).toHaveLength(1);
	});

	test('our own PDS: manage on the email with the social scope, then without; never the fallback', async () => {
		const { oauth, asked } = fakeServer({ issuer: OWN, refuse: ['include:'] });
		await startSignIn(oauth, signIn);
		expect(asked.map((a) => [a.scope, a.social])).toEqual([
			[SCOPE_OWN_PDS_SOCIAL, 'requested'],
			[SCOPE_OWN_PDS, 'refused']
		]);
	});

	test('the account just made at /signup signs in like any other, never with prompt=create', async () => {
		const { oauth, asked } = fakeServer({ issuer: OWN });
		await startSignIn(oauth, { ...signIn, intent: 'new' });
		expect(asked).toEqual([{ target: 'alice.example.com', scope: SCOPE_OWN_PDS_SOCIAL, social: 'requested', prompt: undefined }]);
	});
});
