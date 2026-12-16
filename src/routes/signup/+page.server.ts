/**
 * Making an account (CLAUDE.md, "Signing in"). Only the platform host has the form; a community's
 * /signup sends the browser there the way its /login does, so the person comes back to that
 * community afterwards. The page talks to `/signup/code` and to our PDS itself. What is posted
 * here is only a request for an account (`ask`), from someone whose country sign-up is not open
 * to; their link (`?request=`) then shows the answer and, when it is yes, the form.
 */

import { fail, redirect } from '@sveltejs/kit';
import { countryName } from '#lib/platform/countries.ts';
import { signInOriginFor } from '#lib/server/atproto/index.ts';
import { sql } from '#lib/server/db/index.ts';
import { field } from '#lib/server/admin/form.ts';
import { requirePlatform, safeReturnTo } from '#lib/server/guards.ts';
import { mailConfigured } from '#lib/server/mail.ts';
import { handoffTarget, sendToPlatform } from '#lib/server/signing-in.ts';
import { askForAccount, countryOf, handleDomain, needsApproval, pdsUrl, requestLink, signupMode, turnstileSiteKey } from '#lib/server/signup/index.ts';
import { MAX_NAME, MAX_NOTE, requestByToken, type AskRefusal } from '#lib/server/signup/requests.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals, cookies, getClientAddress, setHeaders }) => {
	const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
	const token = url.searchParams.get('request');
	if (locals.site.kind === 'community') {
		if (locals.user) redirect(303, returnTo);
		sendToPlatform(cookies, locals.host, '/signup', returnTo, token ? { request: token } : {});
	}
	// The sign-in that follows has to start on the origin the loopback client returns to.
	const moveTo = signInOriginFor(url.origin);
	if (moveTo) redirect(307, `${moveTo}${url.pathname}${url.search}`, { external: true });

	// What it shows depends on where the person is, and an answered request carries their code.
	setHeaders({ 'cache-control': 'private, no-store' });

	const wanted = url.searchParams.has('host');
	const community = wanted ? handoffTarget(url.searchParams.get('host'), url.searchParams.get('bind')) : null;
	const request = await requestByToken(sql, token);
	const address = getClientAddress();
	const country = countryOf(address);
	const mode = request?.status ?? (needsApproval(address) ? ('ask' as const) : signupMode);
	return {
		mode,
		siteKey: mode === 'turnstile' || mode === 'ask' ? turnstileSiteKey : '',
		pdsUrl,
		handleDomain: handleDomain.replace(/^\./, ''),
		returnTo,
		community,
		unknownCommunity: wanted && !community,
		signedInAs: locals.user ? (locals.user.handle ?? locals.user.name) : null,
		/** The code a yes came with: the form uses it in place of the check that a person is there. */
		approvedCode: request?.code ?? null,
		requestLink: request && token ? requestLink(token, request.communityId) : null,
		/** The link was for a request we no longer have. */
		requestGone: token !== null && !request,
		ask: mode === 'ask' ? { country: country && countryName(country), limits: { name: MAX_NAME, note: MAX_NOTE } } : null,
		mail: mailConfigured
	};
};

const REFUSALS: Partial<Record<AskRefusal, string>> = {
	terms: 'Check the box to agree to the terms, then ask again.',
	'too-many': 'Too many tries from here. Wait ten minutes and try again.',
	'full-today': 'As many people have asked today as they can answer. Try again tomorrow.'
};

export const actions: Actions = {
	ask: async (event) => {
		requirePlatform(event);
		const { url, request, getClientAddress } = event;
		const address = getClientAddress();
		// Sign-up is open to them after all (the address changed): the page has the ordinary form.
		if (!needsApproval(address)) redirect(303, `/signup${url.search.replace(/^\?\/ask&?/, '?')}`);
		const form = await request.formData();
		const community = handoffTarget(url.searchParams.get('host'), url.searchParams.get('bind'));
		const values = { name: field(form, 'name'), email: field(form, 'email'), note: field(form, 'note') };
		const result = await askForAccount({ ...values, token: field(form, 'token'), terms: field(form, 'terms') || null }, address, community);
		if (!result.ok) {
			if ('fields' in result) return fail(400, { fields: result.fields, values });
			return fail(400, { error: REFUSALS[result.reason] ?? 'The check that you are a person did not pass. Do it again, then press Ask for an account.', values });
		}
		redirect(
			303,
			`/signup?${new URLSearchParams({
				request: result.token,
				returnTo: safeReturnTo(url.searchParams.get('returnTo')),
				...(community ? { host: community.host, bind: community.binding } : {})
			})}`
		);
	}
};
