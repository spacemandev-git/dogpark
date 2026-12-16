/** The home's record of visitors against a real Postgres: a block outlives their next visit, and a host block is one row. */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '#lib/server/db/testing.ts';
import { createHomeStore } from './home-store.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('federation_home');
});
afterAll(() => t.drop());

const ANA = { did: 'did:plc:ana', handle: 'ana.example.org', displayName: 'Ana', app: 'did:web:dogpark.space', pdsHost: 'pds.example.org', termsVersion: '2026-12-15' };

test('a visit keeps a block, and an account here is told apart', async () => {
	const store = createHomeStore(t.sql);
	await store.block('did:plc:ana', null, 1_000);
	await store.seen(ANA, 2_000);
	expect(await store.person('did:plc:ana')).toMatchObject({ handle: 'ana.example.org', blockedAt: 1_000, lastSeen: 2_000 });
	await store.unblock('did:plc:ana');
	expect((await store.recent(10)).map((p) => [p.did, p.blockedAt])).toEqual([['did:plc:ana', null]]);

	await t.sql`INSERT INTO accounts (did, handle, is_suspended, suspended_at) VALUES ('did:plc:here', 'here.test', true, now())`;
	expect(await store.localAccount('did:plc:here')).toEqual({ suspended: true });
	expect(await store.localAccount('did:plc:ana')).toBeNull();

	await store.blockHost('pds.example.org', 'not-an-account', 3_000);
	await store.blockHost('pds.example.org', null, 4_000);
	expect(await store.blockedHosts()).toEqual([{ host: 'pds.example.org', blockedAt: 3_000 }]);
	await store.unblockHost('pds.example.org');
	expect(await store.blockedHosts()).toEqual([]);
});
