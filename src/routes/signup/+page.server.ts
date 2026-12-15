/**
 * Making an account (CLAUDE.md, "Signing in"). Only the platform host has the form; a community's
 * /signup sends the browser there the way its /login does, so the person comes back to that
 * community afterwards. The page itself talks to `/signup/code` and to our PDS; nothing is posted
 * to this route.
 */

import { redirect } from '@sveltejs/kit';
import { signInOriginFor } from '#lib/server/atproto/index.ts';
import { safeReturnTo } from '#lib/server/guards.ts';
import { handoffTarget, sendToPlatform } from '#lib/server/signing-in.ts';
import { handleDomain, pdsUrl, signupMode, turnstileSiteKey } from '#lib/server/signup/index.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url, locals, cookies }) => {
	const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
	if (locals.site.kind === 'community') {
		if (locals.user) redirect(303, returnTo);
		sendToPlatform(cookies, locals.host, '/signup', returnTo);
	}
	// The sign-in that follows has to start on the origin the loopback client returns to.
	const moveTo = signInOriginFor(url.origin);
	if (moveTo) redirect(307, `${moveTo}${url.pathname}${url.search}`, { external: true });

	const wanted = url.searchParams.has('host');
	const community = wanted ? handoffTarget(url.searchParams.get('host'), url.searchParams.get('bind')) : null;
	return {
		mode: signupMode,
		siteKey: signupMode === 'turnstile' ? turnstileSiteKey : '',
		pdsUrl,
		handleDomain: handleDomain.replace(/^\./, ''),
		returnTo,
		community,
		unknownCommunity: wanted && !community,
		signedInAs: locals.user ? (locals.user.handle ?? locals.user.name) : null
	};
};
