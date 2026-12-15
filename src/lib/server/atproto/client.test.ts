/**
 * How the platform presents itself to a PDS, checked without one: its keys (no private part is
 * ever published), which kind of client a PUBLIC_URL makes, and what may be typed in.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { createAppOAuth } from './client.ts';
import { parseEmailCode, parseIdentifier } from './input.ts';
import { parseClientKeys } from './keys.ts';
import { clientMetadataFor } from './metadata.ts';

function privateJwk(kid: string) {
	const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	return { ...privateKey.export({ format: 'jwk' }), kid, alg: 'ES256' };
}

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('atproto_client');
});
afterAll(() => t.drop());

test('the published JWKS has public members only, and keys that would not work are refused', async () => {
	const set = await parseClientKeys(JSON.stringify({ keys: [privateJwk('new'), privateJwk('old')] }));
	expect(set.keys.map((k) => k.kid)).toEqual(['new', 'old']);
	for (const key of set.jwks.keys) expect(Object.keys(key).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y']);

	await expect(parseClientKeys('not json')).rejects.toThrow(/not valid JSON/);
	const { d: _d, ...publicOnly } = privateJwk('k');
	await expect(parseClientKeys(JSON.stringify(publicOnly))).rejects.toThrow(/private key/);
	await expect(parseClientKeys(JSON.stringify({ keys: [privateJwk('a'), privateJwk('a')] }))).rejects.toThrow(/same kid/);
});

test('https is a confidential client with a key; http on localhost a loopback one returning to 127.0.0.1; nothing else', async () => {
	const base = { appSecret: 'client-test-secret-0123456789abcdef0123', pdsUrl: 'https://pds.dogpark.space', plcUrl: 'https://plc.directory' };
	const https = await createAppOAuth(t.sql, { ...base, publicUrl: 'https://dogpark.space', privateJwk: JSON.stringify(privateJwk('k')), production: true });
	expect(https.client.clientMetadata).toMatchObject({
		client_id: 'https://dogpark.space/oauth/client-metadata.json',
		redirect_uris: ['https://dogpark.space/auth/callback', 'https://dogpark.space/account/handle/callback'],
		token_endpoint_auth_method: 'private_key_jwt',
		dpop_bound_access_tokens: true
	});
	expect(clientMetadataFor('http://localhost:5173').redirect_uris).toEqual([
		'http://127.0.0.1:5173/auth/callback',
		'http://127.0.0.1:5173/account/handle/callback'
	]);

	await expect(createAppOAuth(t.sql, { ...base, publicUrl: 'https://dogpark.space', privateJwk: '', production: true })).rejects.toThrow(/OAUTH_PRIVATE_JWK/);
	await expect(createAppOAuth(t.sql, { ...base, publicUrl: 'http://localhost:5173', privateJwk: '', production: true })).rejects.toThrow(/https PUBLIC_URL/);
	expect(() => clientMetadataFor('http://dogpark.space')).toThrow(/https/);
});

test('what may be typed in: handles and DIDs, normalised; everything else refused before any lookup', () => {
	expect(parseIdentifier('  @Alice.Pack.Dogpark.Space ')).toEqual({ kind: 'handle', value: 'alice.pack.dogpark.space' });
	expect(parseIdentifier('did:plc:ewvi7nxzyoun6zhxrhs64oiz')).toEqual({ kind: 'did', value: 'did:plc:ewvi7nxzyoun6zhxrhs64oiz' });
	for (const bad of ['', 'alice', 'https://evil.example/x', 'alice.local', 'alice.internal', '169.254.169.254', 'did:web:127.0.0.1:2583', 'x'.repeat(5000), 42, 'alice.test']) {
		expect(parseIdentifier(bad)).toBeNull();
	}
	expect(parseIdentifier('alice.test', true)?.value).toBe('alice.test');
	expect(parseEmailCode('abcde12345')).toBe('ABCDE-12345');
	expect(parseEmailCode('<script>')).toBeNull();
});
