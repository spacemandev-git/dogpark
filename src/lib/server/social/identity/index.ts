/**
 * Who a social API request is from, as the API is told it (`app.fetch(request, { identity })`),
 * and what the live gateway needs of accounts: their OAuth sessions (`createPersonSessions`) and
 * who people search may show (`createPeopleDirectory`).
 *
 * There is one sign-in, the platform's. A signed-in person's `access` to the social space comes
 * from what their stored OAuth session was granted (`access.ts`); with `DEV_AUTH=1` everyone is
 * `granted`, since dev sign-in has no OAuth session and the gateway is the in-memory one. Resolving
 * a `granted` person also brings their social profile in line with their account (`profile.ts`).
 * A suspended account never gets this far: it has no session (`core/sessions.ts`).
 *
 * Loaded only with the social space on (by `mount.ts` and `runtime.ts`). The pieces the site's
 * own routes need with it off (`recordSocialGrant`, `forgetAccess`, the sign-out hook) live in
 * `access.ts` and `signed-out.ts`, which import nothing of the social API.
 */

import type { PeopleDirectory, PersonSessions, RequestIdentity } from '@dogpark/api';
import { getOAuth, getSocialOAuth } from '#lib/server/atproto/index.ts';
import { devAuthEnabled } from '#lib/server/config.ts';
import type { SessionUser } from '#lib/server/core/types.ts';
import type { Db } from '#lib/server/db/client.ts';
import { sql } from '#lib/server/db/index.ts';
import { accessFor } from './access.ts';
import { onSignedOut } from './signed-out.ts';
import { createDirectory } from './directory.ts';
import { createProfileSync } from './profile.ts';
import { personSessionsOver } from './sessions.ts';

export { forgetAccess, recordSocialGrant, type SocialAccess } from './access.ts';
export { onSignedOut, onSuspensionChanged, signedOut, type SignedOut } from './signed-out.ts';

/** The scope of the account's stored OAuth session, read without refreshing it. */
async function storedScope(did: string): Promise<string | null> {
	const oauth = await getOAuth();
	const session = await oauth.sessionStore.get(did);
	return session?.tokenSet.scope ?? null;
}

let profiles: ReturnType<typeof createProfileSync> | null = null;

/**
 * Brings a granted person's social profile in line with their account row. The index is the
 * running social space's; this module is only reached through `mount.ts` once that has started,
 * so the import below finds it built. Best effort: a failure is logged and the request goes on.
 */
async function syncProfile(accountId: string): Promise<void> {
	try {
		if (!profiles) {
			const { socialRuntime } = await import('../runtime.ts');
			profiles = createProfileSync({ db: sql, index: (await socialRuntime()).index });
		}
		await profiles.sync(accountId);
	} catch (error) {
		console.warn('[social] could not bring a profile up to date:', error instanceof Error ? error.message : String(error));
	}
}

/** Who is asking, for the social API, or null for a visitor. */
export async function requestIdentity(user: SessionUser | null): Promise<RequestIdentity | null> {
	if (!user) return null;
	const access = devAuthEnabled ? 'granted' : await accessFor({ db: sql, readScope: storedScope }, user.did);
	if (access === 'granted') await syncProfile(user.id);
	return {
		did: user.did,
		handle: user.handle ?? 'handle.invalid',
		sessionId: user.sessionId,
		access
	};
}

/**
 * The live gateway's way to act as a person: their stored OAuth session, through the social
 * space's OAuth client (`getSocialOAuth`, which keeps its stores in the site's database, the one
 * `db` is; the parameter keeps every factory here the same shape).
 */
export function createPersonSessions(_db: Db): PersonSessions {
	return personSessionsOver(getSocialOAuth);
}

/** Who people search may show: everyone but a suspended account (`directory.ts`). */
export function createPeopleDirectory(db: Db): PeopleDirectory {
	const directory = createDirectory(db);
	// A suspension signs the account out everywhere: read the suspended set again at once, so they
	// leave people search now rather than at the next tick.
	onSignedOut((event) => (event.sessionId === null ? directory.refresh() : undefined));
	return directory;
}
