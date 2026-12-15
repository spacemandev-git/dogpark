/**
 * Signing in. On a community's host there is nothing to fill in here: the browser gets a binding
 * token in a host-only cookie and goes to the platform's /login with this host and the token's
 * hash, and comes back through /auth/handoff (CLAUDE.md, "Signing in").
 *
 * On the platform: sign in with an atproto account. This leaves for the person's PDS and comes
 * back to /auth/callback. A new account is made at /signup first, which then posts here with
 * `new=1`, the new handle and the terms the person agreed to there. When a community sent the person here (`host`, `bind`),
 * that rides along, and someone already signed in on the platform is offered "Continue to <name>"
 * instead: one click, a POST from this page, never an automatic redirect, so no other page can
 * sign anyone in to a community behind their back.
 */

import { fail, redirect } from '@sveltejs/kit';
import { PDS_HANDLE_DOMAIN } from '$app/env/private';
import { devAuthEnabled, socialEnabled } from '#lib/server/config.ts';
import { readCookie, setCookie } from '#lib/server/cookies.ts';
import { safeReturnTo } from '#lib/server/guards.ts';
import { bindingToken, hashBinding } from '#lib/server/atproto/binding.ts';
import { SignInError, startSignIn } from '#lib/server/atproto/flow.ts';
import { getOAuth, signInOriginFor } from '#lib/server/atproto/index.ts';
import { parseIdentifier } from '#lib/server/atproto/input.ts';
import { handOff, handoffTarget, sendToPlatform, type HandoffTarget } from '#lib/server/signing-in.ts';
import { isCurrentTerms } from '#lib/server/terms.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

const ERROR_CODES = new Set([
	'invalid-handle',
	'unknown-handle',
	'pds-unreachable',
	'cancelled',
	'expired',
	'other-browser',
	'failed',
	'session-gone',
	'unknown-community'
]);

export const load: PageServerLoad = ({ url, locals, cookies }) => {
	const returnTo = safeReturnTo(url.searchParams.get('returnTo'));

	if (locals.site.kind === 'community') {
		if (locals.user) redirect(303, returnTo);
		sendToPlatform(cookies, locals.host, '/login', returnTo);
	}

	// A loopback (local development) client can only come back to 127.0.0.1, and the sign-in
	// cookie has to be on the same origin as the callback.
	const moveTo = signInOriginFor(url.origin);
	if (moveTo) redirect(307, `${moveTo}${url.pathname}${url.search}`, { external: true });

	const wanted = url.searchParams.has('host');
	const target = wanted ? handoffTarget(url.searchParams.get('host'), url.searchParams.get('bind')) : null;
	const error = wanted && !target ? 'unknown-community' : url.searchParams.get('error');
	return {
		returnTo,
		community: target,
		error: error && ERROR_CODES.has(error) ? error : null,
		devAuth: devAuthEnabled,
		handleDomain: PDS_HANDLE_DOMAIN.replace(/^\./, ''),
		signedInAs: locals.user ? (locals.user.handle ?? locals.user.name) : null
	};
};

/** The hand-off a form carried along, checked again: a form field is the client's word. */
function targetOf(form: FormData): HandoffTarget | null {
	return handoffTarget(form.get('host'), form.get('bind'));
}

async function begin(event: RequestEvent) {
	if (event.locals.site.kind !== 'platform') return fail(404, { error: 'failed', handle: '' });
	const form = await event.request.formData();
	const intent = form.get('new') === '1' ? 'new' : 'signin';
	const returnTo = safeReturnTo(String(form.get('returnTo') ?? ''));
	const rawHandle = String(form.get('handle') ?? '').slice(0, 300);
	const target = targetOf(form);
	const terms = form.get('terms');

	const oauth = await getOAuth();
	const identifier = parseIdentifier(rawHandle, oauth.allowTestHandles);
	if (!identifier) return fail(400, { error: 'invalid-handle', handle: rawHandle });

	const token = bindingToken(readCookie(event.cookies, 'login'));
	let destination: URL;
	try {
		destination = await startSignIn(oauth, {
			intent,
			identifier,
			returnTo,
			bindingHash: hashBinding(token),
			social: socialEnabled,
			...(target ? { handoff: { host: target.host, binding: target.binding } } : {}),
			...(intent === 'new' && isCurrentTerms(terms) ? { terms } : {})
		});
	} catch (err) {
		if (err instanceof SignInError) return fail(err.code === 'unknown-handle' ? 400 : 502, { error: err.code, handle: rawHandle });
		throw err;
	}
	setCookie(event.cookies, 'login', token);
	redirect(303, destination.href, { external: true });
}

export const actions: Actions = {
	signin: begin,
	/** Already signed in on the platform: hand the person to the community that asked. */
	continue: async (event) => {
		const user = event.locals.user;
		const form = await event.request.formData();
		const target = targetOf(form);
		if (event.locals.site.kind !== 'platform' || !user || !target) return fail(400, { error: 'unknown-community', handle: '' });
		redirect(303, await handOff(user, target, safeReturnTo(String(form.get('returnTo') ?? ''))), { external: true });
	}
};
