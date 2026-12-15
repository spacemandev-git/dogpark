/**
 * Ending an OAuth session while a token refresh is under way: the delete waits for the refresh's
 * lock, so the refresh cannot write the session back afterwards. Against a real Postgres, with the
 * lock the app's OAuth clients use (`createPgLock`).
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { endOAuthSession, refreshLockKey } from './end.ts';
import { createPgLock } from './stores.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('atproto_end');
});
afterAll(() => t.drop());

const DID = 'did:plc:endrefreshrace0000000000';

/** What the session store's `set` does when a refresh has new tokens: an upsert. */
const storeTokens = (value: string) =>
	t.sql`
		INSERT INTO oauth_sessions (did, value, updated_at) VALUES (${DID}, ${value}, now())
		ON CONFLICT (did) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
	`;

const rows = async () => (await t.sql`SELECT value FROM oauth_sessions WHERE did = ${DID}`).map((r) => r.value as string);

describe('ending an OAuth session during a token refresh', () => {
	test('the lock key is the one the OAuth library asks for, as createPgLock takes it', async () => {
		// The library's name for the refresh lock, read from the installed copy so an upgrade that
		// renames it fails here rather than silently reopening the race.
		const entry = Bun.resolveSync('@atproto/oauth-client', import.meta.dir);
		const getter = await readFile(join(dirname(entry), 'session-getter.js'), 'utf8');
		expect(getter).toContain('usingLock(`@atproto-oauth-client-${sub}`');

		let probed: boolean | undefined;
		await createPgLock(t.sql)(`@atproto-oauth-client-${DID}`, async () => {
			const other = await t.sql.reserve();
			try {
				const [row] = await other<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(hashtextextended(${refreshLockKey(DID)}, 0)) AS locked`;
				probed = row!.locked;
			} finally {
				other.release();
			}
		});
		expect(probed).toBe(false);
	});

	test('a refresh under way cannot write the session back after a ban deleted it', async () => {
		await storeTokens('before-refresh');
		let finishRefresh!: () => void;
		let refreshing!: () => void;
		const started = new Promise<void>((resolve) => (refreshing = resolve));
		// A refresh: holds the lock, trades the token at the PDS (here: waits), stores the new tokens.
		const refresh = createPgLock(t.sql)(`@atproto-oauth-client-${DID}`, async () => {
			refreshing();
			await new Promise<void>((resolve) => (finishRefresh = resolve));
			await storeTokens('after-refresh');
		});
		await started;

		// The ban, with no revoke (the PDS is unreachable, or none was passed).
		let ended = false;
		const end = endOAuthSession(t.sql, DID).then(() => {
			ended = true;
		});
		await Bun.sleep(150);
		expect(ended).toBe(false);

		finishRefresh();
		await refresh;
		await end;
		expect(await rows()).toEqual([]);
	});

	test('with nothing under way it deletes at once, and inside a transaction too', async () => {
		await storeTokens('stored');
		await endOAuthSession(t.sql, DID);
		expect(await rows()).toEqual([]);
		await storeTokens('stored');
		await t.sql.begin((tx) => endOAuthSession(tx, DID));
		expect(await rows()).toEqual([]);
	});
});
