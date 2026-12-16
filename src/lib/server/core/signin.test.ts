/**
 * Whose word about an email is believed, and that site admin is worked out again at each sign-in:
 * a PDS that names a trusted issuer is not that issuer's PDS, and someone taken out of the
 * configuration stops being an admin.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { BlockedError, completeSignIn, isEmailTrusted, pdsBelongsToIssuer } from './signin.ts';
import type { SignInIdentity, SignInPolicy } from './types.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('signin');
});
afterAll(() => t.drop());

const OURS = 'https://pds.dogpark.space';
const BSKY = 'https://bsky.social';
const policy: SignInPolicy = { trustedEmailIssuers: [OURS, BSKY], adminEmails: ['boss@dogpark.space'], adminDids: ['did:plc:signinadmin0000000000000'] };

let n = 0;
function identity(over: Partial<SignInIdentity> = {}): SignInIdentity {
	n++;
	return { did: `did:plc:signintest${String(n).padStart(14, '0')}`, handle: null, pdsUrl: OURS, issuer: OURS, email: `p${n}@example.com`, emailConfirmed: true, ...over };
}

test("a trusted issuer vouches only for its own PDSes", () => {
	expect(pdsBelongsToIssuer('https://PDS.dogpark.space/', OURS)).toBe(true);
	expect(pdsBelongsToIssuer('https://morel.us-east.host.bsky.network', BSKY)).toBe(true);
	expect(pdsBelongsToIssuer('https://pds.attacker.example', BSKY)).toBe(false);
	expect(pdsBelongsToIssuer('https://host.bsky.network.attacker.example', BSKY)).toBe(false);
	expect(pdsBelongsToIssuer('http://morel.us-east.host.bsky.network', BSKY)).toBe(false);
	expect(pdsBelongsToIssuer('https://morel.us-east.host.bsky.network:8443', BSKY)).toBe(false);
	// Only Bluesky's issuer has other hosts; any other issuer only its own origin.
	expect(pdsBelongsToIssuer('https://a.host.bsky.network', OURS)).toBe(false);
	expect(pdsBelongsToIssuer('https://other.example', 'https://pds.selfhosted.example')).toBe(false);
	expect(pdsBelongsToIssuer(null, OURS)).toBe(false);
});

test('the admin email from a PDS that names bsky.social as its issuer is not believed', async () => {
	const forged = identity({ email: 'boss@dogpark.space', issuer: BSKY, pdsUrl: 'https://pds.attacker.example' });
	expect(isEmailTrusted(forged, policy)).toBe(false);
	const r = await completeSignIn(t.sql, forged, policy);
	expect([r.promoted, r.account.isSiteAdmin, r.account.emailVerified]).toEqual([false, false, false]);

	const real = identity({ issuer: BSKY, pdsUrl: 'https://morel.us-east.host.bsky.network' });
	expect((await completeSignIn(t.sql, real, policy)).account.emailVerified).toBe(true);
	// Our own PDS, the self-hosted first admin's path, still works.
	expect((await completeSignIn(t.sql, identity({ email: 'boss@dogpark.space' }), policy)).account.isSiteAdmin).toBe(true);
});

test('someone no longer named stops being a site admin at their next sign-in, with an audit row', async () => {
	const byEmail = identity({ email: 'boss@dogpark.space' });
	const made = await completeSignIn(t.sql, byEmail, policy);
	expect(made.account.isSiteAdmin).toBe(true);

	// Still named: nothing changes.
	expect((await completeSignIn(t.sql, byEmail, policy)).account.isSiteAdmin).toBe(true);

	const dropped = await completeSignIn(t.sql, byEmail, { ...policy, adminEmails: [] });
	expect([dropped.promoted, dropped.account.isSiteAdmin]).toEqual([false, false]);
	const audit = await t.sql<{ action: string }[]>`SELECT action FROM admin_audit WHERE target_account_id = ${made.account.id} ORDER BY created_at`;
	expect(audit.map((a) => a.action)).toEqual(['admin.bootstrap', 'admin.remove']);

	// A DID in SITE_ADMIN_DIDS keeps it whatever the email; taken out, it goes too.
	const byDid = identity({ did: 'did:plc:signinadmin0000000000000', email: null, issuer: 'https://anywhere.example', pdsUrl: 'https://anywhere.example' });
	expect((await completeSignIn(t.sql, byDid, policy)).account.isSiteAdmin).toBe(true);
	expect((await completeSignIn(t.sql, byDid, policy)).account.isSiteAdmin).toBe(true);
	expect((await completeSignIn(t.sql, byDid, { ...policy, adminDids: [] })).account.isSiteAdmin).toBe(false);
});

test('someone on the federation block lists, or on a blocked account server, is not signed in', async () => {
	const person = identity({ pdsUrl: 'https://pds.example.org' });
	await completeSignIn(t.sql, person, policy);
	await t.sql`INSERT INTO federation_people (did, first_seen, last_seen, blocked_at) VALUES (${person.did}, now(), now(), now())`;
	await expect(completeSignIn(t.sql, person, policy)).rejects.toBeInstanceOf(BlockedError);
	await t.sql`UPDATE federation_people SET blocked_at = NULL WHERE did = ${person.did}`;
	expect((await completeSignIn(t.sql, person, policy)).account.did).toBe(person.did);

	await t.sql`INSERT INTO federation_blocked_hosts (host, blocked_at) VALUES ('spam.example', now())`;
	const under = identity({ pdsUrl: 'https://pds.spam.example' });
	await expect(completeSignIn(t.sql, under, policy)).rejects.toBeInstanceOf(BlockedError);
	expect((await t.sql`SELECT 1 FROM accounts WHERE did = ${under.did}`).length).toBe(0);
	// Only that host and names under it.
	expect((await completeSignIn(t.sql, identity({ pdsUrl: 'https://notspam.example' }), policy)).created).toBe(true);
	// The operators named by DID are never locked out of their own site.
	const operator = identity({ did: 'did:plc:signinadmin0000000000000', pdsUrl: 'https://pds.spam.example' });
	expect((await completeSignIn(t.sql, operator, policy)).account.isSiteAdmin).toBe(true);
});
