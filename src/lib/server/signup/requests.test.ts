/**
 * Asking for an account and being let in, against a real Postgres: what is kept and for how long,
 * who may answer, and that a yes is worth exactly one account.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { PdsAdminError } from '../atproto/pds-admin.ts';
import { completeSignIn } from '../core/signin.ts';
import { createRateLimiter } from './code.ts';
import { ask, decide, DecisionError, deleteOldRequests, requestByToken, waitingRequests, type AskDeps, type AskInput } from './requests.ts';

let t: TestDb;
let admin: string;
const communities: Record<'bonfire' | 'meadow', string> = { bonfire: '', meadow: '' };
beforeAll(async () => {
	t = await createTestDb('signup_requests');
	const policy = { trustedEmailIssuers: [], adminEmails: [], adminDids: [] };
	const { account } = await completeSignIn(t.sql, { did: 'did:plc:runner', handle: 'runner.pack.dogpark.space', pdsUrl: null, issuer: 'https://pds.test', email: 'r@example.com', emailConfirmed: true }, policy);
	admin = account.id;
	for (const slug of ['bonfire', 'meadow'] as const) {
		const id = crypto.randomUUID();
		communities[slug] = id;
		await t.sql`INSERT INTO community_slugs (slug, community_id, taken_at) VALUES (${slug}, ${id}, now())`;
		await t.sql`
			INSERT INTO communities (id, slug, name, accent, status, provision_step, provision_key, home_group_did, created_by, created_at, updated_at, approves_signups)
			VALUES (${id}, ${slug}, ${slug}, '#ffffff', 'active', 'active', ${slug}, ${`did:plc:${slug}`}, 'did:plc:runner', now(), now(), ${slug === 'bonfire'})
		`;
	}
});
afterAll(() => t.drop());

const roomy = () => createRateLimiter({ max: 100, windowMs: 60_000 });
const deps = (extra: Partial<AskDeps> = {}): AskDeps => ({
	db: t.sql,
	turnstileSecret: 'secret',
	platformHost: 'dogpark.space',
	terms: '2026-12-15',
	mail: true,
	limiter: roomy(),
	daily: { perAddress: roomy(), perCommunity: roomy() },
	fetch: (async () => Response.json({ success: true, action: 'signup', hostname: 'dogpark.space' })) as unknown as typeof fetch,
	...extra
});
const kiran: AskInput = { name: ' Kiran ', email: 'kiran@example.com', note: 'I met Sam at the park last summer.', token: 'tok', terms: '2026-12-15' };
const from = (communityId: string | null) => ({ address: '1.2.3.4', country: 'IN', communityId });

async function asked(communityId: string | null, input: Partial<AskInput> = {}): Promise<{ token: string; id: string }> {
	const result = await ask(deps(), { ...kiran, ...input }, from(communityId));
	if (!result.ok) throw new Error('refused');
	const [row] = await t.sql<{ id: string }[]>`SELECT id FROM signup_requests WHERE token = ${result.token}`;
	return { token: result.token, id: row!.id };
}
const pds = (fail = false) => {
	let made = 0;
	return {
		createInviteCode: async () => {
			if (fail) throw new PdsAdminError('unreachable', 'down');
			return `code-${++made}-${crypto.randomUUID()}`;
		}
	};
};
const why = (p: Promise<unknown>) => p.then(() => 'allowed', (e: unknown) => (e instanceof DecisionError ? e.message : Promise.reject(e as Error)));

describe('asking', () => {
	test('is refused without a name, a way to answer or a word about who they are; and without the terms or a passed check', async () => {
		const tryIt = (input: Partial<AskInput>, extra: Partial<AskDeps> = {}) => ask(deps(extra), { ...kiran, ...input }, from(null));
		expect(await tryIt({ name: ' ', email: 'no', note: 'hi' })).toMatchObject({ ok: false, fields: { name: expect.any(String), email: expect.any(String), note: expect.any(String) } });
		expect(await tryIt({ terms: null })).toEqual({ ok: false, reason: 'terms' });
		expect(await tryIt({}, { fetch: (async () => Response.json({ success: false })) as unknown as typeof fetch })).toEqual({ ok: false, reason: 'failed' });
		expect(await waitingRequests(t.sql, 'all')).toEqual([]);
	});

	test('is limited by address and by community, so neither can bury the admins', async () => {
		const d = deps({ daily: { perAddress: createRateLimiter({ max: 1, windowMs: 60_000 }), perCommunity: createRateLimiter({ max: 2, windowMs: 60_000 }) } });
		const results = [];
		for (const address of ['1.1.1.1', '1.1.1.1', '2.2.2.2', '3.3.3.3']) results.push((await ask(d, kiran, { address, country: 'IN', communityId: communities.meadow })).ok);
		expect(results).toEqual([true, false, true, false]);
		await t.sql`DELETE FROM signup_requests`;
	});
});

describe('answering', () => {
	test('a yes gives the link one code, deletes the email, and shows up with the other codes', async () => {
		const { token, id } = await asked(communities.bonfire);
		expect(await requestByToken(t.sql, token)).toEqual({ status: 'pending', code: null, communityId: communities.bonfire });
		// What those who decide see: not the email.
		const [seen] = await waitingRequests(t.sql, { communityId: communities.bonfire });
		expect(seen).toEqual({ id, name: 'Kiran', note: kiran.note, country: 'India', createdAt: expect.any(Date), community: { slug: 'bonfire', name: 'bonfire', approves: true } });

		const input = { requestId: id, approve: true, actorId: admin, whose: { communityId: communities.bonfire } };
		const answered = await Promise.allSettled([decide({ db: t.sql, pdsAdmin: pds() }, input), decide({ db: t.sql, pdsAdmin: pds() }, input)]);
		// Two admins at once: one of them is told, and there is one code.
		expect(answered.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(answered.find((a) => a.status === 'fulfilled')).toMatchObject({ value: { name: 'Kiran', email: 'kiran@example.com', token } });
		const { status, code } = (await requestByToken(t.sql, token))!;
		expect(status).toBe('approved');
		expect([...(await t.sql`SELECT code, created_by FROM pds_invites`)]).toEqual([{ code, createdBy: admin }]);
		const [row] = await t.sql<{ email: string | null }[]>`SELECT email FROM signup_requests WHERE id = ${id}`;
		expect(row!.email).toBeNull();
		// The log outlives the request, so it says who answered and not who asked.
		const [audit] = await t.sql<{ action: string; detail: unknown }[]>`SELECT action, detail FROM admin_audit`;
		expect(audit).toEqual({ action: 'signup.approve', detail: { country: 'IN', community: 'bonfire' } });
	});

	test('a community answers only its own; the platform’s are for site admins, who can answer any', async () => {
		const theirs = await asked(communities.meadow);
		const ours = await asked(null);
		const by = (id: string, whose: 'all' | { communityId: string }) => why(decide({ db: t.sql, pdsAdmin: pds() }, { requestId: id, approve: false, actorId: admin, whose }));
		for (const { id } of [theirs, ours]) expect(await by(id, { communityId: communities.bonfire })).toContain('gone');
		expect(await by('not-an-id', 'all')).toContain('gone');
		expect((await waitingRequests(t.sql, { communityId: communities.bonfire })).length).toBe(0);
		expect((await waitingRequests(t.sql, 'all')).map((r) => r.id).sort()).toEqual([theirs.id, ours.id].sort());
		for (const { id } of [theirs, ours]) expect(await by(id, 'all')).toBe('allowed');
		expect(await requestByToken(t.sql, theirs.token)).toMatchObject({ status: 'declined', code: null });
	});

	test('a yes that cannot be given leaves the request waiting', async () => {
		const { token, id } = await asked(null);
		const input = { requestId: id, approve: true, actorId: admin, whose: 'all' as const };
		expect(await why(decide({ db: t.sql, pdsAdmin: pds(true) }, input))).toContain('did not answer');
		expect(await why(decide({ db: t.sql, pdsAdmin: pds() }, input))).toBe('allowed');
		const second = await asked(null);
		const approvedToday = (await t.sql`SELECT count(*)::int AS n FROM signup_requests WHERE status = 'approved'`)[0]!.n as number;
		expect(await why(decide({ db: t.sql, pdsAdmin: pds(), limits: { perCommunity: 5, total: approvedToday } }, { ...input, requestId: second.id }))).toContain('today');
		expect(await requestByToken(t.sql, second.token)).toMatchObject({ status: 'pending' });
		expect(await requestByToken(t.sql, token)).toMatchObject({ status: 'approved' });
	});
});

describe('a community approving its own', () => {
	const runner = (communityId: string) => ({ communityId });
	const answer = (id: string, whose: 'all' | { communityId: string }, limits?: { perCommunity: number; total: number }) =>
		why(decide({ db: t.sql, pdsAdmin: pds(), ...(limits ? { limits } : {}) }, { requestId: id, approve: true, actorId: admin, whose }));

	test('only once a site admin allows it; until then the requests are the site admins\', and move when it is switched', async () => {
		await t.sql`DELETE FROM signup_requests`;
		const waiting = await asked(communities.meadow);
		// Meadow may not approve: its runners neither see nor answer it, site admins see where it came from.
		expect(await waitingRequests(t.sql, runner(communities.meadow))).toEqual([]);
		expect(await answer(waiting.id, runner(communities.meadow))).toContain('gone');
		expect((await waitingRequests(t.sql, 'all')).map((r) => r.community)).toEqual([{ slug: 'meadow', name: 'meadow', approves: false }]);

		await t.sql`UPDATE communities SET approves_signups = true WHERE id = ${communities.meadow}`;
		expect((await waitingRequests(t.sql, runner(communities.meadow))).map((r) => r.id)).toEqual([waiting.id]);
		await t.sql`UPDATE communities SET approves_signups = false WHERE id = ${communities.meadow}`;
		expect(await waitingRequests(t.sql, runner(communities.meadow))).toEqual([]);
		// A suspended one answers nothing, allowed or not.
		await t.sql`UPDATE communities SET approves_signups = true, status = 'suspended' WHERE id = ${communities.meadow}`;
		expect(await answer(waiting.id, runner(communities.meadow))).toContain('gone');
		await t.sql`UPDATE communities SET approves_signups = false, status = 'active' WHERE id = ${communities.meadow}`;
		expect(await answer(waiting.id, 'all')).toBe('allowed');
	});

	test('a few a day for each community, and a separate total for everyone; site admins are held only to the total', async () => {
		await t.sql`DELETE FROM signup_requests`;
		const limits = { perCommunity: 2, total: 3 };
		const results = [];
		for (let i = 0; i < 3; i++) results.push(await answer((await asked(communities.bonfire)).id, runner(communities.bonfire), limits));
		expect(results.slice(0, 2)).toEqual(['allowed', 'allowed']);
		expect(results[2]).toContain('2 requests a day');
		// A site admin may approve the community's third, which reaches the total for everyone.
		const third = (await waitingRequests(t.sql, 'all'))[0]!;
		expect(await answer(third.id, 'all', limits)).toBe('allowed');
		expect(await answer((await asked(null)).id, 'all', limits)).toContain('today');
		// Yesterday's do not count.
		await t.sql`UPDATE signup_requests SET decided_at = now() - interval '25 hours' WHERE status = 'approved'`;
		expect(await answer((await waitingRequests(t.sql, 'all'))[0]!.id, 'all', limits)).toBe('allowed');
	});

	test('the numbers', async () => {
		const { APPROVALS_PER_COMMUNITY_PER_DAY, APPROVALS_PER_DAY } = await import('@dogpark/communities');
		expect([APPROVALS_PER_COMMUNITY_PER_DAY, APPROVALS_PER_DAY]).toEqual([5, 50]);
	});
});

test('a request goes 30 days after its answer, or after it was asked when nobody answered', async () => {
	await t.sql`DELETE FROM signup_requests`;
	const [old, answeredLately, fresh] = [await asked(null), await asked(null), await asked(null)];
	await t.sql`UPDATE signup_requests SET created_at = now() - interval '31 days' WHERE id = ANY(${[old.id, answeredLately.id]})`;
	await t.sql`UPDATE signup_requests SET status = 'declined', email = NULL, decided_at = now() - interval '2 days' WHERE id = ${answeredLately.id}`;
	await deleteOldRequests(t.sql);
	expect([await requestByToken(t.sql, old.token), (await requestByToken(t.sql, answeredLately.token))?.status, (await requestByToken(t.sql, fresh.token))?.status]).toEqual([null, 'declined', 'pending']);
	expect(await requestByToken(t.sql, 'junk')).toBeNull();
});
