/**
 * /start: starting a community. Signed in only (sign-in comes back here, with any `?slug=` the
 * front page's address box sent). The action makes the community and goes to /manage/<slug>, which
 * runs the provisioner and shows its progress. On a self-hosted install only its site admins may,
 * unless its operator opened it (`SELF_HOSTED_OPEN_START`).
 */

import { error, fail, redirect } from '@sveltejs/kit';
import { CommunityError } from '@dogpark/communities';
import { ACCENTS, slugMessage, suggestSlug } from '#lib/platform/start.ts';
import { anyoneMayStart, platformHost, selfHosted } from '#lib/server/config.ts';
import type { SessionUser } from '#lib/server/core/types.ts';
import { requirePlatform, requireUser } from '#lib/server/guards.ts';
import { askWhom } from '#lib/server/operator.ts';
import { communities } from '#lib/server/site.ts';
import type { Actions, PageServerLoad } from './$types';

type Field = 'name' | 'slug' | 'description' | 'accent' | 'form';

function requireMayStart(user: SessionUser) {
	if (!anyoneMayStart && !user.isSiteAdmin) error(403, 'On this server, only the people who run it start communities.');
}

export const load: PageServerLoad = async (event) => {
	requirePlatform(event);
	const user = requireUser(event);
	requireMayStart(user);
	const { made, total } = await communities().allowanceOf(user.did);
	const uncapped = selfHosted && user.isSiteAdmin;
	const slug = suggestSlug(event.url.searchParams.get('slug') ?? '');
	return {
		platformHost,
		accents: ACCENTS,
		prefill: { slug },
		perPerson: total,
		atAllowance: made >= total && !uncapped ? communities().madeBy(user.did).map((c) => c.name) : null
	};
};

export const actions: Actions = {
	default: async (event) => {
		requirePlatform(event);
		const user = requireUser(event);
		requireMayStart(user);
		const form = await event.request.formData();
		const values = {
			name: String(form.get('name') ?? '').trim(),
			slug: String(form.get('slug') ?? '').trim().toLowerCase(),
			description: String(form.get('description') ?? '').trim(),
			accent: String(form.get('accent') === 'custom' ? (form.get('custom') ?? '') : (form.get('accent') ?? '')).toLowerCase(),
			listed: form.get('listed') === 'on'
		};
		const errors: Partial<Record<Field, string>> = {};
		if (!values.name || values.name.length > 60) errors.name = 'Give it a name of up to 60 characters.';
		if (values.description.length > 300) errors.description = 'Keep the description to 300 characters.';
		if (!/^#[0-9a-f]{6}$/.test(values.accent)) errors.accent = 'Pick a color.';
		const available = await communities().slugAvailable(values.slug);
		const slugProblem = slugMessage(values.slug, available);
		if (slugProblem) errors.slug = slugProblem;
		if (Object.keys(errors).length) return fail(400, { values, errors });

		try {
			await communities().create({ ...values, createdBy: user.did, bySiteAdmin: user.isSiteAdmin });
		} catch (err) {
			if (!(err instanceof CommunityError)) throw err;
			if (err.code === 'slug-taken') errors.slug = slugMessage(values.slug, { ok: false, reason: 'taken' })!;
			else if (err.code === 'slug-invalid') errors.slug = slugMessage(values.slug, { ok: false, reason: 'invalid' })!;
			else if (err.code === 'limit') errors.form = `You have started as many communities as one person can. To start another, ${askWhom}.`;
			else if (err.code === 'invalid' && /name/i.test(err.message)) errors.name = 'Give it a name of up to 60 characters.';
			else if (err.code === 'invalid' && /description/i.test(err.message)) errors.description = 'Keep the description to 300 characters.';
			else if (err.code === 'invalid' && /accent/i.test(err.message)) errors.accent = 'Pick a color.';
			else errors.form = 'That did not work. Nothing was made; try again.';
			return fail(400, { values, errors });
		}
		redirect(303, `/manage/${values.slug}`);
	}
};
