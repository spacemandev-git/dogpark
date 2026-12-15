/**
 * Signing out of this host: this browser's session here ends, and no other. Signed in to the
 * platform and two communities, signing out of one leaves the other two. A POST (a form with one
 * button), never a link, and from this host's own pages only (`request-guard.ts`).
 *
 * When it was the account's last session anywhere, its OAuth session is revoked at its PDS and
 * forgotten here too: nothing is left that could act for it.
 *
 * A form gets a redirect home; the social client, which asks for JSON, gets `{ ok: true }`.
 */

import { json, redirect } from '@sveltejs/kit';
import { clearCookie, readCookie } from '#lib/server/cookies.ts';
import { countSessions, deleteSession } from '#lib/server/core/sessions.ts';
import { sql } from '#lib/server/db/index.ts';
import { forgetSession } from '#lib/server/atproto/flow.ts';
import { getOAuth } from '#lib/server/atproto/index.ts';
import { signedOut } from '#lib/server/social/identity/signed-out.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ cookies, locals, request }) => {
	await deleteSession(sql, readCookie(cookies, 'session'));
	clearCookie(cookies, 'session');

	const user = locals.user;
	if (user) {
		const remaining = await countSessions(sql, user.id);
		// Signing out must work even if the OAuth client cannot be built (a broken key, say).
		if (remaining === 0) await getOAuth().then((oauth) => forgetSession(oauth, user.did), () => undefined);
		await signedOut({ did: user.did, sessionId: remaining === 0 ? null : user.sessionId });
	}
	if ((request.headers.get('accept') ?? '').includes('application/json')) return json({ ok: true });
	redirect(303, '/');
};
