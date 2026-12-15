/**
 * The list on /admin/invites: our PDS's invite codes (it is the authority on what is left and who
 * used what), with what this site knows about each one (who made it, the note) and the account
 * each use became, where it has signed in here.
 */

import type { Db } from '../db/client.ts';
import type { PdsAdmin } from '../atproto/pds-admin.ts';

export interface InviteUseRow {
	did: string;
	usedAt: string;
	accountId: string | null;
	accountName: string | null;
	handle: string | null;
}

export interface InviteRow {
	code: string;
	useCount: number;
	remaining: number;
	disabled: boolean;
	createdAt: string;
	/** False for a code made outside the site (the deploy script's). */
	madeHere: boolean;
	note: string | null;
	createdByName: string | null;
	uses: InviteUseRow[];
}

export const INVITE_LIST_LIMIT = 200;

export async function listInvites(db: Db, pds: PdsAdmin, limit = INVITE_LIST_LIMIT): Promise<InviteRow[]> {
	const codes = await pds.listInviteCodes(limit);
	if (codes.length === 0) return [];

	const local = await db<{ code: string; note: string | null; createdByName: string | null }[]>`
		SELECT i.code, i.note, c.name AS created_by_name
		FROM pds_invites i
		LEFT JOIN accounts c ON c.id = i.created_by
		WHERE i.code = ANY(${codes.map((c) => c.code)})
	`;
	const byCode = new Map(local.map((row) => [row.code, row]));

	const dids = [...new Set(codes.flatMap((c) => c.uses.map((u) => u.usedBy)))];
	const accounts = dids.length
		? await db<{ id: string; did: string; name: string; handle: string | null }[]>`
				SELECT id, did, name, handle FROM accounts WHERE did = ANY(${dids})
			`
		: [];
	const byDid = new Map(accounts.map((m) => [m.did, m]));

	return codes.map((c) => {
		const row = byCode.get(c.code);
		return {
			code: c.code,
			useCount: c.useCount,
			remaining: c.remaining,
			disabled: c.disabled,
			createdAt: c.createdAt,
			madeHere: row !== undefined,
			note: row?.note ?? null,
			createdByName: row?.createdByName ?? null,
			uses: c.uses.map((u) => {
				const m = byDid.get(u.usedBy);
				return { did: u.usedBy, usedAt: u.usedAt, accountId: m?.id ?? null, accountName: m?.name ?? null, handle: m?.handle ?? null };
			})
		};
	});
}
