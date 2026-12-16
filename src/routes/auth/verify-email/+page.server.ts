/**
 * Confirming the email of an account on Dog Park's own PDS, without leaving the platform. The PDS
 * emails a code (`com.atproto.server.requestEmailConfirmation`), the person types it here
 * (`confirmEmail`), and the account is read again and run through `completeSignIn`. Both calls go
 * through the account's OAuth session and need the `account:email?action=manage` scope, which only
 * sign-ins at our own PDS ask for.
 *
 * The app sends no mail of its own: the code comes from the PDS (its SMTP settings).
 * Accounts elsewhere (Bluesky, other servers) confirm their email there; this page says so and
 * offers "check again" (/account's `recheck`).
 */

import { error, fail, redirect } from '@sveltejs/kit';
import { PDS_URL } from '$app/env/private';
import { signInPolicy } from '#lib/server/config.ts';
import { BlockedError, completeSignIn, normalizeOrigin } from '#lib/server/core/signin.ts';
import { sql } from '#lib/server/db/index.ts';
import { requirePlatform, requireUser, safeReturnTo } from '#lib/server/guards.ts';
import {
	canManageEmail,
	confirmEmail,
	PdsError,
	readAccount,
	requestEmailConfirmation
} from '#lib/server/atproto/account.ts';
import { describeAccount, restoreSession, SignInError } from '#lib/server/atproto/flow.ts';
import { getOAuth } from '#lib/server/atproto/index.ts';
import { parseEmailCode } from '#lib/server/atproto/input.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

const HERE = '/auth/verify-email';

async function sessionFor(event: Pick<RequestEvent, 'locals' | 'url'>) {
	requirePlatform(event);
	const user = requireUser(event);
	const oauth = await getOAuth();
	try {
		return { user, oauth, session: await restoreSession(oauth, user.did) };
	} catch (err) {
		if (!(err instanceof SignInError)) throw err;
		redirect(303, `/login?error=session-gone&returnTo=${encodeURIComponent(HERE)}`);
	}
}

export const load: PageServerLoad = async (event) => {
	const { session } = await sessionFor(event);
	const [facts, manage, info] = await Promise.all([
		readAccount(session).catch(() => null),
		canManageEmail(session),
		session.getTokenInfo(false)
	]);
	const issuer = normalizeOrigin(info.iss);
	return {
		returnTo: safeReturnTo(event.url.searchParams.get('returnTo'), '/account'),
		email: facts?.email ?? null,
		confirmed: facts?.emailConfirmed ?? false,
		onOurPds: issuer === normalizeOrigin(PDS_URL),
		canManage: manage,
		accountPage: `${normalizeOrigin(PDS_URL)}/account`,
		issuerHost: new URL(issuer).host
	};
};

function pdsFailure(err: unknown, action: 'send' | 'confirm') {
	if (err instanceof PdsError) {
		if (err.status === 429) return fail(429, { action, error: 'rate-limited' });
		if (err.code === 'InvalidToken' || err.code === 'ExpiredToken') return fail(400, { action, error: 'bad-code' });
		if (err.code === 'InvalidEmail') return fail(400, { action, error: 'email-changed' });
		if (err.status === 403 || err.code === 'ScopeMissingError' || err.code === 'InsufficientScope') {
			return fail(403, { action, error: 'no-scope' });
		}
	}
	console.warn('[auth] email confirmation call failed:', err instanceof Error ? `${err.name}: ${err.message}` : err);
	return fail(502, { action, error: 'pds-failed' });
}

export const actions: Actions = {
	send: async (event) => {
		const { session } = await sessionFor(event);
		try {
			await requestEmailConfirmation(session);
		} catch (err) {
			return pdsFailure(err, 'send');
		}
		return { action: 'send' as const, sent: true };
	},

	confirm: async (event) => {
		const { oauth, session } = await sessionFor(event);
		const form = await event.request.formData();
		const code = parseEmailCode(form.get('code'));
		if (!code) return fail(400, { action: 'confirm' as const, error: 'bad-code' });

		const facts = await readAccount(session).catch(() => null);
		if (!facts?.email) return fail(400, { action: 'confirm' as const, error: 'no-email' });
		try {
			await confirmEmail(session, facts.email, code);
		} catch (err) {
			return pdsFailure(err, 'confirm');
		}

		// Read it back rather than assume: completeSignIn decides from what the PDS now says.
		const { identity } = await describeAccount(oauth, session);
		try {
			await completeSignIn(sql, identity, signInPolicy);
		} catch (err) {
			if (err instanceof BlockedError) error(403, err.message);
			throw err;
		}
		redirect(303, safeReturnTo(String(form.get('returnTo') ?? ''), '/account'));
	}
};
