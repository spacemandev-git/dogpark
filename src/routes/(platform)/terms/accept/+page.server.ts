/**
 * Agreeing to the terms, for someone who is signed in and has not yet: a first sign-in with an
 * account made elsewhere, or the first one after the terms changed. `handOff` and `requireUser`
 * send people here (`#lib/server/terms.ts`) with where they were going, and this sends them on.
 */

import { error, fail, redirect } from '@sveltejs/kit';
import { sql } from '#lib/server/db/index.ts';
import { requirePlatform, requireUser, safeReturnTo } from '#lib/server/guards.ts';
import { operator } from '#lib/server/operator.ts';
import { handOff, handoffTarget } from '#lib/server/signing-in.ts';
import { acceptTerms, isCurrentTerms, needsTerms } from '#lib/server/terms.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => {
	requirePlatform(event);
	if (!operator) error(404, 'Not found');
	const user = requireUser(event);
	const params = event.url.searchParams;
	const returnTo = safeReturnTo(params.get('returnTo'));
	const community = handoffTarget(params.get('host'), params.get('bind'));
	if (!needsTerms(user)) {
		// A page opened by hand or with the back button. A community is entered from /login's
		// button, never by opening a link (see /login).
		if (!community) redirect(303, returnTo);
		redirect(303, `/login?${new URLSearchParams({ host: community.host, bind: community.binding, returnTo })}`);
	}
	return { operator, returnTo, community, changed: user.termsVersion !== null, signedInAs: user.handle ?? user.name };
};

export const actions: Actions = {
	default: async (event) => {
		requirePlatform(event);
		if (!operator) error(404, 'Not found');
		const user = requireUser(event);
		const form = await event.request.formData();
		if (form.get('agree') !== 'on') return fail(400, { message: 'Check the box to go on.' });
		const version = form.get('version');
		if (!isCurrentTerms(version)) return fail(409, { message: 'The terms changed while this page was open. Read them again, then go on.' });

		await acceptTerms(sql, user.id, version);
		const returnTo = safeReturnTo(String(form.get('returnTo') ?? ''));
		const target = handoffTarget(form.get('host'), form.get('bind'));
		if (target) redirect(303, await handOff({ id: user.id, termsVersion: version }, target, returnTo), { external: true });
		redirect(303, returnTo);
	}
};
