/**
 * Sessions on a community's own domain, against a real Postgres and the real domain checks: a
 * session there is good only while the domain row it was made under is the verified one and its
 * last recheck passed, and removing or losing the domain ends it with the host's hand-off codes.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createCommunities, createDomains, createProvisioner, type CommunityService, type Domains } from '@dogpark/communities';
import { FakeCertificates, fakeClock, FakeDns, FakeGroupHost } from '@dogpark/communities/testing';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { asSeenOnOwnDomain } from './accounts.ts';
import { issueHandoff } from './handoff.ts';
import { createSession, getSessionUser } from './sessions.ts';
import { completeSignIn } from './signin.ts';

const HOUR = 60 * 60 * 1000;
let t: TestDb;
let svc: CommunityService;
let domains: Domains;
const clock = fakeClock();
const dns = new FakeDns();
const target = { cnames: ['communities.dogpark.space'], addresses: ['203.0.113.7'] };

beforeAll(async () => {
	t = await createTestDb('sessions');
	svc = await createCommunities({ db: t.sql, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space', now: clock.now });
	domains = createDomains(svc, { dns, certificates: new FakeCertificates(), target });
});
afterAll(() => t.drop());

let n = 0;
async function communityWith(host: string) {
	const { community } = await svc.create({ slug: `own-${++n}`, name: 'Own', accent: '#caffbf', createdBy: `did:plc:maker${n}` });
	await createProvisioner(svc, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.space' }).advance(community.id);
	const { domain } = await domains.add(community.id, host);
	dns.txtRecords.set(`_dogpark-challenge.${host}`, [`dogpark-verify=${domain.token}`]);
	dns.cnames.set(host, 'communities.dogpark.space');
	expect(await domains.verify(domain.id)).toMatchObject({ ok: true });
	return { cid: community.id, domainId: domain.id };
}

async function person() {
	const did = `did:plc:visitor${String(++n).padStart(18, '0')}`;
	const { account } = await completeSignIn(t.sql, { did, handle: null, pdsUrl: null, issuer: 'https://pds.test', email: null, emailConfirmed: false }, { trustedEmailIssuers: [], adminEmails: [], adminDids: [] });
	return account;
}

test('a session on an own domain stops at the first missed recheck and works again once one passes', async () => {
	const host = 'club.example.org';
	const { domainId } = await communityWith(host);
	const account = await person();
	const { token } = await createSession(t.sql, account, { host, domainId });
	expect((await getSessionUser(t.sql, token, host, domainId))?.id).toBe(account.id);
	// Without the domain's row, the same cookie at the same host is nobody's.
	expect(await getSessionUser(t.sql, token, host, null)).toBeNull();

	dns.cnames.delete(host);
	clock.advance(6 * HOUR);
	await domains.recheck();
	expect(await getSessionUser(t.sql, token, host, domainId)).toBeNull();

	dns.cnames.set(host, 'communities.dogpark.space');
	clock.advance(6 * HOUR);
	await domains.recheck();
	expect((await getSessionUser(t.sql, token, host, domainId))?.id).toBe(account.id);
});

test('DNS that will not answer for more than a day counts as a miss', async () => {
	const host = 'quiet.example.org';
	const { domainId } = await communityWith(host);
	const { token } = await createSession(t.sql, await person(), { host, domainId });
	dns.down = true;
	clock.advance(6 * HOUR);
	await domains.recheck();
	expect(await getSessionUser(t.sql, token, host, domainId)).not.toBeNull();
	clock.advance(24 * HOUR);
	await domains.recheck();
	dns.down = false;
	expect(await getSessionUser(t.sql, token, host, domainId)).toBeNull();
});

test('removing a domain ends its sessions and hand-off codes, and the next holder of the name gets none of them', async () => {
	const host = 'sold.example.org';
	const first = await communityWith(host);
	const account = await person();
	const { token } = await createSession(t.sql, account, { host, domainId: first.domainId });
	await issueHandoff(t.sql, { accountId: account.id, host, bindingHash: 'a'.repeat(64), returnTo: '/' });
	// A session on the platform's own host is left alone.
	const platform = await createSession(t.sql, account, { host: 'dogpark.space' });

	await domains.remove(first.domainId);
	const [left] = await t.sql`SELECT (SELECT count(*)::int FROM sessions WHERE host = ${host}) AS sessions, (SELECT count(*)::int FROM handoff_codes WHERE host = ${host}) AS codes`;
	expect(left).toEqual({ sessions: 0, codes: 0 });
	expect(await getSessionUser(t.sql, platform.token, 'dogpark.space')).not.toBeNull();

	// Even a row put back by hand, as if left from before, is not revived by a new claim.
	const second = await communityWith(host);
	await t.sql`INSERT INTO sessions (account_id, token_hash, host, expires_at) SELECT ${account.id}, token_hash || 'x', ${host}, now() + interval '1 day' FROM sessions WHERE id = ${platform.id}`;
	expect(await getSessionUser(t.sql, token, host, second.domainId)).toBeNull();
});

test('a domain that finally fails its rechecks ends its sessions', async () => {
	const host = 'lapsed.example.org';
	const { domainId } = await communityWith(host);
	await createSession(t.sql, await person(), { host, domainId });
	dns.txtRecords.delete(`_dogpark-challenge.${host}`);
	for (let i = 0; i < 20 && svc.siteFor(host).kind !== 'unknown'; i++) {
		clock.advance(6 * HOUR);
		await domains.recheck();
	}
	expect(svc.siteFor(host)).toEqual({ kind: 'unknown' });
	const [left] = await t.sql`SELECT count(*)::int AS n FROM sessions WHERE host = ${host}`;
	expect(left!.n).toBe(0);
});

test('what an own domain learns of the person signed in there leaves out their email and what they run', () => {
	const user = { id: 'a', did: 'did:plc:x', handle: 'x.test', name: 'X', email: 'x@example.org', emailVerified: true, isSiteAdmin: true, avatarVersion: 2, termsVersion: '2026-12-15', sessionId: 's' };
	expect(asSeenOnOwnDomain(user)).toEqual({ ...user, email: null, emailVerified: false, isSiteAdmin: false });
});
