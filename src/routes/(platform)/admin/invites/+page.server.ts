/**
 * /admin/invites: invite codes for our PDS, for an install whose PDS is closed to open sign-up.
 * Site admins make codes to hand out and disable ones that should stop working. A 404 unless
 * `PDS_ADMIN_PASSWORD` is set.
 */

import { error } from '@sveltejs/kit';
import { disableInvite, issueInvite, MAX_INVITE_NOTE_LENGTH, MAX_INVITE_USES } from '#lib/server/admin/actions.ts';
import { echo, field, runAction, wholeNumber } from '#lib/server/admin/form.ts';
import { listInvites, type InviteRow } from '#lib/server/admin/invites.ts';
import { PdsAdminError } from '#lib/server/atproto/pds-admin.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import { invitesConfigured, pdsAdmin } from '#lib/server/pds.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	if (!invitesConfigured) error(404, 'Not found');
	let invites: InviteRow[] = [];
	let listError: string | null = null;
	try {
		invites = await listInvites(sql, pdsAdmin);
	} catch (err) {
		if (!(err instanceof PdsAdminError)) throw err;
		listError = err.message;
	}
	return { invites, listError, limits: { maxUses: MAX_INVITE_USES, note: MAX_INVITE_NOTE_LENGTH } };
};

export const actions: Actions = {
	create: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		const uses = field(form, 'uses').trim() === '' ? 1 : wholeNumber(form, 'uses');
		return runAction('create', () => issueInvite(sql, pdsAdmin, { actorId: admin.id, useCount: uses, note: field(form, 'note') }), echo(form, ['uses', 'note']));
	},

	disable: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		return runAction('disable', async () => {
			const code = field(form, 'code');
			await disableInvite(sql, pdsAdmin, { actorId: admin.id, code });
			return `${code.trim()} no longer works.`;
		});
	}
};
