/**
 * Whether a signed-in person may use the social space, from what their stored OAuth session was
 * actually granted, and the record of servers that refused it.
 *
 * - `granted`: the stored session's scope carries the social permissions (`grantsSocial`).
 * - `unsupported`: it does not, and their server refused those permissions at their last sign-in
 *   (`oauth_scope_refusals`, written by the callback through `recordSocialGrant`).
 * - `consent`: it does not, for any other reason: they signed in before the site asked for them,
 *   or their OAuth session is gone. Signing in again (`/login?returnTo=…`) asks for them.
 *
 * The answer is cached per DID for `ACCESS_TTL_MS`, and forgotten on every sign-in and sign-out
 * (`forgetAccess`), so a change shows at once on this machine and within the TTL on others.
 *
 * Nothing here imports the social API: the callback route uses it with the social space off too.
 */

import { grantsSocial } from '@dogpark/shared';
import type { Db } from '#lib/server/db/client.ts';

export type SocialAccess = 'granted' | 'consent' | 'unsupported';

export const ACCESS_TTL_MS = 60_000;
/** Past this many cached people, the oldest answers go first. */
const MAX_CACHED = 10_000;

/** What one person's access is, from the scope their stored session holds (null: no session). */
export function accessFrom(grantedScope: string | null, refused: boolean): SocialAccess {
	if (grantedScope !== null && grantsSocial(grantedScope)) return 'granted';
	return refused ? 'unsupported' : 'consent';
}

export async function isRefused(db: Db, did: string): Promise<boolean> {
	const rows = await db`SELECT 1 FROM oauth_scope_refusals WHERE did = ${did}`;
	return rows.length > 0;
}

/**
 * At the end of a sign-in: what the social space may now do for this account. `social` is what
 * the sign-in asked (`AppState.social`); `grantedScope` is what the server granted.
 *
 * - asked and granted: any old refusal goes;
 * - asked and not granted, or asked without them because the server refused them: refused;
 * - not asked (the social space is off): nothing is recorded.
 *
 * Then the cached answer is forgotten either way, so the next request reads the new session.
 */
export async function recordSocialGrant(
	db: Db,
	did: string,
	social: 'requested' | 'refused' | undefined,
	grantedScope: string
): Promise<void> {
	if (social === 'requested' && grantsSocial(grantedScope)) {
		await db`DELETE FROM oauth_scope_refusals WHERE did = ${did}`;
	} else if (social !== undefined) {
		await db`
			INSERT INTO oauth_scope_refusals (did) VALUES (${did})
			ON CONFLICT (did) DO UPDATE SET refused_at = now()
		`;
	}
	forgetAccess(did);
}

interface Cached {
	access: SocialAccess;
	until: number;
}

const cache = new Map<string, Cached>();

/** Drops the cached answer for `did`: on sign-in, sign-out, ban, and when its session turns out gone. */
export function forgetAccess(did: string): void {
	cache.delete(did);
}

export interface AccessDeps {
	db: Db;
	/** The scope of the stored OAuth session for `did`, without refreshing it, or null when there is none. */
	readScope(did: string): Promise<string | null>;
	now?: () => number;
}

/** The person's access, from the cache while it is fresh. */
export async function accessFor(deps: AccessDeps, did: string): Promise<SocialAccess> {
	const now = deps.now?.() ?? Date.now();
	const hit = cache.get(did);
	if (hit && hit.until > now) return hit.access;
	const [scope, refused] = await Promise.all([deps.readScope(did), isRefused(deps.db, did)]);
	const access = accessFrom(scope, refused);
	if (cache.size >= MAX_CACHED) {
		const oldest = cache.keys().next();
		if (!oldest.done) cache.delete(oldest.value);
	}
	cache.delete(did);
	cache.set(did, { access, until: now + ACCESS_TTL_MS });
	return access;
}
