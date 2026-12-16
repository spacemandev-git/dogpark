import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { JoseKey } from '@atproto/jwk-jose';
import type { InternalStateData, Session } from '@atproto/oauth-client';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { createSealer } from './seal.ts';
import { createPgLock, createSessionStore, createStateStore } from './stores.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('atproto_stores');
});
afterAll(() => t.drop());

const sealer = createSealer('stores-test-secret-0123456789abcdef0123');

async function stateData(): Promise<InternalStateData> {
	return {
		iss: 'https://pds.example.com',
		dpopKey: await JoseKey.generate(['ES256']),
		authMethod: { method: 'none' },
		verifier: 'pkce-verifier',
		appState: '{"x":1}'
	};
}

describe('state store', () => {
	test('stores sealed, gives back a working DPoP key, deletes', async () => {
		const store = createStateStore(t.sql, sealer);
		const data = await stateData();
		await store.set('state-1', data);

		const [row] = await t.sql<{ value: string }[]>`SELECT value FROM oauth_states WHERE key = 'state-1'`;
		expect(row.value.startsWith('v1.')).toBe(true);
		expect(row.value).not.toContain('pkce-verifier');
		expect(row.value).not.toContain(String((data.dpopKey.privateJwk as { d: string }).d));

		const back = await store.get('state-1');
		expect(back?.verifier).toBe('pkce-verifier');
		expect(back?.appState).toBe('{"x":1}');
		expect(back?.dpopKey.publicJwk).toEqual(data.dpopKey.publicJwk);
		// The key still signs: the library will use it for DPoP proofs.
		const jwt = await back!.dpopKey.createJwt({ alg: 'ES256' }, { iat: 1 });
		expect(jwt.split('.')).toHaveLength(3);

		await store.del('state-1');
		expect(await store.get('state-1')).toBeUndefined();
	});

	test('expired states are not returned and are swept', async () => {
		const store = createStateStore(t.sql, sealer);
		await store.set('old', await stateData());
		await t.sql`UPDATE oauth_states SET expires_at = now() - interval '1 second' WHERE key = 'old'`;
		expect(await store.get('old')).toBeUndefined();
		expect(await store.purge()).toBe(1);
		await store.set('old-2', await stateData());
		await t.sql`UPDATE oauth_states SET expires_at = now() - interval '1 second' WHERE key = 'old-2'`;
		await store.set('fresh', await stateData()); // starting a sign-in sweeps
		const keys = (await t.sql<{ key: string }[]>`SELECT key FROM oauth_states`).map((r) => r.key);
		expect(keys).toEqual(['fresh']);
	});

	test('a row moved to another key does not open', async () => {
		const store = createStateStore(t.sql, sealer);
		await store.set('a', await stateData());
		await t.sql`INSERT INTO oauth_states (key, value, expires_at) SELECT 'b', value, expires_at FROM oauth_states WHERE key = 'a'`;
		expect(await store.get('b')).toBeUndefined();
	});

	test('an oversized key is not even looked up', async () => {
		expect(await createStateStore(t.sql, sealer).get('x'.repeat(500))).toBeUndefined();
	});
});

describe('session store', () => {
	test('round-trips, upserts, and is bound to the DID', async () => {
		const store = createSessionStore(t.sql, sealer);
		const session: Session = {
			dpopKey: await JoseKey.generate(['ES256']),
			authMethod: { method: 'private_key_jwt', kid: 'k1' },
			tokenSet: {
				iss: 'https://bsky.social',
				sub: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa',
				aud: 'https://puffball.us-east.host.bsky.network',
				scope: 'atproto account:email',
				access_token: 'access-secret',
				refresh_token: 'refresh-secret',
				token_type: 'DPoP'
			}
		};
		await store.set(session.tokenSet.sub, session);
		await store.set(session.tokenSet.sub, { ...session, tokenSet: { ...session.tokenSet, access_token: 'access-2' } });

		const rows = await t.sql<{ did: string; value: string }[]>`SELECT did, value FROM oauth_sessions`;
		expect(rows).toHaveLength(1);
		expect(rows[0].value).not.toContain('refresh-secret');

		const back = await store.get(session.tokenSet.sub);
		expect(back?.tokenSet.access_token).toBe('access-2');
		expect(back?.tokenSet.iss).toBe('https://bsky.social');
		expect(back?.authMethod).toEqual({ method: 'private_key_jwt', kid: 'k1' });

		// Someone with database access copies Alice's tokens onto their own DID's row: useless.
		await t.sql`INSERT INTO oauth_sessions (did, value) SELECT 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', value FROM oauth_sessions`;
		expect(await store.get('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb')).toBeUndefined();

		await store.del(session.tokenSet.sub);
		expect(await store.get(session.tokenSet.sub)).toBeUndefined();
	});
});

describe('refresh lock', () => {
	test('one holder at a time per name; other names run alongside', async () => {
		const lock = createPgLock(t.sql);
		const events: string[] = [];
		const other = Promise.withResolvers<void>();
		const hold = (label: string, name: string, during: () => Promise<unknown>) =>
			lock(name, async () => {
				events.push(`${label} in`);
				await during();
				events.push(`${label} out`);
				return label;
			});
		// a and b want one name and hold it until c, under another, is done: had c to wait, none would finish.
		const results = await Promise.all([
			hold('a', 'did:1', () => other.promise),
			hold('b', 'did:1', () => other.promise),
			hold('c', 'did:2', async () => other.resolve())
		]);
		expect(results).toEqual(['a', 'b', 'c']);
		const ab = events.filter((e) => !e.startsWith('c'));
		expect([['a in', 'a out', 'b in', 'b out'], ['b in', 'b out', 'a in', 'a out']]).toContainEqual(ab);
	});

	test('a failing body still releases the lock', async () => {
		const lock = createPgLock(t.sql);
		await expect(lock('did:3', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
		expect(await lock('did:3', () => 'again')).toBe('again');
	});
});
