/**
 * Where a person's PDS sends them back after they allowed one handle change. The callback must be
 * theirs (`finishHandleAuthorization`: this platform session, this DID, and the DID the tokens
 * were issued for); then the change runs in its safe order (`handles/change.ts`), the one-off
 * session is revoked, and /account shows what happened.
 */

import { error, redirect } from '@sveltejs/kit';
import { requireUser } from '#lib/server/guards.ts';
import { changeHandle, type ChangeResult } from '#lib/server/handles/change.ts';
import { changeDeps } from '#lib/server/handles/index.ts';
import {
	finishHandleAuthorization,
	getHandleOAuth,
	HandleAuthError,
	pdsThrough,
	revokeQuietly
} from '#lib/server/handles/authorize.ts';
import { flash } from '#lib/server/handles/view.ts';
import type { RequestHandler } from './$types';

const MESSAGES: Record<HandleAuthError['code'], string> = {
	expired: 'That took too long, or the link was used already. Nothing was changed. Start again.',
	'not-yours': 'That approval was not for this account. Nothing was changed.',
	cancelled: 'You did not allow the change, so nothing was changed.',
	failed: 'Your account server did not finish the approval. Nothing was changed. Try again in a minute.'
};

export const GET: RequestHandler = async (event) => {
	if (event.locals.site.kind !== 'platform') error(404, 'Not found');
	const user = requireUser(event);
	const oauth = await getHandleOAuth();
	let result: ChangeResult;
	try {
		const { state, session } = await finishHandleAuthorization(oauth, event.url.searchParams, user);
		try {
			// `needs-permission` here: unchecked on the consent screen, or a server that grants less
			// than it was asked. The name is kept, and they finish in their server's own settings.
			result = await changeHandle(changeDeps(), user.did, state.target, pdsThrough(session));
		} finally {
			await revokeQuietly(oauth, session.did);
		}
	} catch (err) {
		if (!(err instanceof HandleAuthError)) throw err;
		result = { ok: false, problem: 'unreachable', message: MESSAGES[err.code] };
	}
	flash(user.sessionId, result);
	redirect(303, '/account#handle');
};
