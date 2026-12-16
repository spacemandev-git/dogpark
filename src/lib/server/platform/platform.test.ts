/**
 * The platform's wiring, against a real Postgres where it touches one: what a suspended or
 * half-made community answers, the scheduler's rules, Fly's certificate answers, and the site admin's community actions with their audit rows.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, createProvisioner, type CommunityService } from '@dogpark/communities';
import { FakeGroupHost } from '@dogpark/communities/testing';
import { AdminActionError } from '../admin/actions.ts';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { setCommunityAllowance, setCommunityApprovals, suspendCommunity, restoreCommunity, type CommunityAdminDeps } from './admin.ts';
import { flyCertificates } from './certificates.ts';
import { communityGate } from './gate.ts';
import { createScheduler } from './scheduler.ts';

let t: TestDb;
let service: CommunityService;

beforeAll(async () => {
	t = await createTestDb('platform');
	service = await createCommunities({ db: t.sql, platformHost: 'dogpark.test', platformOrigin: 'https://dogpark.test' });
});
afterAll(() => t.drop());

let n = 0;
async function community(createdBy = `did:plc:maker${++n}`) {
	const { community } = await service.create({ slug: `plat-${++n}`, name: `Platform ${n}`, accent: '#ffc6ff', createdBy });
	await createProvisioner(service, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.test' }).advance(community.id);
	return service.byId(community.id)!;
}

describe('a community that is not open', () => {
	const maker = { did: 'did:plc:maker', isSiteAdmin: false };
	const someone = { did: 'did:plc:someone', isSiteAdmin: false };
	const admin = { did: 'did:plc:admin', isSiteAdmin: true };
	const suspended = { name: 'Bonfire', status: 'suspended' as const, createdBy: maker.did };
	const making = { name: 'Bonfire', status: 'provisioning' as const, createdBy: maker.did };

	test('suspended: a notice to everyone, its maker and site admins too, and the API refuses', () => {
		for (const viewer of [null, someone, maker, admin]) {
			const page = communityGate(suspended, '/', viewer);
			expect(page?.status).toBe(403);
			expect(page?.body).toContain('Bonfire is closed');
			const api = communityGate(suspended, '/api/groups', viewer);
			expect(api?.status).toBe(403);
			expect(JSON.parse(api!.body).error).toBe('CommunitySuspended');
		}
	});

	test('being made: only its maker and site admins see it; the handle still resolves for the group host', () => {
		expect(communityGate(making, '/', maker)).toBeNull();
		expect(communityGate(making, '/api/me', admin)).toBeNull();
		expect(communityGate(making, '/', someone)?.status).toBe(404);
		expect(communityGate(making, '/api/me', null)?.status).toBe(404);
		// The maker can sign in on its host.
		expect(communityGate(making, '/login', null)).toBeNull();
		expect(communityGate(making, '/auth/handoff', null)).toBeNull();
		expect(communityGate(making, '/loginx', null)?.status).toBe(404);
		for (const c of [making, suspended]) expect(communityGate(c, '/.well-known/atproto-did', null)).toBeNull();
		expect(communityGate({ ...making, status: 'active' }, '/', null)).toBeNull();
	});
});

describe('the scheduler', () => {
	test('never runs one job twice at once, and one failing job does not stop another', async () => {
		let release!: () => void;
		let slowRuns = 0;
		let fastRuns = 0;
		const logged: string[] = [];
		const s = createScheduler({
			jobs: [
				{ name: 'slow', everyMs: 60_000, run: () => (slowRuns++, new Promise<void>((r) => (release = r))) },
				{ name: 'broken', everyMs: 60_000, run: async () => Promise.reject(new Error('Bearer secret-token went wrong')) },
				{ name: 'fast', everyMs: 60_000, run: async () => void fastRuns++ }
			],
			log: (line, fields) => void logged.push(`${line} ${JSON.stringify(fields)}`),
			setTimer: () => 0,
			clearTimer: () => {}
		});
		s.start();
		const first = s.runNow('slow');
		expect(await s.runNow('slow')).toBe('busy');
		expect(slowRuns).toBe(1);
		expect(await s.runNow('broken')).toBe('failed');
		expect(await s.runNow('fast')).toBe('ran');
		expect(fastRuns).toBe(1);
		release();
		expect(await first).toBe('ran');
		// Once it finished it may run again.
		const second = s.runNow('slow');
		expect(s.isRunning('slow')).toBe(true);
		// The job itself starts a tick later; release that run, not the first one again.
		while (slowRuns < 2) await Bun.sleep(0);
		release();
		expect(await second).toBe('ran');
		await s.stop(100);
		expect(await s.runNow('fast')).toBe('stopped');
		// Failures are logged with the job's name and without what looked like a credential.
		expect(logged.join('\n')).toContain('"job":"broken"');
		expect(logged.join('\n')).not.toContain('secret-token');
	});
});

describe('Fly certificates', () => {
	const answers = new Map<string, Response | (() => Response)>();
	const seen: { method: string; url: string; auth: string | null }[] = [];
	const fakeFetch = (async (url: string, init: RequestInit) => {
		const u = new URL(url);
		seen.push({ method: init.method ?? 'GET', url: u.pathname, auth: new Headers(init.headers).get('authorization') });
		const a = answers.get(`${init.method} ${u.pathname}`);
		return typeof a === 'function' ? a() : (a ?? new Response('{"error":"not found"}', { status: 404 }));
	}) as unknown as typeof fetch;
	const certs = flyCertificates({ token: 'FlyV1 fm2_secret', app: 'dogpark-web', apiUrl: 'https://api.machines.test', fetch: fakeFetch });
	const cert = (hostname: string, status: string, extra: Record<string, unknown> = {}) =>
		Response.json({
			hostname,
			status,
			dns_requirements: { a: ['137.66.1.1'], aaaa: ['2a09::1'], cname: 'xyz.dogpark-web.fly.dev', acme_challenge: { name: `_acme-challenge.${hostname.replace('*.', '')}`, target: 'x.flydns.net' } },
			validation_errors: [],
			...extra
		});

	test('maps what Fly says, asks again for one it already has, and sends the token as Fly gave it', async () => {
		answers.set('POST /v1/apps/dogpark-web/certificates/acme', () => cert('club.example', 'Awaiting certificates'));
		expect(await certs.request('club.example')).toEqual({ state: 'pending', detail: 'Awaiting certificates' });
		// As Fly really answers for a working certificate: "Ready" on top, `active` on the certificate.
		answers.set('GET /v1/apps/dogpark-web/certificates/club.example', () => cert('club.example', 'Ready', { certificates: [{ source: 'fly', status: 'active' }] }));
		expect(await certs.check('club.example')).toEqual({ state: 'issued' });
		answers.set('GET /v1/apps/dogpark-web/certificates/wrong.example', () => cert('wrong.example', 'Awaiting configuration', { validation_errors: [{ message: 'No A record.' }] }));
		expect(await certs.check('wrong.example')).toEqual({ state: 'failed', detail: 'No A record.' });
		expect(await certs.check('nothing.example')).toEqual({ state: 'none' });
		// A wildcard needs its DNS challenge record; its path is %2A-encoded.
		answers.set('GET /v1/apps/dogpark-web/certificates/%2A.club.example', () => cert('*.club.example', 'Awaiting certificates'));
		answers.set('POST /v1/apps/dogpark-web/certificates/acme', () => new Response('{"error":"already exists"}', { status: 422 }));
		expect(await certs.request('*.club.example')).toEqual({
			state: 'pending',
			detail: 'Awaiting certificates',
			records: [{ type: 'CNAME', name: '_acme-challenge.club.example', value: 'x.flydns.net' }]
		});
		expect(seen.every((s) => s.auth === 'FlyV1 fm2_secret')).toBe(true);
	});

	test('a refusal says what Fly said and never the token; an oversized answer is cut off', async () => {
		answers.set('GET /v1/apps/dogpark-web/certificates/bad.example', () => new Response('{"error":"unauthorized"}', { status: 401 }));
		const error = await certs.check('bad.example').catch((e: Error) => e);
		expect(String(error)).toContain('401');
		expect(String(error)).not.toContain('fm2_secret');
		answers.set('GET /v1/apps/dogpark-web/certificates/big.example', () => new Response('x'.repeat(400 * 1024), { status: 200 }));
		expect(String(await certs.check('big.example').catch((e: Error) => e))).toContain('more than expected');
	});
});

describe('site admins and communities', () => {
	async function admin() {
		const [row] = await t.sql<{ id: string }[]>`
			INSERT INTO accounts (did, handle, name, is_site_admin) VALUES (${`did:plc:siteadmin${++n}`}, ${`admin${n}.pack.dogpark.test`}, 'Admin', true) RETURNING id
		`;
		return row!.id;
	}
	const deps = (): CommunityAdminDeps => ({ db: t.sql, service, provisioner: { advance: async () => ({ state: 'active' }), publishRecord: async () => {} } });
	const audit = (cid: string) => t.sql<{ action: string }[]>`SELECT action FROM admin_audit WHERE detail->>'communityId' = ${cid} ORDER BY created_at`;

	test('suspending needs a reason, is audited, keeps everything, and restoring opens it as it was', async () => {
		const actorId = await admin();
		const c = await community();
		await expect(suspendCommunity(deps(), { actorId, communityId: c.id, reason: ' ' })).rejects.toBeInstanceOf(AdminActionError);
		await suspendCommunity(deps(), { actorId, communityId: c.id, reason: 'Spam' });
		expect(service.byId(c.id)!.status).toBe('suspended');
		expect(service.byId(c.id)!.homeGroupDid).toBe(c.homeGroupDid);
		await expect(suspendCommunity(deps(), { actorId, communityId: c.id, reason: 'Again' })).rejects.toThrow('already suspended');
		expect((await restoreCommunity(deps(), { actorId, communityId: c.id, reason: '' })).status).toBe('active');
		expect((await audit(c.id)).map((r) => r.action)).toEqual(['community.suspend', 'community.restore']);
	});

	test('letting a community approve requests for accounts is off until a site admin switches it on, with a reason, and audited', async () => {
		const actorId = await admin();
		const c = await community();
		expect(service.core.row(c.id)!.approvesSignups).toBe(false);
		await expect(setCommunityApprovals(deps(), { actorId, communityId: c.id, on: true, reason: '' })).rejects.toBeInstanceOf(AdminActionError);
		await setCommunityApprovals(deps(), { actorId, communityId: c.id, on: true, reason: 'Known club abroad' });
		expect(service.core.row(c.id)!.approvesSignups).toBe(true);
		await expect(setCommunityApprovals(deps(), { actorId, communityId: c.id, on: true, reason: 'Again' })).rejects.toThrow('already');
		await setCommunityApprovals(deps(), { actorId, communityId: c.id, on: false, reason: '' });
		expect(service.core.row(c.id)!.approvesSignups).toBe(false);
		expect((await audit(c.id)).map((r) => r.action)).toEqual(['community.approvals', 'community.approvals']);
	});

	test('letting someone make more communities needs a reason and is audited', async () => {
		const actorId = await admin();
		const maker = `did:plc:keen${++n}`;
		for (let i = 0; i < 3; i++) await community(maker);
		await expect(community(maker)).rejects.toMatchObject({ code: 'limit' });
		await expect(setCommunityAllowance(deps(), { actorId, did: maker, extra: 1, reason: '' })).rejects.toBeInstanceOf(AdminActionError);
		await setCommunityAllowance(deps(), { actorId, did: maker, extra: 1, reason: 'Runs four clubs' });
		await community(maker);
		const [row] = await t.sql`SELECT action, detail FROM admin_audit WHERE action = 'community.allowance' AND detail->>'did' = ${maker}`;
		expect(row?.detail).toMatchObject({ from: 0, to: 1, reason: 'Runs four clubs' });
	});
});
