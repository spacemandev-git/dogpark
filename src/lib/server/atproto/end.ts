/**
 * Ending an account's OAuth session for good: revoked at their PDS when we can, and deleted here
 * whatever the PDS said. Used when every one of their sessions on this site ends (signing out
 * everywhere, an admin doing it for them, a ban), so that nothing is left that could act for them,
 * including the social space, which acts at their PDS through this same stored session.
 *
 * The delete takes the lock the OAuth client holds around a token refresh (`createPgLock` in
 * `stores.ts`, under the library's name for it). Without it, a refresh already under way on any
 * machine (it reads the stored session, trades the refresh token at the PDS, then writes the new
 * tokens back with an upsert) could write the session back after the delete, and the account would
 * be banned with a working grant still stored. Taking the lock means the delete waits for that
 * refresh to finish and removes what it wrote; a refresh that starts afterwards finds nothing.
 *
 * No SvelteKit here: `admin/actions.ts` calls it with a `revoke` the route builds from the app's
 * OAuth client (`forgetSession`), and tests pass their own.
 */

import { inTransaction, type Db } from '../db/client.ts';

/** Revokes the session at the PDS. Must not throw for a PDS that is down; `forgetSession` does not. */
export type RevokeOAuth = (did: string) => Promise<void>;

/**
 * The advisory lock key a refresh of `did`'s session holds: `@atproto/oauth-client` asks its
 * `requestLock` for `@atproto-oauth-client-<did>` (`SessionGetter.get`), and `createPgLock` turns a
 * name into `oauth-lock:<name>`. A test holds this equal to what the library and the lock do.
 */
export function refreshLockKey(did: string): string {
	return `oauth-lock:@atproto-oauth-client-${did}`;
}

/** How long the delete waits for a refresh under way. Longer than any one refresh may take. */
export const END_LOCK_TIMEOUT = '45s';

async function deleteUnderRefreshLock(tx: Db, did: string): Promise<void> {
	await tx`SELECT set_config('lock_timeout', ${END_LOCK_TIMEOUT}, true)`;
	// Transaction-level, so it is let go at commit; it conflicts with the session-level lock a
	// refresh takes under the same key, on any connection and any machine.
	await tx`SELECT pg_advisory_xact_lock(hashtextextended(${refreshLockKey(did)}, 0))`;
	await tx`DELETE FROM oauth_sessions WHERE did = ${did}`;
}

export async function endOAuthSession(db: Db, did: string, revoke?: RevokeOAuth): Promise<void> {
	if (revoke) {
		try {
			// The library revokes under the same lock, so it too waits for a refresh under way and
			// revokes the tokens that refresh stored.
			await revoke(did);
		} catch (err) {
			console.warn('[auth] revoking an OAuth session failed:', err instanceof Error ? err.message : String(err));
		}
	}
	// The library deletes its row when it revokes, but not if it never got that far.
	try {
		// Its own transaction, so the lock is let go as soon as the row is gone (or the caller's, if
		// handed one: then at the caller's commit).
		await inTransaction(db, (tx) => deleteUnderRefreshLock(tx, did));
	} catch (err) {
		// A refresh held the lock past the timeout (its PDS hanging for longer than any fetch budget
		// allows, which should not happen). Delete anyway rather than leave the current session in
		// place; the warning is the sign to check `oauth_sessions` for this account afterwards.
		console.warn('[auth] could not wait for a token refresh before deleting an OAuth session:', err instanceof Error ? err.message : String(err));
		await db`DELETE FROM oauth_sessions WHERE did = ${did}`;
	}
}
