/** What the admin pages read: finding accounts, one account with its sessions and history, the audit log. */

import type { Db } from '../db/client.ts';
import { isUuid } from '../core/accounts.ts';
import type { Account } from '../core/types.ts';

export const PAGE_SIZE = 50;

export interface AccountRow {
	id: string;
	did: string;
	handle: string | null;
	name: string;
	email: string | null;
	isSiteAdmin: boolean;
	isSuspended: boolean;
	createdAt: Date;
	lastLoginAt: Date | null;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Accounts matching `q` (a name, handle, email or DID, in part; a DID exactly), newest first.
 * `suspended` keeps only suspended accounts.
 */
export async function findAccounts(
	db: Db,
	query: { q?: string; suspended?: boolean; page?: number }
): Promise<{ rows: AccountRow[]; total: number }> {
	const q = (query.q ?? '').trim().slice(0, 200);
	const like = `%${escapeLike(q.toLowerCase())}%`;
	const where = db`
		WHERE (${q === ''} OR did = ${q} OR lower(name) LIKE ${like} OR lower(handle) LIKE ${like} OR email LIKE ${like})
		  AND (${!query.suspended} OR is_suspended)
	`;
	const page = Math.max(1, Math.min(query.page ?? 1, 10_000));
	const [rows, [{ total }]] = await Promise.all([
		db<AccountRow[]>`
			SELECT id, did, handle, name, email, is_site_admin, is_suspended, created_at, last_login_at
			FROM accounts ${where}
			ORDER BY created_at DESC, id
			LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}
		`,
		db<{ total: number }[]>`SELECT count(*)::int AS total FROM accounts ${where}`
	]);
	return { rows, total };
}

export interface AuditRow {
	id: string;
	action: string;
	detail: Record<string, unknown>;
	createdAt: Date;
	actorId: string | null;
	actorName: string | null;
	targetAccountId: string | null;
	targetName: string | null;
	targetHandle: string | null;
}

/** The audit log, newest first, of one account or of everyone. */
export async function listAudit(db: Db, options: { accountId?: string; page?: number; limit?: number } = {}): Promise<AuditRow[]> {
	const limit = options.limit ?? PAGE_SIZE;
	const page = Math.max(1, options.page ?? 1);
	const accountId = options.accountId && isUuid(options.accountId) ? options.accountId : null;
	return db<AuditRow[]>`
		SELECT l.id, l.action, l.detail, l.created_at, l.actor_id, a.name AS actor_name,
			l.target_account_id, t.name AS target_name, t.handle AS target_handle
		FROM admin_audit l
		LEFT JOIN accounts a ON a.id = l.actor_id
		LEFT JOIN accounts t ON t.id = l.target_account_id
		WHERE (${accountId}::uuid IS NULL OR l.target_account_id = ${accountId})
		ORDER BY l.created_at DESC, l.id
		LIMIT ${limit} OFFSET ${(page - 1) * limit}
	`;
}

export interface Overview {
	accounts: number;
	suspended: number;
	siteAdmins: number;
	signedInLastWeek: number;
}

export async function overview(db: Db): Promise<Overview> {
	const [row] = await db<Overview[]>`
		SELECT
			count(*)::int AS accounts,
			count(*) FILTER (WHERE is_suspended)::int AS suspended,
			count(*) FILTER (WHERE is_site_admin)::int AS site_admins,
			count(*) FILTER (WHERE last_login_at > now() - interval '7 days')::int AS signed_in_last_week
		FROM accounts
	`;
	return row;
}

/** The account, who suspended it, and how many sessions it has. */
export async function accountDetail(
	db: Db,
	id: string
): Promise<{ account: Account; suspendedByName: string | null; sessions: number } | null> {
	if (!isUuid(id)) return null;
	const [row] = await db<(Account & { suspendedByName: string | null; sessions: number })[]>`
		SELECT a.*, s.name AS suspended_by_name,
			(SELECT count(*)::int FROM sessions WHERE account_id = a.id AND expires_at > now()) AS sessions
		FROM accounts a LEFT JOIN accounts s ON s.id = a.suspended_by
		WHERE a.id = ${id}
	`;
	if (!row) return null;
	const { suspendedByName, sessions, ...account } = row;
	return { account, suspendedByName, sessions };
}
