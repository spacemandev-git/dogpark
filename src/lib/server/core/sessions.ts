/**
 * Browser sessions. The cookie holds a random token; the database holds only its SHA-256, so a
 * copy of the database signs nobody in. A session belongs to the one host its cookie was set on,
 * and is refused anywhere else even if the cookie were carried there. It lasts 30 days from its
 * last use.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/client.ts';
import { toSessionUser } from './accounts.ts';
import type { Account, SessionUser } from './types.ts';

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

/** How stale `last_seen_at` may get before a request bothers to write it. */
const TOUCH_AFTER_SECONDS = 60 * 15;

export class SuspendedError extends Error {
	constructor() {
		super('This account has been suspended.');
		this.name = 'SuspendedError';
	}
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/** Starts a session on `host` for an account that has just proved who it is. Refuses a suspended one. */
export async function createSession(
	db: Db,
	account: Pick<Account, 'id' | 'isSuspended'>,
	options: { host: string; userAgent?: string | null }
): Promise<{ token: string; id: string }> {
	if (account.isSuspended) throw new SuspendedError();
	const token = randomBytes(32).toString('base64url');
	const [row] = await db<{ id: string }[]>`
		INSERT INTO sessions (account_id, token_hash, host, user_agent, expires_at)
		VALUES (
			${account.id}, ${hashToken(token)}, ${options.host}, ${options.userAgent?.slice(0, 400) ?? null},
			now() + make_interval(secs => ${SESSION_TTL_SECONDS})
		)
		RETURNING id
	`;
	return { token, id: row.id };
}

/** The account a cookie token belongs to on `host`, or null: unknown, expired, another host's, or suspended. */
export async function getSessionUser(db: Db, token: string | undefined | null, host: string): Promise<SessionUser | null> {
	if (!token || token.length > 200) return null;
	const [row] = await db<(Account & { sessionId: string; sessionLastSeenAt: Date })[]>`
		SELECT a.*, s.id AS session_id, s.last_seen_at AS session_last_seen_at
		FROM sessions s
		JOIN accounts a ON a.id = s.account_id
		WHERE s.token_hash = ${hashToken(token)} AND s.host = ${host} AND s.expires_at > now()
	`;
	if (!row) return null;
	if (row.isSuspended) {
		await db`DELETE FROM sessions WHERE account_id = ${row.id}`;
		return null;
	}
	if (Date.now() - row.sessionLastSeenAt.getTime() > TOUCH_AFTER_SECONDS * 1000) {
		await db`
			UPDATE sessions
			SET last_seen_at = now(), expires_at = now() + make_interval(secs => ${SESSION_TTL_SECONDS})
			WHERE id = ${row.sessionId}
		`;
	}
	return toSessionUser(row, row.sessionId);
}

export async function deleteSession(db: Db, token: string | undefined | null): Promise<void> {
	if (!token) return;
	await db`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`;
}

/** Ends every session of an account: signing out everywhere, or a suspension. */
export async function deleteAccountSessions(db: Db, accountId: string): Promise<number> {
	const rows = await db`DELETE FROM sessions WHERE account_id = ${accountId} RETURNING id`;
	return rows.length;
}

export async function countSessions(db: Db, accountId: string): Promise<number> {
	const [{ count }] = await db<{ count: number }[]>`
		SELECT count(*)::int AS count FROM sessions WHERE account_id = ${accountId} AND expires_at > now()
	`;
	return count;
}

export interface SessionRow {
	id: string;
	host: string;
	userAgent: string | null;
	createdAt: Date;
	lastSeenAt: Date;
}

/** Where an account is signed in, most recently used first. */
export async function listSessions(db: Db, accountId: string): Promise<SessionRow[]> {
	return db<SessionRow[]>`
		SELECT id, host, user_agent, created_at, last_seen_at FROM sessions
		WHERE account_id = ${accountId} AND expires_at > now()
		ORDER BY last_seen_at DESC
	`;
}

/** Ends one of the account's own sessions by its id (from /account). True if there was one. */
export async function deleteSessionById(db: Db, accountId: string, sessionId: string): Promise<boolean> {
	const rows = await db`DELETE FROM sessions WHERE id = ${sessionId} AND account_id = ${accountId} RETURNING id`;
	return rows.length > 0;
}

/** Housekeeping, with expired hand-off codes; safe to call any time. */
export async function deleteExpired(db: Db): Promise<void> {
	await db`DELETE FROM sessions WHERE expires_at <= now()`;
	await db`DELETE FROM handoff_codes WHERE expires_at <= now()`;
}
