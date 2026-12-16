/**
 * The sign-up code endpoint's rules, against fakes of siteverify and our PDS: no code without a
 * passed check for our action on our host, a spent token is refused, and a password in the body
 * is refused before anything else happens.
 */

import { describe, expect, test } from 'bun:test';
import { createRateLimiter, mintSignupCode, type CodeDeps } from './code.ts';
import { SITEVERIFY_URL } from './turnstile.ts';

const REAL_SECRET = '0x4AAAAAAAreal-secret-for-tests';

function deps(siteverify: Record<string, unknown>, extra: Partial<CodeDeps> = {}) {
	const minted: number[] = [];
	const spent = new Set<string>();
	const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === SITEVERIFY_URL) {
			const token = new URLSearchParams(String(init?.body)).get('response')!;
			// Siteverify answers a token's second use with `timeout-or-duplicate`.
			if (spent.has(token)) return Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
			spent.add(token);
			return Response.json(siteverify);
		}
		if (url.includes('resolveHandle')) {
			return url.includes('taken.pack') ? Response.json({ did: 'did:plc:x' }) : Response.json({ error: 'InvalidRequest' }, { status: 400 });
		}
		throw new Error(`unexpected fetch ${url}`);
	}) as typeof fetch;
	const d: CodeDeps = {
		pdsUrl: 'https://pds.dogpark.space',
		handleDomain: '.pack.dogpark.space',
		turnstileSecret: REAL_SECRET,
		platformHost: 'dogpark.space',
		terms: null,
		pdsAdmin: { createInviteCode: async (n) => (minted.push(n), 'pds-code-1') },
		needsApproval: () => false,
		limiter: createRateLimiter({ max: 100, windowMs: 60_000 }),
		daily: { perAddress: createRateLimiter({ max: 100, windowMs: 60_000 }), total: createRateLimiter({ max: 100, windowMs: 60_000 }) },
		fetch: fake,
		...extra
	};
	return { d, minted };
}

const body = (o: Record<string, unknown>) => JSON.stringify(o);
const GOOD = { success: true, action: 'signup', hostname: 'dogpark.space' };

describe('a sign-up code', () => {
	test('is minted once for a passed check on our host and action; a reused token gets nothing', async () => {
		const { d, minted } = deps(GOOD);
		expect(await mintSignupCode(d, body({ name: 'Rex', token: 'tok' }), '1.2.3.4')).toEqual({
			ok: true,
			code: 'pds-code-1',
			handle: 'rex.pack.dogpark.space'
		});
		expect(await mintSignupCode(d, body({ name: 'rex', token: 'tok' }), '1.2.3.4')).toEqual({ ok: false, reason: 'failed' });
		expect(minted).toEqual([1]);
	});

	test.each([
		['a failed check', { success: false }, 'failed'],
		['another hostname', { ...GOOD, hostname: 'evil.example' }, 'wrong-host'],
		['another action', { ...GOOD, action: 'login' }, 'wrong-action'],
		['no action, with a real secret', { success: true, hostname: 'dogpark.space' }, 'wrong-action'],
		["the test keys' hostname, with a real secret", { success: true, hostname: 'example.com' }, 'wrong-action']
	] as const)('is refused for %s', async (_label, answer, reason) => {
		const { d, minted } = deps(answer);
		expect(await mintSignupCode(d, body({ name: 'rex', token: 'tok' }), null)).toEqual({ ok: false, reason });
		expect(minted).toEqual([]);
	});

	test('is refused from a country sign-up is not open to, before the token is spent', async () => {
		const { d, minted } = deps(GOOD, { needsApproval: (address) => address !== '1.2.3.4' });
		expect(await mintSignupCode(d, body({ name: 'rex', token: 'tok' }), '5.6.7.8')).toEqual({ ok: false, reason: 'needs-approval' });
		expect(await mintSignupCode(d, body({ name: 'rex', token: 'tok' }), null)).toEqual({ ok: false, reason: 'needs-approval' });
		expect(minted).toEqual([]);
		expect((await mintSignupCode(d, body({ name: 'rex', token: 'tok' }), '1.2.3.4')).ok).toBe(true);
	});

	test('needs the terms now in force, before the token is spent', async () => {
		const { d, minted } = deps(GOOD, { terms: '2026-12-15' });
		for (const terms of [undefined, '2025-01-01']) {
			expect(await mintSignupCode(d, body({ name: 'rex', token: 'tok', terms }), null)).toEqual({ ok: false, reason: 'terms' });
		}
		expect(minted).toEqual([]);
		expect((await mintSignupCode(d, body({ name: 'rex', token: 'tok', terms: '2026-12-15' }), null)).ok).toBe(true);
	});

	test("Cloudflare's always-pass test secret is accepted with the answer it gives", async () => {
		const { d } = deps({ success: true, hostname: 'example.com' }, { turnstileSecret: '1x0000000000000000000000000000000AA' });
		expect((await mintSignupCode(d, body({ name: 'rex', token: 'XXXX.DUMMY.TOKEN.XXXX' }), null)).ok).toBe(true);
	});

	test.each([
		['a password', body({ name: 'rex', token: 'tok', password: 'hunter22' }), 'password'],
		['a password under another name', body({ name: 'rex', token: 'tok', newPassword: 'x' }), 'password'],
		['an extra field', body({ name: 'rex', token: 'tok', email: 'a@b.c' }), 'bad-request'],
		['no token', body({ name: 'rex' }), 'bad-request'],
		['a token past 2048 characters', body({ name: 'rex', token: 'x'.repeat(2049) }), 'bad-token'],
		['a name that is not one', body({ name: 'no spaces', token: 'tok' }), 'invalid-name'],
		['a name already taken', body({ name: 'taken', token: 'tok' }), 'name-taken'],
		['not JSON', 'name=rex&password=x', 'bad-request']
	] as const)('is refused for a body with %s, before the token is checked', async (_label, text, reason) => {
		const { d, minted } = deps(GOOD);
		expect(await mintSignupCode(d, text, null)).toEqual({ ok: false, reason });
		expect(minted).toEqual([]);
	});

	test('is refused past the limit for one address, not for another', async () => {
		const { d } = deps(GOOD, { limiter: createRateLimiter({ max: 2, windowMs: 60_000 }) });
		const ask = (ip: string, n: number) => mintSignupCode(d, body({ name: 'rex', token: `t${ip}${n}` }), ip);
		expect((await ask('1.1.1.1', 1)).ok).toBe(true);
		expect((await ask('1.1.1.1', 2)).ok).toBe(true);
		expect(await ask('1.1.1.1', 3)).toEqual({ ok: false, reason: 'too-many' });
		expect((await ask('2.2.2.2', 1)).ok).toBe(true);
		// Another address of the same IPv6 network is the same address.
		expect((await ask('2001:db8:1:2::1', 1)).ok).toBe(true);
		expect((await ask('2001:db8:1:2:ffff::9', 2)).ok).toBe(true);
		expect(await ask('2001:db8:1:2:abcd::7', 3)).toEqual({ ok: false, reason: 'too-many' });
	});

	test('is refused past the day’s limits, and one address cannot use up the whole day', async () => {
		const daily = { perAddress: createRateLimiter({ max: 2, windowMs: 60_000 }), total: createRateLimiter({ max: 3, windowMs: 60_000 }) };
		const { d, minted } = deps(GOOD, { daily });
		let n = 0;
		const ask = async (ip: string) => {
			const r = await mintSignupCode(d, body({ name: 'rex', token: `t${n++}` }), ip);
			return r.ok ? 'ok' : r.reason;
		};
		const answers = [];
		for (const ip of ['1.1.1.1', '1.1.1.1', '1.1.1.1', '1.1.1.1', '2.2.2.2', '3.3.3.3']) answers.push(await ask(ip));
		expect(answers).toEqual(['ok', 'ok', 'full-today', 'full-today', 'ok', 'full-today']);
		expect(minted).toHaveLength(3);
	});
});
