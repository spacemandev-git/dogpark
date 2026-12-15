/**
 * The social API's `PersonSessions` on the site's own OAuth sessions: how the live gateway acts as
 * a person at their PDS. It restores the session their sign-in stored (`restoreSession`,
 * refreshing under the shared lock when due) and hands over its `fetchHandler`, which sends
 * DPoP-bound requests to their PDS only, through the client's `fetch`: `safe-fetch`'s SSRF
 * guard with `SOCIAL_FETCH_BUDGET` (30 s, 8 MB) rather than sign-in's 10 s / 1 MB.
 *
 * A session that is gone (signed out, revoked, a refresh the PDS refused, which deletes it) is
 * null, and the API asks them to sign in again. A session that is still stored but could not
 * be restored right now (their PDS did not answer a refresh) is an upstream failure instead, so a
 * slow server never looks like a missing permission.
 */

import { ApiError, type PersonSession, type PersonSessions } from '@dogpark/api';
import type { AppOAuth } from '#lib/server/atproto/client.ts';
import { restoreSession } from '#lib/server/atproto/flow.ts';
import { forgetAccess } from './access.ts';

export function personSessionsOver(oauth: () => Promise<AppOAuth>): PersonSessions {
	return {
		async restore(did): Promise<PersonSession | null> {
			const app = await oauth();
			try {
				const session = await restoreSession(app, did);
				return { did: session.did, fetchHandler: (path, init) => session.fetchHandler(path, init) };
			} catch (error) {
				const stored = await Promise.resolve()
					.then(() => app.sessionStore.get(did))
					.catch(() => undefined);
				if (!stored) {
					// What the cached access said no longer holds.
					forgetAccess(did);
					return null;
				}
				throw new ApiError('UpstreamFailure', 'Your account’s server did not answer. Try again in a moment.', {
					cause: error
				});
			}
		}
	};
}
