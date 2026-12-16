/**
 * Where the PDS sends the browser back, on the platform only. Checks the sign-in belongs to this
 * browser, exchanges the code, reads the account's email from its PDS, and runs `completeSignIn`.
 * Then the platform session, and either back to where the person was going or, when a community
 * sent them, on to that community's host with a hand-off code. Someone who has not accepted the
 * terms is asked in between.
 *
 * With the social space on, it also records what the sign-in was granted for it, so the person's
 * social access is read afresh.
 *
 * Anything that goes wrong goes back to /login with a reason. A suspended account, and one on the
 * federation block lists, are the cases that render here: a plain page and no session.
 */

import { error, redirect } from '@sveltejs/kit';
import { signInPolicy } from '#lib/server/config.ts';
import { clearCookie, readCookie } from '#lib/server/cookies.ts';
import { SuspendedError } from '#lib/server/core/sessions.ts';
import { BlockedError, completeSignIn } from '#lib/server/core/signin.ts';
import { sql } from '#lib/server/db/index.ts';
import { safeReturnTo } from '#lib/server/guards.ts';
import { finishSignIn, forgetSession, SignInError } from '#lib/server/atproto/flow.ts';
import { getOAuth } from '#lib/server/atproto/index.ts';
import { handOff, handoffTarget, startSession } from '#lib/server/signing-in.ts';
import { acceptPath, acceptTerms, isCurrentTerms, needsTerms } from '#lib/server/terms.ts';
import { countSignUp } from '#lib/server/platform/signups.ts';
import { recordSocialGrant } from '#lib/server/social/identity/access.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	if (event.locals.site.kind !== 'platform') error(404, 'Not found');
	const { url, cookies } = event;
	const oauth = await getOAuth();
	let finished;
	try {
		finished = await finishSignIn(oauth, url.searchParams, readCookie(cookies, 'login'));
	} catch (err) {
		if (!(err instanceof SignInError)) throw err;
		redirect(303, `/login?error=${err.code}`);
	} finally {
		clearCookie(cookies, 'login');
	}

	const returnTo = safeReturnTo(finished.appState.returnTo);
	let result;
	try {
		result = await completeSignIn(sql, finished.identity, signInPolicy);
	} catch (err) {
		if (!(err instanceof BlockedError)) throw err;
		await forgetSession(oauth, finished.identity.did);
		return { blocked: true as const };
	}
	const account = result.account;
	try {
		await startSession(event, account);
	} catch (err) {
		if (!(err instanceof SuspendedError)) throw err;
		// No use keeping tokens for someone who cannot sign in.
		await forgetSession(oauth, finished.identity.did);
		return { suspended: true as const };
	}

	try {
		const granted = await finished.session.getTokenInfo(false);
		await recordSocialGrant(sql, finished.identity.did, finished.appState.social, granted.scope ?? '');
	} catch (err) {
		// The sign-in stands; the social space reads the stored session again on its own.
		console.warn('[auth] could not record what a sign-in granted:', err instanceof Error ? err.message : String(err));
	}

	// Agreed to on /signup, minutes ago: not asked twice, unless the terms changed since.
	const agreed = finished.appState.terms;
	if (isCurrentTerms(agreed)) {
		await acceptTerms(sql, account.id, agreed);
		account.termsVersion = agreed;
	}

	const asked = finished.appState.handoff;
	// Checked again: the community may have gone, or changed hosts, while the person signed in.
	const target = asked ? handoffTarget(asked.host, asked.binding) : null;
	if (target && result.created) countSignUp(target.host);
	if (target) redirect(303, await handOff(account, target, returnTo), { external: true });
	if (asked) redirect(303, '/login?error=unknown-community');

	// A brand-new account on our PDS starts with an unconfirmed email. Offer to confirm it now.
	const confirm = finished.appState.intent === 'new' && !finished.facts.emailConfirmed;
	const next = confirm ? `/auth/verify-email?returnTo=${encodeURIComponent(returnTo)}` : returnTo;
	redirect(303, needsTerms(account) ? acceptPath({ returnTo: next }) : next);
};
