/**
 * The Postgres store of what people added from other deployments: a row per person, community and
 * group, refreshed in place, and gone with the account.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { createPgFederationStore } from './app-store.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('federation_app');
	await t.sql`INSERT INTO accounts (did, handle) VALUES ('did:plc:ana', 'ana.test')`;
});
afterAll(() => t.drop());

const row = (groupDid: string, addedAt: number) => ({
	memberDid: 'did:plc:ana',
	scope: '',
	home: 'oniondao.dev',
	groupDid,
	handle: `${groupDid.slice(8)}.groups.oniondao.dev`,
	name: 'Gardeners',
	avatar: '',
	communityHost: null,
	communityName: null,
	addedAt
});

test('keeps what a person added, refreshes it, and forgets it with the account', async () => {
	const store = createPgFederationStore(t.sql);
	await store.putGroup(row('did:plc:one', 1_000));
	await store.putGroup(row('did:plc:two', 2_000));
	await store.putGroup({ ...row('did:plc:one', 3_000), name: 'Allotments' });
	await store.refreshGroup('oniondao.dev', 'did:plc:two', { handle: 'two.example', name: 'Two', avatar: '/remote/oniondao.dev/avatars/x' });
	await store.acceptTerms('did:plc:ana', 'oniondao.dev', '2026-12-15', 5_000);

	const groups = await store.groupsOf('did:plc:ana', '');
	expect(groups.map((g) => [g.groupDid, g.name, g.addedAt])).toEqual([
		['did:plc:two', 'Two', 2_000],
		['did:plc:one', 'Allotments', 1_000]
	]);
	expect(await store.groupsOf('did:plc:ana', 'another-community')).toEqual([]);
	expect(await store.homesOf('did:plc:ana')).toEqual(['oniondao.dev']);
	expect(await store.termsOf('did:plc:ana', 'oniondao.dev')).toBe('2026-12-15');
	expect(await store.removeGroup('did:plc:ana', '', 'did:plc:one')).toBe(true);

	await t.sql`DELETE FROM accounts WHERE did = 'did:plc:ana'`;
	expect(await store.groupsOf('did:plc:ana', '')).toEqual([]);
	expect(await store.termsOf('did:plc:ana', 'oniondao.dev')).toBeNull();
});
