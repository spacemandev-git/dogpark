/** Reading account rows, and the session-sized view of one. Writes live with their feature. */

import type { Db } from '../db/client.ts';
import type { Account, SessionUser } from './types.ts';

export async function getAccountById(db: Db, id: string): Promise<Account | null> {
	if (!isUuid(id)) return null;
	const [row] = await db<Account[]>`SELECT * FROM accounts WHERE id = ${id}`;
	return row ?? null;
}

export async function getAccountByDid(db: Db, did: string): Promise<Account | null> {
	const [row] = await db<Account[]>`SELECT * FROM accounts WHERE did = ${did}`;
	return row ?? null;
}

export function toSessionUser(account: Account, sessionId: string): SessionUser {
	return {
		id: account.id,
		did: account.did,
		handle: account.handle,
		name: account.name,
		email: account.email,
		emailVerified: account.emailVerified,
		isSiteAdmin: account.isSiteAdmin,
		avatarVersion: account.avatarVersion,
		termsVersion: account.termsVersion,
		sessionId
	};
}

/**
 * The signed-in person as a community's own domain may know them. Whoever holds that domain could
 * answer for it and replay a cookie sent there, and every page carries `data.user`: so nothing of
 * the account that the community could not see anyway.
 */
export function asSeenOnOwnDomain(user: SessionUser): SessionUser {
	return { ...user, email: null, emailVerified: false, isSiteAdmin: false };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres raises on a malformed uuid; routes check first and answer 404 instead. */
export function isUuid(value: string): boolean {
	return UUID.test(value);
}
