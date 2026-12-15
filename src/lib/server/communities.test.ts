/**
 * Which site a `Host` header is, and what keeps communities apart in a browser: host-only
 * `__Host-` cookies and `returnTo` paths that cannot leave the host.
 */

import { expect, test } from 'bun:test';
import { cookieName, cookieOptions } from './core/cookie-rules.ts';
import type { Community, Site } from '@dogpark/communities';
import { resolveSite } from './communities.ts';
import { extendCsp } from './csp.ts';
import { safeReturnTo } from './guards.ts';

/** What `packages/communities` answers for a host that is already lowercase and without a port. */
const sites: Record<string, Site> = {
	'dogpark.space': { kind: 'platform' },
	'bonfire.dogpark.space': { kind: 'community', community: { slug: 'bonfire' } as Community },
	'bonfire.example.org': { kind: 'community', community: { slug: 'bonfire' } as Community },
	'lapsed.example.org': { kind: 'community', community: { slug: 'meadow' } as Community, redirectTo: 'https://meadow.dogpark.space' }
};
const communities = {
	siteFor: (host: string): Site => sites[host] ?? { kind: 'unknown' },
	handleFor: (host: string) => (host === 'rex.example.org' ? 'did:plc:rex' : null)
};
const deps = { communities, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space', loopback: false };
const site = (host: string | null) => {
	const r = resolveSite(host, '/', deps);
	if (r.kind === 'redirect') return `-> ${r.location}`;
	if (r.kind !== 'serve') return r.kind;
	return r.site.kind === 'community' ? `${r.site.community.slug}@${r.host}` : `${r.site.kind}@${r.host}`;
};

test.each([
	['dogpark.space', 'platform@dogpark.space'],
	['DogPark.Space:443', 'platform@dogpark.space'],
	['bonfire.dogpark.space', 'bonfire@bonfire.dogpark.space'],
	['bonfire.example.org', 'bonfire@bonfire.example.org'],
	['bonfire.dogpark.space.', 'bonfire@bonfire.dogpark.space'],
	['lapsed.example.org', '-> https://meadow.dogpark.space'],
	['www.dogpark.space', '-> https://dogpark.space'],
	['rex.example.org', 'unknown'],
	['nobody.dogpark.space', 'unknown'],
	['dogpark.space.evil.example', 'unknown'],
	['127.0.0.1', 'unknown'],
	['bonfire.dogpark.space@evil.example', 'unknown'],
	['', 'unknown'],
	[null, 'unknown']
])('host %p is %p', (host, expected) => {
	expect(site(host)).toBe(expected);
});

test('a member handle under a community\'s domain answers its DID, on that one path only', () => {
	expect(resolveSite('rex.example.org', '/.well-known/atproto-did', deps)).toEqual({ kind: 'handle', did: 'did:plc:rex' });
	expect(resolveSite('sam.example.org', '/.well-known/atproto-did', deps)).toEqual({ kind: 'unknown' });
});

test('in development the loopback addresses are the platform', () => {
	const local = { ...deps, platformHost: 'localhost', platformOrigin: 'http://localhost:5173', loopback: true };
	expect(resolveSite('127.0.0.1:5173', '/', local)).toMatchObject({ kind: 'serve', site: { kind: 'platform' } });
});

test("the platform's sources are added to the directives they belong to, and no other", () => {
	const policy = "default-src 'self'; script-src 'self' 'nonce-abc'; object-src 'none'";
	expect(extendCsp(policy, { 'script-src': ['https://a.example'], 'frame-src': ['https://b.example'], 'connect-src': [] })).toBe(
		"default-src 'self'; script-src 'self' 'nonce-abc' https://a.example; object-src 'none'; frame-src 'self' https://b.example"
	);
});

test('cookies are host-only: __Host- on https, never a Domain, always path /, HttpOnly, Lax', () => {
	for (const name of ['session', 'login', 'handoff'] as const) {
		expect(cookieName(name, true)).toBe(`__Host-dp_${name}`);
		expect(cookieName(name, false)).toBe(`dp_${name}`);
		const options = cookieOptions(name, true);
		expect(options).toMatchObject({ path: '/', secure: true, httpOnly: true, sameSite: 'lax' });
		expect(options).not.toHaveProperty('domain');
	}
});

test('returnTo is a path on this host or the fallback', () => {
	expect(safeReturnTo('/g/bonfire?tab=posts')).toBe('/g/bonfire?tab=posts');
	for (const bad of ['//evil.example', 'https://meadow.dogpark.space/', '/\\evil.example', 'javascript:alert(1)', '', null, `/${'a'.repeat(2001)}`]) {
		expect(safeReturnTo(bad, '/home')).toBe('/home');
	}
});
