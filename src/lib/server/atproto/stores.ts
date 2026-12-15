/**
 * Where the OAuth client keeps its state: pending sign-ins in `oauth_states` (one row per
 * `state` parameter, gone after an hour) and each account's tokens in `oauth_sessions` (one row per
 * DID). Both are sealed (`seal.ts`). The DPoP private key is stored as a JWK and turned back into a
 * key object on the way out.
 *
 * Also the lock the client takes around a token refresh. A refresh token can be used once, so two
 * machines refreshing the same session at once would leave one of them holding a dead token: the
 * lock is a Postgres advisory lock, which every app machine sees.
 */

import { JoseKey } from '@atproto/jwk-jose';
import type { InternalStateData, RuntimeLock, Session, SessionStore, StateStore } from '@atproto/oauth-client';
import type postgres from 'postgres';
import type { Db } from '../db/client.ts';
import type { Sealer } from './seal.ts';

/** A sign-in that has not come back within this long has been abandoned. */
export const STATE_TTL_SECONDS = 60 * 60;

const STATE_PURPOSE = 'oauth-state';
const SESSION_PURPOSE = 'oauth-session';

type WithKey = { dpopKey: { privateJwk?: unknown } };

function serialize<T extends WithKey>(value: T): string {
	const { dpopKey, ...rest } = value;
	const dpopJwk = dpopKey.privateJwk;
	if (!dpopJwk) throw new Error('The DPoP key has no private part to store.');
	return JSON.stringify({ ...rest, dpopJwk });
}

async function deserialize<T>(json: string): Promise<T | undefined> {
	try {
		const { dpopJwk, ...rest } = JSON.parse(json) as { dpopJwk: Record<string, unknown> };
		const dpopKey = await JoseKey.fromJWK(dpopJwk);
		return { ...rest, dpopKey } as T;
	} catch {
		return undefined;
	}
}

export function createStateStore(db: Db, sealer: Sealer, prefix = ''): StateStore & { purge(): Promise<number> } {
	// A prefixed store's rows are invisible to an unprefixed one: its `get` looks up the bare key.
	const k = (key: string) => prefix + key;
	return {
		async set(rawKey, value) {
			const key = k(rawKey);
			const sealed = sealer.seal(STATE_PURPOSE, key, serialize(value));
			await db`
				INSERT INTO oauth_states (key, value, expires_at)
				VALUES (${key}, ${sealed}, now() + make_interval(secs => ${STATE_TTL_SECONDS}))
				ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
			`;
			// Abandoned sign-ins would otherwise pile up; starting a new one is a fine time to sweep.
			await db`DELETE FROM oauth_states WHERE expires_at <= now()`;
		},
		async get(rawKey) {
			if (typeof rawKey !== 'string' || rawKey.length > 200) return undefined;
			const key = k(rawKey);
			const [row] = await db<{ value: string }[]>`
				SELECT value FROM oauth_states WHERE key = ${key} AND expires_at > now()
			`;
			if (!row) return undefined;
			const json = sealer.open(STATE_PURPOSE, key, row.value);
			return json ? deserialize<InternalStateData>(json) : undefined;
		},
		async del(rawKey) {
			await db`DELETE FROM oauth_states WHERE key = ${k(rawKey)}`;
		},
		async purge() {
			const rows = await db`DELETE FROM oauth_states WHERE expires_at <= now() RETURNING key`;
			return rows.length;
		}
	};
}

export function createSessionStore(db: Db, sealer: Sealer): SessionStore {
	return {
		async set(did, value) {
			const sealed = sealer.seal(SESSION_PURPOSE, did, serialize(value));
			await db`
				INSERT INTO oauth_sessions (did, value, updated_at)
				VALUES (${did}, ${sealed}, now())
				ON CONFLICT (did) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
			`;
		},
		async get(did) {
			const [row] = await db<{ value: string }[]>`SELECT value FROM oauth_sessions WHERE did = ${did}`;
			if (!row) return undefined;
			const json = sealer.open(SESSION_PURPOSE, did, row.value);
			return json ? deserialize<Session>(json) : undefined;
		},
		async del(did) {
			await db`DELETE FROM oauth_sessions WHERE did = ${did}`;
		}
	};
}

/**
 * A lock shared by every app machine, held on one reserved connection while `fn` runs. Waits up
 * to `waitMs` for another holder, then gives up rather than leave a request hanging.
 */
export function createPgLock(sql: postgres.Sql, waitMs = 15_000): RuntimeLock {
	return async (name, fn) => {
		const conn = await sql.reserve();
		try {
			const deadline = Date.now() + waitMs;
			for (;;) {
				const [{ locked }] = await conn<{ locked: boolean }[]>`
					SELECT pg_try_advisory_lock(hashtextextended(${'oauth-lock:' + name}, 0)) AS locked
				`;
				if (locked) break;
				if (Date.now() > deadline) throw new Error('Timed out waiting for another sign-in refresh to finish.');
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			try {
				return await fn();
			} finally {
				await conn`SELECT pg_advisory_unlock(hashtextextended(${'oauth-lock:' + name}, 0))`;
			}
		} finally {
			conn.release();
		}
	};
}
