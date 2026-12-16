/**
 * Signing out everywhere, by the person themselves (a site admin does it for them from
 * /admin/accounts/<id>): every session goes, on the platform and in every community, their OAuth
 * session is revoked at their PDS and deleted here, and the social space hears so. A POST from this
 * host's own pages only, like /logout, and never on a community's own domain: whoever holds that
 * domain could send one for them, and a session there is for that community alone (`own-domain.ts`).
 *
 * The social client asks for JSON and must learn whether it worked (someone doing this for a lost
 * phone); a form gets a redirect home.
 */

import { json, redirect } from '@sveltejs/kit';
import { clearCookie } from '#lib/server/cookies.ts';
import { deleteAccountSessions } from '#lib/server/core/sessions.ts';
import { sql } from '#lib/server/db/index.ts';
import { endOAuthSession } from '#lib/server/atproto/end.ts';
import { forgetSession } from '#lib/server/atproto/flow.ts';
import { getOAuth } from '#lib/server/atproto/index.ts';
import { isOwnDomainHost, platformAddressOf } from '#lib/server/site.ts';
import { signedOut } from '#lib/server/social/identity/signed-out.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ cookies, locals, request }) => {
	const wantsJson = (request.headers.get('accept') ?? '').includes('application/json');
	const user = locals.user;
	if (!user) {
		if (wantsJson) return json({ error: 'AuthRequired', message: 'You are not signed in.' }, { status: 401 });
		redirect(303, '/');
	}
	if (locals.site.kind === 'community' && isOwnDomainHost(locals.host)) {
		const there = `${platformAddressOf(locals.site.community.slug)}/settings`;
		if (wantsJson) return json({ error: 'OwnDomain', message: `Sign out of all devices at ${there}.` }, { status: 403 });
		redirect(303, there, { external: true });
	}
	await deleteAccountSessions(sql, user.id);
	clearCookie(cookies, 'session');
	await endOAuthSession(sql, user.did, (did) => getOAuth().then((oauth) => forgetSession(oauth, did)));
	await signedOut({ did: user.did, sessionId: null });
	if (wantsJson) return json({ ok: true });
	redirect(303, '/');
};
