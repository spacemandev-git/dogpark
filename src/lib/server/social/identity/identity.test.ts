/**
 * Who the social API is told is asking, against a real Postgres: access from the granted scope and
 * the refusal record, its cache and what clears it, the account-to-profile copy, who people search
 * may show (never a suspended account), and the gateway's view of a person's OAuth session.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SOCIAL_ADMIN_RPC } from '@dogpark/shared';
import { createMemoryIndex } from '@dogpark/api/testing';
import { createTestDb, type TestDb } from '#lib/server/db/testing.ts';
import type { AppOAuth } from '#lib/server/atproto/client.ts';
import { accessFor, accessFrom, ACCESS_TTL_MS, forgetAccess, isRefused, recordSocialGrant } from './access.ts';
import { createDirectory } from './directory.ts';
import { createProfileSync, profileCopy, syncAccountProfile, type AccountProfile } from './profile.ts';
import { personSessionsOver } from './sessions.ts';
import { onSignedOut, signedOut } from './signed-out.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_identity');
});
afterAll(() => t.drop());

let n = 0;
function nextDid(): string {
	n++;
	return `did:plc:identitytest${String(n).padStart(12, '0')}`;
}

/** What a PDS hands back for a granted social sign-in: the permission sets expanded. */
const GRANTED_SOCIAL = [
	'atproto',
	'account:email',
	'repo:space.dogpark.post?action=create&action=delete',
	'space:space.dogpark.space?action=write',
	'rpc:org.atgrp.requestJoin?aud=did:web:groups.dogpark.space%23atgrp',
	...SOCIAL_ADMIN_RPC.map((lxm) => `rpc:${lxm}?aud=*`)
].join(' ');
const PLAIN = 'atproto account:email';

describe('access from the granted scope', () => {
	test('granted only with every social permission; otherwise consent, or unsupported when refused', () => {
		expect(accessFrom(GRANTED_SOCIAL, false)).toBe('granted');
		expect(accessFrom(GRANTED_SOCIAL, true)).toBe('granted');
		expect(accessFrom(PLAIN, false)).toBe('consent');
		expect(accessFrom(PLAIN, true)).toBe('unsupported');
		expect(accessFrom(null, false)).toBe('consent');
		// One admin method short is not enough.
		expect(accessFrom(GRANTED_SOCIAL.replace('rpc:org.atgrp.mod.updateSubject?aud=* ', '').replace(' rpc:org.atgrp.mod.updateSubject?aud=*', ''), false)).toBe('consent');
		// A grant from before the site asked for redeemAdmission: they sign in again once.
		expect(accessFrom(GRANTED_SOCIAL.replace(' rpc:org.atgrp.internal.redeemAdmission?aud=*', ''), false)).toBe('consent');
	});

	test('the callback records a refusal for each refused rung, and clears it once granted', async () => {
		const did = nextDid();
		await recordSocialGrant(t.sql, did, undefined, PLAIN);
		expect(await isRefused(t.sql, did)).toBe(false);
		await recordSocialGrant(t.sql, did, 'refused', PLAIN);
		expect(await isRefused(t.sql, did)).toBe(true);
		// Asked for, but the server granted less: refused too.
		await recordSocialGrant(t.sql, did, 'requested', PLAIN);
		expect(await isRefused(t.sql, did)).toBe(true);
		await recordSocialGrant(t.sql, did, 'requested', GRANTED_SOCIAL);
		expect(await isRefused(t.sql, did)).toBe(false);
	});

	test('cached per person until a sign-in, a sign-out or the TTL', async () => {
		const did = nextDid();
		let scope: string | null = PLAIN;
		let reads = 0;
		let now = 1_000;
		const deps = {
			db: t.sql,
			readScope: async () => {
				reads++;
				return scope;
			},
			now: () => now
		};
		expect(await accessFor(deps, did)).toBe('consent');
		scope = GRANTED_SOCIAL;
		expect(await accessFor(deps, did)).toBe('consent');
		expect(reads).toBe(1);
		now += ACCESS_TTL_MS + 1;
		expect(await accessFor(deps, did)).toBe('granted');
		// A sign-in (the callback) forgets it.
		await recordSocialGrant(t.sql, did, 'refused', PLAIN);
		scope = PLAIN;
		expect(await accessFor(deps, did)).toBe('unsupported');
		// So does a sign-out.
		scope = null;
		await recordSocialGrant(t.sql, did, 'requested', GRANTED_SOCIAL);
		expect(await accessFor(deps, did)).toBe('consent');
		scope = GRANTED_SOCIAL;
		expect(await accessFor(deps, did)).toBe('consent');
		await signedOut({ did, sessionId: 'one-browser' });
		expect(await accessFor(deps, did)).toBe('granted');
		forgetAccess(did);
	});
});

describe('the sign-out hook', () => {
	test('every listener hears it, one that throws does not stop the rest, and it can be removed', async () => {
		const heard: string[] = [];
		const offA = onSignedOut(() => {
			throw new Error('broken listener');
		});
		const offB = onSignedOut((e) => void heard.push(`${e.did} ${e.sessionId ?? 'everywhere'}`));
		await signedOut({ did: 'did:plc:a', sessionId: 's1' });
		await signedOut({ did: 'did:plc:a', sessionId: null });
		offA();
		offB();
		await signedOut({ did: 'did:plc:a', sessionId: null });
		expect(heard).toEqual(['did:plc:a s1', 'did:plc:a everywhere']);
	});
});

describe('the account is the profile', () => {
	const account = (extra: Partial<AccountProfile> = {}): AccountProfile => ({
		id: '00000000-0000-4000-8000-000000000001',
		did: 'did:plc:profiletest00000000000',
		handle: 'Alice.pack.dogpark.space',
		name: 'Alice Example',
		bio: 'Runs the dog park.',
		avatarVersion: 3,
		...extra
	});

	test('handle, name, bio and the versioned avatar URL', () => {
		expect(profileCopy(account())).toEqual({
			handle: 'alice.pack.dogpark.space',
			displayName: 'Alice Example',
			bio: 'Runs the dog park.',
			avatarUrl: '/avatars/00000000-0000-4000-8000-000000000001?v=3'
		});
		expect(profileCopy(account({ avatarVersion: 0, bio: null, name: '  ', handle: null }))).toEqual({
			handle: 'handle.invalid',
			displayName: 'handle',
			bio: '',
			avatarUrl: ''
		});
	});

	test('writes only when something differs, never moves updatedAt back, and keeps the chat key', async () => {
		const index = createMemoryIndex();
		await index.ready();
		expect(await syncAccountProfile(index, account(), 100)).toBe(true);
		expect(await syncAccountProfile(index, account(), 200)).toBe(false);
		expect(await syncAccountProfile(index, account({ name: 'Alice B.' }), 50)).toBe(true);
		expect(index.getUser(account().did)).toMatchObject({ displayName: 'Alice B.', updatedAt: 101 });
		await index.putUser({ ...index.getUser(account().did)!, e2eePublicKey: 'key' });
		await syncAccountProfile(index, account({ avatarVersion: 4 }), 300);
		expect(index.getUser(account().did)).toMatchObject({ e2eePublicKey: 'key', avatarUrl: '/avatars/00000000-0000-4000-8000-000000000001?v=4' });
	});

	test('reads the account row at most once a minute, unless told to look again', async () => {
		const did = nextDid();
		const [row] = await t.sql<{ id: string }[]>`
			INSERT INTO accounts (did, handle, name) VALUES (${did}, 'bob.pack.dogpark.space', 'Bob') RETURNING id
		`;
		const index = createMemoryIndex();
		await index.ready();
		let now = 10_000;
		const sync = createProfileSync({ db: t.sql, index, now: () => now });
		await sync.sync(row!.id);
		expect(index.getUser(did)?.displayName).toBe('Bob');
		await t.sql`UPDATE accounts SET name = 'Robert' WHERE id = ${row!.id}`;
		now += 1_000;
		await sync.sync(row!.id);
		expect(index.getUser(did)?.displayName).toBe('Bob');
		sync.forget(row!.id);
		await sync.sync(row!.id);
		expect(index.getUser(did)?.displayName).toBe('Robert');
	});
});

describe('who people search may show', () => {
	test('nobody until the first read; then everyone but a suspended account, which drops out on refresh', async () => {
		const [open, suspended] = [nextDid(), nextDid()];
		const [admin] = await t.sql<{ id: string }[]>`INSERT INTO accounts (did) VALUES (${nextDid()}) RETURNING id`;
		await t.sql`
			INSERT INTO accounts (did, handle, is_suspended, suspended_at, suspended_by, suspend_reason) VALUES
				(${open}, 'open.test', false, null, null, null),
				(${suspended}, 'gone.test', true, now(), ${admin!.id}, 'spam')
		`;
		const directory = createDirectory(t.sql, { refreshMs: 60_000 });
		expect(directory.findable(open)).toBe(false);
		expect(directory.listed(open)).toBeNull();
		await directory.refresh();
		expect([directory.findable(open), directory.listed(open)]).toEqual([true, true]);
		expect([directory.findable(suspended), directory.listed(suspended)]).toEqual([false, false]);
		await t.sql`UPDATE accounts SET is_suspended = true, suspended_at = now() WHERE did = ${open}`;
		await directory.refresh();
		expect(directory.findable(open)).toBe(false);
		directory.stop();
	});
});

describe('acting for a person through their OAuth session', () => {
	function fakeApp(options: { restore: () => Promise<unknown>; stored: boolean }) {
		return {
			client: { restore: options.restore },
			sessionStore: { get: async () => (options.stored ? { tokenSet: { scope: GRANTED_SOCIAL } } : undefined) }
		} as unknown as AppOAuth;
	}

	test('hands over the restored session\'s fetch handler', async () => {
		const calls: string[] = [];
		const did = 'did:plc:restoretest00000000000';
		const app = fakeApp({
			stored: true,
			restore: async () => ({ did, fetchHandler: async (path: string) => (calls.push(path), new Response('{}')) })
		});
		const session = await personSessionsOver(async () => app).restore(did);
		expect(session?.did).toBe(did);
		await session!.fetchHandler('/xrpc/com.atproto.repo.createRecord', { method: 'POST' });
		expect(calls).toEqual(['/xrpc/com.atproto.repo.createRecord']);
	});

	test('a session that is gone is null; one still stored but not restorable now is an upstream failure', async () => {
		const failing = async () => {
			throw new Error('refresh failed');
		};
		expect(await personSessionsOver(async () => fakeApp({ stored: false, restore: failing })).restore('did:plc:x')).toBeNull();
		await expect(personSessionsOver(async () => fakeApp({ stored: true, restore: failing })).restore('did:plc:x')).rejects.toMatchObject({
			code: 'UpstreamFailure'
		});
	});
});
