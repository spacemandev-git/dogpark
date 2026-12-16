import { describe, expect, test } from 'bun:test';
import { createSafeFetch, isPublicAddress, RefusedHostError, vetHost } from './safe-fetch.ts';

describe('address classification', () => {
	test('private, loopback, link-local and friends are not public', () => {
		for (const address of [
			'127.0.0.1',
			'10.1.2.3',
			'172.16.0.1',
			'192.168.1.1',
			'169.254.169.254',
			'100.64.0.1',
			'0.0.0.0',
			'224.0.0.1',
			'::1',
			'::',
			'fe80::1',
			'fdaa:0:1::3',
			'::ffff:127.0.0.1',
			'::ffff:10.0.0.1',
			'64:ff9b::7f00:1',
			'2002:7f00:1::',
			'3fff::1',
			'192.88.99.1',
			'not-an-ip'
		]) {
			expect(isPublicAddress(address)).toBe(false);
		}
	});

	test('ordinary internet addresses are', () => {
		for (const address of ['1.1.1.1', '104.18.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) {
			expect(isPublicAddress(address)).toBe(true);
		}
	});
});

describe('vetHost', () => {
	const resolveTo = (addresses: string[]) => async () => addresses;

	test('refuses internal names, odd ports, credentials and other schemes', async () => {
		for (const url of [
			'http://localhost/x',
			'https://pds.internal/x',
			'https://intranet/x',
			'https://pds.example.com:2583/x',
			'https://user:pw@pds.example.com/x',
			'file:///etc/passwd',
			'https://127.0.0.1/x',
			'https://[::1]/x'
		]) {
			await expect(vetHost(new URL(url), resolveTo(['1.1.1.1']))).rejects.toBeInstanceOf(RefusedHostError);
		}
	});

	test('one private answer among public ones is enough to refuse', async () => {
		await expect(vetHost(new URL('https://rebind.example.com/'), resolveTo(['1.1.1.1', '10.0.0.5']))).rejects.toThrow(
			/public internet/
		);
		expect(await vetHost(new URL('https://pds.example.com/'), resolveTo(['2606:4700::1', '1.1.1.1']))).toBe('1.1.1.1');
	});
});

describe('createSafeFetch', () => {
	test('trusted hosts are called as configured, however private', async () => {
		const seen: string[] = [];
		const safe = createSafeFetch({
			trustedHosts: ['localhost:2583'],
			fetch: async (input) => {
				seen.push(input instanceof Request ? input.url : String(input));
				return new Response('{}');
			}
		});
		await safe('http://localhost:2583/xrpc/_health');
		expect(seen).toEqual(['http://localhost:2583/xrpc/_health']);
	});

	test('untrusted private hosts never reach the network', async () => {
		let called = false;
		const safe = createSafeFetch({
			trustedHosts: [],
			resolve: async () => ['10.0.0.1'],
			fetch: async () => {
				called = true;
				return new Response('{}');
			}
		});
		await expect(safe('https://evil.example.com/.well-known/did.json')).rejects.toBeInstanceOf(RefusedHostError);
		await expect(safe('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(RefusedHostError);
		expect(called).toBe(false);
	});

	test('redirects are refused unless the caller handles them', async () => {
		const safe = createSafeFetch({
			trustedHosts: [],
			resolve: async () => ['1.1.1.1'],
			fetch: async () => new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/' } })
		});
		await expect(safe('https://pds.example.com/')).rejects.toThrow(/redirect/);
		const manual = await safe(new Request('https://pds.example.com/', { redirect: 'manual' }));
		expect(manual.status).toBe(302);
	});

	test('bodies over the limit fail when read', async () => {
		const safe = createSafeFetch({
			trustedHosts: [],
			maxBytes: 1000,
			resolve: async () => ['1.1.1.1'],
			fetch: async () => new Response('x'.repeat(5000))
		});
		const res = await safe('https://pds.example.com/big');
		await expect(res.text()).rejects.toThrow(/larger than allowed/);
	});

	test('a server that never answers is cut off', async () => {
		const safe = createSafeFetch({
			trustedHosts: [],
			timeoutMs: 50,
			resolve: async () => ['1.1.1.1'],
			fetch: (_url, init) =>
				new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
		});
		await expect(safe('https://slow.example.com/')).rejects.toThrow();
	});
});
