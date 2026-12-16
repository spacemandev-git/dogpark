/** /admin/federation's blocks leave an audit row each, on the person's account page when they have one. */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { completeSignIn } from '../core/signin.ts';
import { blockHost, blockPerson, unblockHost, unblockPerson, type Blocks } from './federation.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('admin_federation');
});
afterAll(() => t.drop());

test('blocking and unblocking a person or a host is audited, with who did it', async () => {
	const policy = { trustedEmailIssuers: [], adminEmails: [], adminDids: [] };
	const sign = (did: string) => completeSignIn(t.sql, { did, handle: null, pdsUrl: null, issuer: 'https://pds.test', email: null, emailConfirmed: false }, policy);
	const { account: admin } = await sign('did:plc:fedadmin0000000000000000');
	const { account: local } = await sign('did:plc:fedlocal0000000000000000');
	const done: string[] = [];
	const blocks: Blocks = {
		blockPerson: async (did) => void done.push(`block ${did}`),
		unblockPerson: async (did) => void done.push(`unblock ${did}`),
		blockHost: async (host) => void done.push(`block ${host}`),
		unblockHost: async (host) => void done.push(`unblock ${host}`)
	};

	await blockPerson(t.sql, blocks, { actorId: admin.id, did: local.did });
	await blockPerson(t.sql, blocks, { actorId: admin.id, did: 'did:plc:visitor00000000000000000' });
	await unblockPerson(t.sql, blocks, { actorId: admin.id, did: local.did });
	await blockHost(t.sql, blocks, { actorId: admin.id, host: 'spam.example' });
	await unblockHost(t.sql, blocks, { actorId: admin.id, host: 'spam.example' });
	expect(done).toHaveLength(5);

	const rows = await t.sql<{ action: string; actorId: string; targetAccountId: string | null; detail: Record<string, string> }[]>`
		SELECT action, actor_id, target_account_id, detail FROM admin_audit WHERE action LIKE 'federation.%' ORDER BY created_at, action
	`;
	expect(rows.map((r) => [r.action, r.actorId, r.targetAccountId, r.detail.did ?? r.detail.host])).toEqual([
		['federation.block', admin.id, local.id, local.did],
		['federation.block', admin.id, null, 'did:plc:visitor00000000000000000'],
		['federation.unblock', admin.id, local.id, local.did],
		['federation.block-host', admin.id, null, 'spam.example'],
		['federation.unblock-host', admin.id, null, 'spam.example']
	]);
});
