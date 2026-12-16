/** The body limit and the cross-site write lock `hooks.server.ts` applies to every request. */

import { expect, test } from 'bun:test';
import { refusal, type GuardedRequest } from './request-guard.ts';

const SITE = 'https://bonfire.dogpark.space';
const MB = 1024 * 1024;

function request(over: Partial<Omit<GuardedRequest, 'headers'>> & { headers?: Record<string, string | null> } = {}) {
	const headers = new Headers();
	for (const [k, v] of Object.entries({ origin: SITE, 'content-length': '100', ...over.headers })) {
		if (v !== null) headers.set(k, v);
	}
	return refusal({ method: 'POST', pathname: '/account', siteOrigin: SITE, signedIn: true, upload: false, bodyLimit: 6 * MB, ...over, headers })?.status ?? 200;
}

test.each([
	['a body over the site limit', {}, { 'content-length': String(7 * MB) }, 413],
	['the same under /api', { pathname: '/api/me' }, { 'content-length': String(7 * MB) }, 413],
	['a chunked body', {}, { 'content-length': null, 'transfer-encoding': 'chunked' }, 411],
	['a large upload to an upload route', { pathname: '/api/media', upload: true }, { 'content-length': String(400 * MB) }, 200],
	['a large GET', { method: 'GET' }, { 'content-length': String(7 * MB) }, 200]
] as const)('body limit: %s', (_, over, headers, status) => {
	expect(request({ ...over, headers })).toBe(status);
});

test('a write from any other origin is refused, a sibling community and the platform included', () => {
	for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
		for (const signedIn of [true, false]) {
			for (const origin of ['https://evil.dogpark.space', 'https://dogpark.space', 'https://evil.example', 'null']) {
				expect(request({ method, signedIn, pathname: '/login', headers: { origin } })).toBe(403);
			}
			expect(request({ method, signedIn })).toBe(200);
		}
	}
});

test('a write with no Origin passes only signed out and outside /api, or to /xrpc', () => {
	const none = { origin: null };
	expect(request({ headers: none })).toBe(403);
	expect(request({ signedIn: false, pathname: '/api/groups', headers: none })).toBe(403);
	expect(request({ signedIn: false, pathname: '/remote/oniondao.dev/api/posts', headers: none })).toBe(403);
	expect(request({ signedIn: false, pathname: '/login', headers: none })).toBe(200);
	expect(request({ signedIn: false, pathname: '/xrpc/com.atproto.space.notifySpaceUpdate', headers: none })).toBe(200);
});
