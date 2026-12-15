/**
 * A community's host swapping the platform's hand-off code for a session of its own
 * (`core/handoff.ts`). A code that is not good here (used, too old, for another host, from another
 * browser) signs nobody in and says so; the person can start again.
 */

import { error, redirect } from '@sveltejs/kit';
import { clearCookie, readCookie } from '#lib/server/cookies.ts';
import { getAccountById } from '#lib/server/core/accounts.ts';
import { redeemHandoff } from '#lib/server/core/handoff.ts';
import { SuspendedError } from '#lib/server/core/sessions.ts';
import { sql } from '#lib/server/db/index.ts';
import { safeReturnTo } from '#lib/server/guards.ts';
import { startSession } from '#lib/server/signing-in.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	if (event.locals.site.kind !== 'community') error(404, 'Not found');
	const redeemed = await redeemHandoff(sql, {
		code: event.url.searchParams.get('code'),
		host: event.locals.host,
		bindingToken: readCookie(event.cookies, 'handoff')
	});
	if (!redeemed.ok) return { problem: redeemed.reason === 'other-browser' ? ('other-browser' as const) : ('expired' as const) };

	clearCookie(event.cookies, 'handoff');
	const account = await getAccountById(sql, redeemed.accountId);
	if (!account) return { problem: 'expired' as const };
	try {
		await startSession(event, account);
	} catch (err) {
		if (err instanceof SuspendedError) return { problem: 'suspended' as const };
		throw err;
	}
	redirect(303, safeReturnTo(redeemed.returnTo, '/home'));
};
