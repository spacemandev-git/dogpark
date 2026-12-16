/**
 * Everything a site admin can do to an account. Each function does its checks, its change and its
 * `admin_audit` row in one transaction, so a refused or failed action leaves no trace and a
 * completed one always has its audit row.
 *
 * A refusal is an `AdminActionError` whose message is written for the admin to read.
 */

import { inTransaction, type Db } from '../db/client.ts';
import { isUuid } from '../core/accounts.ts';
import { recordAudit } from '../core/audit.ts';
import { deleteAccountSessions } from '../core/sessions.ts';
import type { Account } from '../core/types.ts';
import { endOAuthSession, type RevokeOAuth } from '../atproto/end.ts';
import { PdsAdminError, type PdsAdmin } from '../atproto/pds-admin.ts';
import { signedOut, suspensionChanged } from '../social/identity/signed-out.ts';

export type AdminActionErrorCode = 'not_found' | 'invalid' | 'no_change' | 'self' | 'is_admin' | 'pds';

export class AdminActionError extends Error {
	constructor(
		readonly code: AdminActionErrorCode,
		message: string
	) {
		super(message);
		this.name = 'AdminActionError';
	}
}

export const MAX_REASON_LENGTH = 500;
export const MAX_INVITE_USES = 100;
export const MAX_INVITE_NOTE_LENGTH = 200;

/**
 * What ending an account's sessions also reaches beyond this database: their OAuth session,
 * revoked at their PDS (the route passes the app's `forgetSession`). Its row here goes either way.
 */
export interface SessionEndOptions {
	revokeOAuth?: RevokeOAuth;
}

function cleanReason(reason: string | null | undefined, required: boolean): string | null {
	const text = (reason ?? '').trim().replace(/\s+/g, ' ');
	if (!text) {
		if (required) throw new AdminActionError('invalid', 'Give a reason. It is kept in the audit log.');
		return null;
	}
	if (text.length > MAX_REASON_LENGTH) throw new AdminActionError('invalid', `Keep the reason under ${MAX_REASON_LENGTH} characters.`);
	return text;
}

async function lockAccount(tx: Db, id: string): Promise<Account> {
	const [account] = isUuid(id) ? await tx<Account[]>`SELECT * FROM accounts WHERE id = ${id} FOR UPDATE` : [];
	if (!account) throw new AdminActionError('not_found', 'That account does not exist.');
	return account;
}

/**
 * After a suspension or "sign out everywhere" has committed: nothing may act for the account any
 * more. Its OAuth session goes (the social space acts through it too), and everything in this
 * process holding something for it hears so (`signedOut`: realtime connections, cached access).
 */
async function endEverywhere(db: Db, did: string, options: SessionEndOptions): Promise<void> {
	await endOAuthSession(db, did, options.revokeOAuth);
	await signedOut({ did, sessionId: null });
}

/** Suspends an account: every session ends at once, and it cannot sign in again until restored. */
export async function suspendAccount(
	db: Db,
	input: { actorId: string; accountId: string; reason: string },
	options: SessionEndOptions = {}
): Promise<{ account: Account; sessionsEnded: number }> {
	const reason = cleanReason(input.reason, true);
	const result = await inTransaction(db, async (tx) => {
		const account = await lockAccount(tx, input.accountId);
		if (account.id === input.actorId) throw new AdminActionError('self', 'You cannot suspend yourself.');
		if (account.isSuspended) throw new AdminActionError('no_change', 'That account is already suspended.');
		if (account.isSiteAdmin) throw new AdminActionError('is_admin', 'That account is a site admin. Site admins cannot be suspended here.');
		const [updated] = await tx<Account[]>`
			UPDATE accounts SET
				is_suspended = true, suspended_at = now(), suspended_by = ${input.actorId}, suspend_reason = ${reason},
				updated_at = now()
			WHERE id = ${account.id}
			RETURNING *
		`;
		const sessionsEnded = await deleteAccountSessions(tx, account.id);
		await tx`DELETE FROM handoff_codes WHERE account_id = ${account.id}`;
		await recordAudit(tx, { actorId: input.actorId, action: 'account.suspend', targetAccountId: account.id, detail: { reason, sessionsEnded } });
		return { account: updated, sessionsEnded };
	});
	await endEverywhere(db, result.account.did, options);
	suspensionChanged();
	return result;
}

export async function restoreAccount(db: Db, input: { actorId: string; accountId: string; reason?: string | null }): Promise<Account> {
	const reason = cleanReason(input.reason, false);
	const restored = await inTransaction(db, async (tx) => {
		const account = await lockAccount(tx, input.accountId);
		if (!account.isSuspended) throw new AdminActionError('no_change', 'That account is not suspended.');
		const [updated] = await tx<Account[]>`
			UPDATE accounts SET is_suspended = false, suspended_at = NULL, suspended_by = NULL, suspend_reason = NULL, updated_at = now()
			WHERE id = ${account.id}
			RETURNING *
		`;
		await recordAudit(tx, { actorId: input.actorId, action: 'account.restore', targetAccountId: account.id, detail: { reason } });
		return updated;
	});
	suspensionChanged();
	return restored;
}

/** Ends every session of an account, on the platform and in every community, and its OAuth session. */
export async function signOutEverywhere(
	db: Db,
	input: { actorId: string; accountId: string; reason?: string | null },
	options: SessionEndOptions = {}
): Promise<number> {
	const reason = cleanReason(input.reason, false);
	const { did, count } = await inTransaction(db, async (tx) => {
		const account = await lockAccount(tx, input.accountId);
		const [{ oauth }] = await tx<{ oauth: boolean }[]>`SELECT EXISTS (SELECT 1 FROM oauth_sessions WHERE did = ${account.did}) AS oauth`;
		const count = await deleteAccountSessions(tx, account.id);
		// An OAuth session left with no site session still acts for them in the social space.
		if (count === 0 && !oauth) throw new AdminActionError('no_change', 'That account has no sessions to end.');
		await recordAudit(tx, { actorId: input.actorId, action: 'sessions.revoke', targetAccountId: account.id, detail: { reason, sessionsEnded: count } });
		return { did: account.did, count };
	});
	await endEverywhere(db, did, options);
	return count;
}

// ── invite codes for our PDS ─────────────────────────────────────────────────────────────────
// The PDS holds the codes, so its call comes first and cannot share the transaction: a code it
// made that could not be recorded here is disabled again, and a code disabled there is marked here
// afterwards (the PDS refusing leaves nothing changed).

function pdsRefusal(err: unknown): never {
	if (err instanceof PdsAdminError) throw new AdminActionError('pds', err.message);
	throw err;
}

export async function issueInvite(db: Db, pds: PdsAdmin, input: { actorId: string; useCount: number; note?: string | null }): Promise<string> {
	if (!Number.isInteger(input.useCount) || input.useCount < 1 || input.useCount > MAX_INVITE_USES) {
		throw new AdminActionError('invalid', `A code can be used between 1 and ${MAX_INVITE_USES} times.`);
	}
	const note = (input.note ?? '').trim().replace(/\s+/g, ' ') || null;
	if (note && note.length > MAX_INVITE_NOTE_LENGTH) throw new AdminActionError('invalid', `Keep the note under ${MAX_INVITE_NOTE_LENGTH} characters.`);
	const code = await pds.createInviteCode(input.useCount).catch(pdsRefusal);
	try {
		await inTransaction(db, async (tx) => {
			await tx`INSERT INTO pds_invites (code, use_count, note, created_by) VALUES (${code}, ${input.useCount}, ${note}, ${input.actorId})`;
			await recordAudit(tx, { actorId: input.actorId, action: 'invite.create', detail: { code, useCount: input.useCount, note } });
		});
	} catch (err) {
		await pds.disableInviteCodes([code]).catch(() => {});
		throw err;
	}
	return code;
}

export async function disableInvite(db: Db, pds: PdsAdmin, input: { actorId: string; code: string; reason?: string | null }): Promise<void> {
	const code = input.code.trim();
	if (!/^[A-Za-z0-9.-]{4,100}$/.test(code)) throw new AdminActionError('invalid', 'That is not an invite code.');
	const reason = cleanReason(input.reason, false);
	await pds.disableInviteCodes([code]).catch(pdsRefusal);
	await inTransaction(db, async (tx) => {
		await tx`UPDATE pds_invites SET disabled_at = now() WHERE code = ${code} AND disabled_at IS NULL`;
		await recordAudit(tx, { actorId: input.actorId, action: 'invite.disable', detail: { code, reason } });
	});
}
