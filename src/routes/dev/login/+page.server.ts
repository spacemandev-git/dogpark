/**
 * Development sign-in: become any account without a PDS, on any host. It runs the real
 * `completeSignIn`, so site admins by email and suspensions behave as they do in production. On
 * the platform, a sign-in a community asked for is handed back to it the real way (a code). It
 * accepts the terms for whoever it signs in, unless asked not to (`terms=ask`). The
 * route does not exist unless this is a dev server started with DEV_AUTH=1.
 */

import { createHash } from 'node:crypto';
import { error, fail, redirect } from '@sveltejs/kit';
import { DEV_ISSUER, devAuthEnabled, signInPolicy } from '#lib/server/config.ts';
import { SuspendedError } from '#lib/server/core/sessions.ts';
import { completeSignIn, normalizeEmail } from '#lib/server/core/signin.ts';
import { sql } from '#lib/server/db/index.ts';
import { safeReturnTo } from '#lib/server/guards.ts';
import { handOff, handoffTarget, startSession } from '#lib/server/signing-in.ts';
import { operator } from '#lib/server/operator.ts';
import { acceptTerms } from '#lib/server/terms.ts';
import { countSignUp } from '#lib/server/platform/signups.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	if (!devAuthEnabled) error(404, 'Not found');
	const people = await sql<{ email: string; name: string; handle: string | null }[]>`
		SELECT email, name, handle FROM accounts WHERE email IS NOT NULL AND NOT is_suspended ORDER BY name LIMIT 8
	`;
	return {
		returnTo: safeReturnTo(url.searchParams.get('returnTo')),
		host: url.searchParams.get('host') ?? '',
		bind: url.searchParams.get('bind') ?? '',
		siteName: locals.site.kind === 'community' ? locals.site.community.name : 'Dog Park',
		people
	};
};

export const actions: Actions = {
	default: async (event) => {
		if (!devAuthEnabled) error(404, 'Not found');
		const form = await event.request.formData();
		const email = normalizeEmail(String(form.get('email') ?? ''));
		if (!email) return fail(400, { message: 'Enter an email address.' });

		const local = email.split('@')[0]!.replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'dev';
		const handle = String(form.get('handle') ?? '').trim().toLowerCase() || `${local}.pack.dogpark.test`;
		const did = `did:plc:dev${createHash('sha256').update(email).digest('hex').slice(0, 21)}`;

		const result = await completeSignIn(
			sql,
			{ did, handle, pdsUrl: DEV_ISSUER, issuer: DEV_ISSUER, email, emailConfirmed: form.get('confirmed') === 'on' },
			{ ...signInPolicy, trustedEmailIssuers: [...signInPolicy.trustedEmailIssuers, DEV_ISSUER] }
		);
		try {
			await startSession(event, result.account);
		} catch (err) {
			if (err instanceof SuspendedError) return fail(403, { message: err.message });
			throw err;
		}

		const account = result.account;
		if (operator && form.get('terms') !== 'ask') {
			await acceptTerms(sql, account.id, operator.terms);
			account.termsVersion = operator.terms;
		}
		const returnTo = safeReturnTo(String(form.get('returnTo') ?? ''));
		const target = event.locals.site.kind === 'platform' ? handoffTarget(form.get('host'), form.get('bind')) : null;
		if (target && result.created) countSignUp(target.host);
		// `returnTo` is a path (safeReturnTo), so only the hand-off URL leaves this origin.
		if (target) redirect(303, await handOff(account, target, returnTo), { external: true });
		redirect(303, returnTo);
	}
};
