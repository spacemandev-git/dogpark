/**
 * Accounts, sessions and the hand-off, against a real Postgres: who becomes a site admin at sign-in,
 * that a session is good on its own host only, that a hand-off code is single-use, short-lived and
 * bound to one host and one browser, and that a suspended account is out at once.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { hashBinding, bindingToken } from '../atproto/binding.ts';
import { issueHandoff, redeemHandoff } from './handoff.ts';
import { createSession, getSessionUser, SuspendedError } from './sessions.ts';
import { completeSignIn } from './signin.ts';
import { acceptTerms } from './terms.ts';
import type { SignInIdentity, SignInPolicy } from './types.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('core');
});
afterAll(() => t.drop());

const OURS = 'https://pds.dogpark.space';
const policy: SignInPolicy = { trustedEmailIssuers: [OURS], adminEmails: ['boss@dogpark.space'], adminDids: ['did:plc:namedadmin00000000000000'] };

let n = 0;
function identity(over: Partial<SignInIdentity> = {}): SignInIdentity {
	n++;
	return { did: `did:plc:coretest${String(n).padStart(16, '0')}`, handle: `p${n}.pack.dogpark.space`, pdsUrl: OURS, issuer: OURS, email: `p${n}@example.com`, emailConfirmed: true, ...over };
}

const BONFIRE = 'bonfire.dogpark.space';
const MEADOW = 'meadow.dogpark.space';

test('sign-in makes the account once, keeps it current, and names site admins only on trusted word', async () => {
	const first = identity();
	const made = await completeSignIn(t.sql, first, policy);
	const again = await completeSignIn(t.sql, { ...first, handle: 'renamed.pack.dogpark.space' }, policy);
	expect(made.created).toBe(true);
	expect(again.created).toBe(false);
	expect(again.account.id).toBe(made.account.id);
	expect(again.account.handle).toBe('renamed.pack.dogpark.space');

	// The admin email, but confirmed by a server we do not believe: not an admin, and the email is not verified.
	const untrusted = await completeSignIn(t.sql, identity({ email: 'boss@dogpark.space', issuer: 'https://my-own-pds.example' }), policy);
	expect(untrusted.account.isSiteAdmin).toBe(false);
	expect(untrusted.account.emailVerified).toBe(false);

	const byEmail = await completeSignIn(t.sql, identity({ email: 'Boss@DogPark.space' }), policy);
	const byDid = await completeSignIn(t.sql, identity({ did: 'did:plc:namedadmin00000000000000', email: null, issuer: 'https://anywhere.example' }), policy);
	expect([byEmail.promoted, byDid.promoted]).toEqual([true, true]);
	const audit = await t.sql<{ action: string; targetAccountId: string }[]>`SELECT action, target_account_id FROM admin_audit WHERE action = 'admin.bootstrap'`;
	expect(audit.map((a) => a.targetAccountId).sort()).toEqual([byEmail.account.id, byDid.account.id].sort());
});

test('a session is good on the host it was made for, and nowhere else', async () => {
	const { account } = await completeSignIn(t.sql, identity(), policy);
	const { token } = await createSession(t.sql, account, { host: BONFIRE });
	expect((await getSessionUser(t.sql, token, BONFIRE))?.id).toBe(account.id);
	expect(await getSessionUser(t.sql, token, MEADOW)).toBeNull();
	expect(await getSessionUser(t.sql, token, 'dogpark.space')).toBeNull();
});

test('a hand-off code works once, for a minute, at its host, in the browser that started', async () => {
	const { account } = await completeSignIn(t.sql, identity(), policy);
	const browser = bindingToken(undefined);
	const issue = (host = BONFIRE) => issueHandoff(t.sql, { accountId: account.id, host, bindingHash: hashBinding(browser), returnTo: '/home' });

	const good = await issue();
	expect(await redeemHandoff(t.sql, { code: good, host: BONFIRE, bindingToken: browser })).toEqual({ ok: true, accountId: account.id, returnTo: '/home' });
	// Used twice.
	expect(await redeemHandoff(t.sql, { code: good, host: BONFIRE, bindingToken: browser })).toEqual({ ok: false, reason: 'unknown' });

	// At another community: refused, and gone, so it cannot then be taken to the right one.
	const carried = await issue();
	expect(await redeemHandoff(t.sql, { code: carried, host: MEADOW, bindingToken: browser })).toEqual({ ok: false, reason: 'wrong-host' });
	expect((await redeemHandoff(t.sql, { code: carried, host: BONFIRE, bindingToken: browser })).ok).toBe(false);

	// In another browser, or with none.
	const elsewhere = await issue();
	expect(await redeemHandoff(t.sql, { code: elsewhere, host: BONFIRE, bindingToken: bindingToken(undefined) })).toEqual({ ok: false, reason: 'other-browser' });
	expect(await redeemHandoff(t.sql, { code: await issue(), host: BONFIRE, bindingToken: undefined })).toEqual({ ok: false, reason: 'other-browser' });

	// After a minute.
	const old = await issue();
	await t.sql`UPDATE handoff_codes SET expires_at = now() - interval '1 second'`;
	expect(await redeemHandoff(t.sql, { code: old, host: BONFIRE, bindingToken: browser })).toEqual({ ok: false, reason: 'expired' });

	// A custom domain is a host like any other.
	const custom = await issue('bonfire.example.org');
	expect((await redeemHandoff(t.sql, { code: custom, host: 'bonfire.example.org', bindingToken: browser })).ok).toBe(true);
	expect(await redeemHandoff(t.sql, { code: 'x'.repeat(43), host: BONFIRE, bindingToken: browser })).toEqual({ ok: false, reason: 'unknown' });
});

test('accepting the terms is recorded with its first date, kept by later sign-ins, and seen by the next request', async () => {
	const who = identity();
	const { account } = await completeSignIn(t.sql, who, policy);
	const { token } = await createSession(t.sql, account, { host: 'dogpark.space' });
	expect((await getSessionUser(t.sql, token, 'dogpark.space'))?.termsVersion).toBeNull();

	await acceptTerms(t.sql, account.id, '2026-12-15');
	expect((await getSessionUser(t.sql, token, 'dogpark.space'))?.termsVersion).toBe('2026-12-15');
	const first = (await completeSignIn(t.sql, who, policy)).account;
	expect(first.termsVersion).toBe('2026-12-15');
	await acceptTerms(t.sql, account.id, '2026-12-15');
	expect((await completeSignIn(t.sql, who, policy)).account.termsAcceptedAt).toEqual(first.termsAcceptedAt);
});

test('a suspended account is out at once: its sessions stop working and no new one starts', async () => {
	const { account } = await completeSignIn(t.sql, identity(), policy);
	const { token } = await createSession(t.sql, account, { host: BONFIRE });
	await t.sql`UPDATE accounts SET is_suspended = true, suspended_at = now() WHERE id = ${account.id}`;
	expect(await getSessionUser(t.sql, token, BONFIRE)).toBeNull();
	expect((await t.sql`SELECT 1 FROM sessions WHERE account_id = ${account.id}`).length).toBe(0);
	const [suspended] = await t.sql<{ id: string; isSuspended: boolean }[]>`SELECT id, is_suspended FROM accounts WHERE id = ${account.id}`;
	await expect(createSession(t.sql, suspended!, { host: BONFIRE })).rejects.toBeInstanceOf(SuspendedError);
});
