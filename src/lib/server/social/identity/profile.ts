/**
 * The account is the profile: the social space's `user` row for a person is a copy of their
 * account row (handle, name as the display name, bio, picture), made to match whenever their
 * identity is resolved for a social request. There is no second place to edit a name; the
 * platform's /account page is it, and a change there shows in every community's app on the
 * person's next request (within `PROFILE_SYNC_MS`).
 *
 * Writes only when something differs. A write moves `updatedAt` forward, which is what makes the
 * social API publish the person's `space.dogpark.profile` record again (`directory.ts` `listed`,
 * `auth/middleware.ts`).
 */

import { LIMITS } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/index';
import { avatarUrl } from '#lib/avatar.ts';
import type { Db } from '#lib/server/db/client.ts';
import type { Account } from '#lib/server/core/types.ts';

/** What of an account the copy is made from. */
export type AccountProfile = Pick<Account, 'id' | 'did' | 'handle' | 'name' | 'bio' | 'avatarVersion'>;

/** The fields of the social `user` row that come from the account row. */
export interface ProfileCopy {
	handle: string;
	displayName: string;
	bio: string;
	/** `/avatars/<accountId>?v=<version>`, or empty when the account has no picture. */
	avatarUrl: string;
}

/** How often, at most, one account row is read again to compare. */
export const PROFILE_SYNC_MS = 60_000;

/** At most `max` characters, counted as people see them (code points), trimmed. */
function clip(text: string, max: number): string {
	return Array.from(text.trim()).slice(0, max).join('').trim();
}

export function profileCopy(account: AccountProfile): ProfileCopy {
	// A handle that no longer resolves is stored as atproto spells that.
	const handle = (account.handle ?? 'handle.invalid').toLowerCase();
	const name = clip(account.name ?? '', LIMITS.displayNameMax);
	return {
		handle,
		displayName: name || clip(handle.split('.')[0] ?? '', LIMITS.displayNameMax),
		bio: clip(account.bio ?? '', LIMITS.bioMax),
		avatarUrl: avatarUrl(account) ?? ''
	};
}

/**
 * Makes the person's social `user` row match their account row. Creates it when missing (the API's
 * middleware adds the private row). Returns whether it wrote.
 */
export async function syncAccountProfile(
	index: Pick<ServiceIndex, 'getUser' | 'putUser'>,
	account: AccountProfile,
	now: number
): Promise<boolean> {
	const copy = profileCopy(account);
	const row = index.getUser(account.did);
	if (!row) {
		await index.putUser({ did: account.did, ...copy, e2eePublicKey: '', createdAt: now, updatedAt: now });
		return true;
	}
	if (
		row.handle === copy.handle &&
		row.displayName === copy.displayName &&
		row.bio === copy.bio &&
		row.avatarUrl === copy.avatarUrl
	) {
		return false;
	}
	await index.putUser({ ...row, ...copy, updatedAt: Math.max(now, row.updatedAt + 1) });
	return true;
}

export async function readAccountProfile(db: Db, accountId: string): Promise<AccountProfile | null> {
	const [row] = await db<AccountProfile[]>`
		SELECT id, did, handle, name, bio, avatar_version FROM accounts WHERE id = ${accountId}
	`;
	return row ?? null;
}

/** Remembers when each account was last compared, so a busy one costs one read a minute. */
export function createProfileSync(deps: {
	db: Db;
	index: Pick<ServiceIndex, 'getUser' | 'putUser'>;
	now?: () => number;
}) {
	const checkedAt = new Map<string, number>();
	return {
		async sync(accountId: string): Promise<void> {
			const now = deps.now?.() ?? Date.now();
			const last = checkedAt.get(accountId);
			if (last !== undefined && now - last < PROFILE_SYNC_MS) return;
			checkedAt.set(accountId, now);
			const account = await readAccountProfile(deps.db, accountId);
			if (account) await syncAccountProfile(deps.index, account, now);
		},
		/** Compares on the next request instead of waiting out the minute (after an edit on /account). */
		forget(accountId: string): void {
			checkedAt.delete(accountId);
		}
	};
}
