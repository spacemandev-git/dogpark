import { describe, expect, test } from 'bun:test';
import { createSealer } from './seal.ts';

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';

describe('sealing', () => {
	const sealer = createSealer(SECRET);

	test('round-trips, and never shows the plaintext', () => {
		const sealed = sealer.seal('oauth-session', 'did:plc:abc', '{"access_token":"secret-token"}');
		expect(sealed.startsWith('v1.')).toBe(true);
		expect(sealed).not.toContain('secret-token');
		expect(sealer.open('oauth-session', 'did:plc:abc', sealed)).toBe('{"access_token":"secret-token"}');
	});

	test('does not open under another row, purpose or secret', () => {
		const sealed = sealer.seal('oauth-session', 'did:plc:alice', 'tokens');
		expect(sealer.open('oauth-session', 'did:plc:mallory', sealed)).toBeNull();
		expect(sealer.open('oauth-state', 'did:plc:alice', sealed)).toBeNull();
		expect(createSealer(`${SECRET}-other`).open('oauth-session', 'did:plc:alice', sealed)).toBeNull();
	});

	test('a tampered value does not open', () => {
		const sealed = sealer.seal('p', 'k', 'hello world');
		const raw = Buffer.from(sealed.slice(3), 'base64url');
		raw[14] ^= 1;
		expect(sealer.open('p', 'k', `v1.${raw.toString('base64url')}`)).toBeNull();
		expect(sealer.open('p', 'k', 'v1.')).toBeNull();
		expect(sealer.open('p', 'k', 'not sealed')).toBeNull();
	});

	test('refuses a short secret', () => {
		expect(() => createSealer('short')).toThrow(/32 characters/);
	});
});
