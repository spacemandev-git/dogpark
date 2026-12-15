/**
 * What a person changes about their own account on /account: their name and bio, and deleting
 * what Dog Park keeps about them.
 */

import { LIMITS } from '@dogpark/shared';
import { inTransaction, type Db } from '../db/client.ts';
import type { Account } from '../core/types.ts';

/** The social space's limits, so a name or bio set here fits there unchanged. */
export const PROFILE_LIMITS = { name: LIMITS.displayNameMax, bio: LIMITS.bioMax } as const;

export type ProfileErrors = Partial<Record<'name' | 'bio', string>>;

/** Counted as people see characters (code points). */
const length = (text: string) => Array.from(text).length;

/** The form's values, trimmed, or what is wrong with them. */
export function parseProfile(form: FormData): { values: { name: string; bio: string }; errors: ProfileErrors } {
	const read = (key: string) => {
		const value = form.get(key);
		return typeof value === 'string' ? value.slice(0, 10_000) : '';
	};
	const name = read('name').trim().replace(/\s+/g, ' ');
	const bio = read('bio').trim().replace(/\r\n/g, '\n');
	const errors: ProfileErrors = {};
	if (!name) errors.name = 'Give a name: it is how people see you.';
	else if (length(name) > PROFILE_LIMITS.name) errors.name = `Keep your name to ${PROFILE_LIMITS.name} characters.`;
	if (length(bio) > PROFILE_LIMITS.bio) errors.bio = `Keep your bio to ${PROFILE_LIMITS.bio} characters.`;
	return { values: { name, bio }, errors };
}

export async function updateProfile(db: Db, accountId: string, values: { name: string; bio: string }): Promise<Account> {
	const [row] = await db<Account[]>`
		UPDATE accounts SET name = ${values.name}, bio = ${values.bio || null}, updated_at = now()
		WHERE id = ${accountId}
		RETURNING *
	`;
	if (!row) throw new Error('That account no longer exists.');
	return row;
}

/**
 * What other parts of this server keep about a person, outside the accounts tables: the
 * communities' (outside groups they added to an app, member handles) and the social index's (their
 * profile's copy, onboarding, chat key backup, last location).
 */
export interface ForgetElsewhere {
	communities?: { forgetPerson(did: string): Promise<void> };
	social?: { forgetPerson(did: string): Promise<void> };
}

/** This server's own: the loaded communities, and the social space if it is on and running. */
async function thisServer(): Promise<ForgetElsewhere> {
	const { communities } = await import('../site.ts');
	const { socialEnabled } = await import('../config.ts');
	const social = socialEnabled ? await (await import('../social/runtime.ts')).socialRuntime().catch(() => undefined) : undefined;
	return { communities: communities(), ...(social ? { social } : {}) };
}

/**
 * Deletes what this site keeps about an account: the row, its picture, sessions and hand-off codes
 * (by cascade), the record of its server refusing permissions, and what the communities and the
 * social index keep of the person (`ForgetElsewhere`). Its OAuth session is the caller's to end
 * first (`atproto/end.ts`), since that reaches the PDS; its push devices go when the caller says
 * every session ended (`signedOut`). The atproto account itself, what is in its repository, and
 * its memberships of groups (which are records on the group host) are not touched.
 */
export async function deleteAccountData(
	db: Db,
	account: Pick<Account, 'id' | 'did'>,
	elsewhere?: ForgetElsewhere
): Promise<void> {
	await inTransaction(db, async (tx) => {
		await tx`DELETE FROM oauth_scope_refusals WHERE did = ${account.did}`;
		await tx`DELETE FROM accounts WHERE id = ${account.id}`;
	});
	// After the account is gone, so a failure here never leaves a half-deleted account that can still sign in.
	const others = elsewhere ?? (await thisServer());
	for (const [part, store] of Object.entries(others)) {
		await store?.forgetPerson(account.did).catch((error: unknown) => {
			console.error('account: deleting what is kept elsewhere failed', { part, error: error instanceof Error ? error.message : 'error' });
		});
	}
}
