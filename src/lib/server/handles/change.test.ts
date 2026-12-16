/**
 * Taking a member handle, against a real Postgres and the real communities service, with the PDS
 * and our HTTPS self-check as fakes: who may take one, what is refused, that a refusal anywhere
 * after the reservation gives the name back, and that a callback counts only for its own person.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createCommunities, createProvisioner, type CommunityService } from '@dogpark/communities';
import { createTestDb, FakeGroupHost, type TestDb } from '@dogpark/communities/testing';
import { changeHandle, PdsRefusal, reserveForManualChange, type ChangeDeps, type HandlePds } from './change.ts';
import { encodeHandleState, stateBelongsTo } from './state.ts';

let t: TestDb;
let svc: CommunityService;
let cid: string;
const remembered: [string, string][] = [];

beforeAll(async () => {
	t = await createTestDb('handles');
	svc = await createCommunities({ db: t.sql, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space' });
	const { community } = await svc.create({ slug: 'runclub', name: 'Run Club', accent: '#a0c4ff', createdBy: 'did:plc:founder' });
	await createProvisioner(svc, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.space' }).advance(community.id);
	cid = community.id;
	await t.sql`
		INSERT INTO community_domains (community_id, host, token, status, is_primary, cert_status, wildcard_requested, handles_ready, verified_at, created_at)
		VALUES (${cid}, 'club.example.org', 'token', 'verified', true, 'issued', true, true, now(), now())
	`;
	const home = svc.byId(cid)!.homeGroupDid!;
	await t.sql`INSERT INTO social_memberships (group_did, member_did) VALUES (${home}, 'did:plc:sam'), (${home}, 'did:plc:alex')`;
	await svc.core.refresh();
});
afterAll(() => t.drop());

function deps(extra: Partial<ChangeDeps> = {}): ChangeDeps {
	return { communities: svc, remember: async (did, handle) => void remembered.push([did, handle]), ...extra };
}

/** A PDS that notes what it was asked and answers as told. */
function pds(answer: Error | null = null): HandlePds & { asked: string[] } {
	const asked: string[] = [];
	return {
		asked,
		async updateHandle(handle) {
			asked.push(handle);
			if (answer) throw answer;
		}
	};
}

describe('taking a member handle', () => {
	test('someone who is not a member is refused, and their server is never asked', async () => {
		const server = pds();
		const r = await changeHandle(deps(), 'did:plc:stranger', { kind: 'community', communityId: cid, label: 'stranger' }, server);
		expect(r).toMatchObject({ ok: false, problem: 'not-member' });
		expect(server.asked).toEqual([]);
		expect(svc.handleFor('stranger.club.example.org')).toBeNull();
	});

	test('a member gets it: reserved, answering for them, then their server changes it', async () => {
		const server = pds();
		const r = await changeHandle(deps(), 'did:plc:sam', { kind: 'community', communityId: cid, label: 'Sam' }, server);
		expect(r).toEqual({ ok: true, handle: 'sam.club.example.org' });
		expect(server.asked).toEqual(['sam.club.example.org']);
		expect(svc.handleFor('sam.club.example.org')).toBe('did:plc:sam');
		expect(remembered.at(-1)).toEqual(['did:plc:sam', 'sam.club.example.org']);
	});

	test('a taken or reserved name is refused before anything changes', async () => {
		const server = pds();
		expect(await changeHandle(deps(), 'did:plc:alex', { kind: 'community', communityId: cid, label: 'sam' }, server)).toMatchObject({
			ok: false,
			problem: 'taken'
		});
		expect(await changeHandle(deps(), 'did:plc:alex', { kind: 'community', communityId: cid, label: 'www' }, server)).toMatchObject({
			ok: false,
			problem: 'taken'
		});
		expect(server.asked).toEqual([]);
		expect(svc.handleFor('sam.club.example.org')).toBe('did:plc:sam');
	});

	test('a refusal from their server lets the new name go and gives back the one they had', async () => {
		const server = pds(new PdsRefusal(400, 'InvalidHandle'));
		const r = await changeHandle(deps(), 'did:plc:sam', { kind: 'community', communityId: cid, label: 'samuel' }, server);
		expect(r).toMatchObject({ ok: false, problem: 'pds-refused' });
		expect((r as { message: string }).message).toContain('does not accept');
		expect(svc.handleFor('samuel.club.example.org')).toBeNull();
		// Their handle never stopped being theirs.
		expect(svc.handleFor('sam.club.example.org')).toBe('did:plc:sam');
	});

	test('a server that cannot be reached, or a name that does not answer over HTTPS, also changes nothing', async () => {
		const down = pds(new TypeError('fetch failed'));
		expect(await changeHandle(deps(), 'did:plc:alex', { kind: 'community', communityId: cid, label: 'alex' }, down)).toMatchObject({
			ok: false,
			problem: 'unreachable'
		});
		expect(svc.handleFor('alex.club.example.org')).toBeNull();

		const server = pds();
		const broken = deps({ checkAnswer: async () => false });
		expect(await changeHandle(broken, 'did:plc:alex', { kind: 'community', communityId: cid, label: 'alex' }, server)).toMatchObject({
			ok: false,
			problem: 'no-answer'
		});
		expect(server.asked).toEqual([]);
		expect(svc.handleFor('alex.club.example.org')).toBeNull();
	});

	test('a server that will not grant the permission keeps the reservation, for the person to finish by hand', async () => {
		const r = await changeHandle(deps(), 'did:plc:alex', { kind: 'community', communityId: cid, label: 'alex' }, pds(new PdsRefusal(403, 'needs-permission')));
		expect(r).toMatchObject({ ok: false, problem: 'needs-permission' });
		expect(svc.handleFor('alex.club.example.org')).toBe('did:plc:alex');
		// Nothing has changed yet, so it is never reported as done.
		expect((await reserveForManualChange(deps(), 'did:plc:alex', { kind: 'community', communityId: cid, label: 'alex' })).ok).toBe(false);
	});

	test('such a server never costs someone the name they already use', async () => {
		const target = { kind: 'community' as const, communityId: cid, label: 'samantha' };
		const asked = await changeHandle(deps(), 'did:plc:sam', target, pds(new PdsRefusal(403, 'needs-permission')));
		const upFront = await reserveForManualChange(deps(), 'did:plc:sam', target);
		for (const r of [asked, upFront]) expect(r).toMatchObject({ ok: false, problem: 'pds-refused' });
		expect(svc.handleFor('sam.club.example.org')).toBe('did:plc:sam');
		expect(svc.handleFor('samantha.club.example.org')).toBeNull();
	});
});

describe('a person can only change their own', () => {
	const target = { kind: 'community' as const, communityId: '6f1c1a8e-8c4e-4d8b-9d55-2a6b7f1c0a11', label: 'sam' };
	const raw = encodeHandleState({ did: 'did:plc:sam', sessionId: 'session-of-sam', target });

	test('the callback belongs to the DID and the platform session that started it', () => {
		expect(stateBelongsTo(raw, { did: 'did:plc:sam', sessionId: 'session-of-sam' })).toMatchObject({ did: 'did:plc:sam', target });
	});

	test("someone else's callback, or the same person in another browser, is refused", () => {
		expect(stateBelongsTo(raw, { did: 'did:plc:alex', sessionId: 'session-of-sam' })).toBeNull();
		expect(stateBelongsTo(raw, { did: 'did:plc:sam', sessionId: 'another-session' })).toBeNull();
		expect(stateBelongsTo('{"did":"did:plc:sam"}', { did: 'did:plc:sam', sessionId: 'session-of-sam' })).toBeNull();
	});
});

describe('a handle is kept only when it resolves both ways', () => {
	test("a PDS that says yes to someone else's handle does not make it the person's", async () => {
		const before = remembered.length;
		const liar = deps({ resolveHandle: async () => 'mallory.evil.example' });
		const r = await changeHandle(liar, 'did:plc:mallory', { kind: 'service', handle: 'alice.example.org' }, pds());
		expect(r).toMatchObject({ ok: false, problem: 'no-answer' });
		// What does resolve is kept; the claimed name never is.
		expect(remembered.slice(before)).toEqual([['did:plc:mallory', 'mallory.evil.example']]);

		const nothing = deps({ resolveHandle: async () => null });
		expect(await changeHandle(nothing, 'did:plc:mallory', { kind: 'service', handle: 'alice.example.org' }, pds())).toMatchObject({ ok: false });
		expect(remembered.slice(before).some(([, h]) => h === 'alice.example.org')).toBe(false);
	});

	test('a change that does resolve is kept', async () => {
		const honest = deps({ resolveHandle: async () => 'sam.pack.dogpark.space' });
		expect(await changeHandle(honest, 'did:plc:sam', { kind: 'service', handle: 'sam.pack.dogpark.space' }, pds())).toEqual({ ok: true, handle: 'sam.pack.dogpark.space' });
		expect(remembered.at(-1)).toEqual(['did:plc:sam', 'sam.pack.dogpark.space']);
	});
});
