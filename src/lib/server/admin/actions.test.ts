/**
 * What a site admin may do to an account, against a real Postgres: each action and its audit row
 * commit together or not at all, and a suspension ends everything that could act for the account.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { completeSignIn } from '../core/signin.ts';
import { createSession, getSessionUser } from '../core/sessions.ts';
import type { PdsAdmin } from '../atproto/pds-admin.ts';
import { onSignedOut, onSuspensionChanged, type SignedOut } from '../social/identity/signed-out.ts';
import { AdminActionError, disableInvite, issueInvite, restoreAccount, signOutEverywhere, suspendAccount } from './actions.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('admin_actions');
});
afterAll(() => t.drop());

let n = 0;
async function account(admin = false) {
	n++;
	const did = `did:plc:admintest${String(n).padStart(15, '0')}`;
	const policy = { trustedEmailIssuers: ['https://pds.test'], adminEmails: admin ? [`a${n}@example.com`] : [], adminDids: [] };
	const { account } = await completeSignIn(t.sql, { did, handle: `a${n}.pack.dogpark.space`, pdsUrl: 'https://pds.test', issuer: 'https://pds.test', email: `a${n}@example.com`, emailConfirmed: true }, policy);
	return account;
}
const auditOf = async (id: string) => [
	...(await t.sql<{ action: string; actorId: string }[]>`SELECT action, actor_id FROM admin_audit WHERE target_account_id = ${id} ORDER BY created_at`)
];

test('suspending ends every session, the hand-off codes and the OAuth session, and is audited with it', async () => {
	const admin = await account(true);
	const target = await account();
	const { token } = await createSession(t.sql, target, { host: 'bonfire.dogpark.space' });
	await createSession(t.sql, target, { host: 'dogpark.space' });
	await t.sql`INSERT INTO handoff_codes (code_hash, account_id, host, binding_hash, return_to, expires_at) VALUES ('h', ${target.id}, 'bonfire.dogpark.space', 'b', '/', now() + interval '1 minute')`;
	await t.sql`INSERT INTO oauth_sessions (did, value) VALUES (${target.did}, 'sealed')`;
	const heard: SignedOut[] = [];
	const stop = onSignedOut((e) => void heard.push(e));
	// What they wrote is hidden, and shown again, when this is heard.
	let suspensions = 0;
	const stopSuspensions = onSuspensionChanged(() => void suspensions++);
	const revoked: string[] = [];

	const { sessionsEnded } = await suspendAccount(t.sql, { actorId: admin.id, accountId: target.id, reason: 'spam' }, { revokeOAuth: async (did) => void revoked.push(did) });
	stop();

	expect(sessionsEnded).toBe(2);
	expect(await getSessionUser(t.sql, token, 'bonfire.dogpark.space')).toBeNull();
	expect((await t.sql`SELECT 1 FROM handoff_codes WHERE account_id = ${target.id}`).length).toBe(0);
	expect((await t.sql`SELECT 1 FROM oauth_sessions WHERE did = ${target.did}`).length).toBe(0);
	expect(revoked).toEqual([target.did]);
	expect(heard).toEqual([{ did: target.did, sessionId: null }]);
	expect(suspensions).toBe(1);
	expect(await auditOf(target.id)).toEqual([{ action: 'account.suspend', actorId: admin.id }]);

	await restoreAccount(t.sql, { actorId: admin.id, accountId: target.id });
	expect(suspensions).toBe(2);
	stopSuspensions();
	expect((await auditOf(target.id)).map((a) => a.action)).toEqual(['account.suspend', 'account.restore']);
});

test('a refused action changes nothing and leaves no audit row', async () => {
	const admin = await account(true);
	const other = await account(true);
	const target = await account();
	const refusals: [() => Promise<unknown>, string][] = [
		[() => suspendAccount(t.sql, { actorId: admin.id, accountId: target.id, reason: '  ' }), 'invalid'],
		[() => suspendAccount(t.sql, { actorId: admin.id, accountId: admin.id, reason: 'x' }), 'self'],
		[() => suspendAccount(t.sql, { actorId: admin.id, accountId: other.id, reason: 'x' }), 'is_admin'],
		[() => suspendAccount(t.sql, { actorId: admin.id, accountId: 'not-a-uuid', reason: 'x' }), 'not_found'],
		[() => restoreAccount(t.sql, { actorId: admin.id, accountId: target.id }), 'no_change'],
		[() => signOutEverywhere(t.sql, { actorId: admin.id, accountId: target.id }), 'no_change']
	];
	for (const [attempt, code] of refusals) {
		const err = await attempt().catch((e: unknown) => e);
		expect(err).toBeInstanceOf(AdminActionError);
		expect((err as AdminActionError).code).toBe(code as AdminActionError['code']);
	}
	const [row] = await t.sql<{ isSuspended: boolean }[]>`SELECT is_suspended FROM accounts WHERE id = ${target.id}`;
	expect(row!.isSuspended).toBe(false);
	expect((await t.sql`SELECT 1 FROM admin_audit WHERE actor_id = ${admin.id}`).length).toBe(0);
});

test('invite codes: made at the PDS, recorded and audited here; a failed record disables the code again', async () => {
	const admin = await account(true);
	const disabled: string[] = [];
	const pds = {
		createInviteCode: async () => `pds-test-${n}-${disabled.length}`,
		disableInviteCodes: async (codes: string[]) => void disabled.push(...codes)
	} as unknown as PdsAdmin;
	const code = await issueInvite(t.sql, pds, { actorId: admin.id, useCount: 1, note: 'for the meetup' });
	await disableInvite(t.sql, pds, { actorId: admin.id, code });
	expect(disabled).toEqual([code]);
	const actions = await t.sql<{ action: string }[]>`SELECT action FROM admin_audit WHERE actor_id = ${admin.id} ORDER BY created_at`;
	expect(actions.map((a) => a.action)).toEqual(['invite.create', 'invite.disable']);

	// The same code again cannot be recorded (primary key): it must not be left working at the PDS.
	const again = { ...pds, createInviteCode: async () => code } as PdsAdmin;
	await expect(issueInvite(t.sql, again, { actorId: admin.id, useCount: 1 })).rejects.toThrow();
	expect(disabled).toEqual([code, code]);
	await expect(issueInvite(t.sql, pds, { actorId: admin.id, useCount: 0 })).rejects.toBeInstanceOf(AdminActionError);
});
