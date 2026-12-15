/**
 * The admin audit trail: one row per thing a site admin (or the system, with no actor) did to an
 * account. Always written in the same transaction as the change it describes.
 */

import type { Db } from '../db/client.ts';

export interface AuditInput {
	/** The admin who acted, or null when the system did (a site admin named in the environment). */
	actorId: string | null;
	/** Dotted verbs: `account.suspend`, `admin.bootstrap`, `invite.create`. */
	action: string;
	targetAccountId?: string | null;
	detail?: Record<string, unknown>;
}

export async function recordAudit(db: Db, input: AuditInput): Promise<void> {
	await db`
		INSERT INTO admin_audit (actor_id, action, target_account_id, detail)
		VALUES (
			${input.actorId},
			${input.action},
			${input.targetAccountId ?? null},
			${db.json((input.detail ?? {}) as never)}
		)
	`;
}
