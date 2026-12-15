/**
 * /admin/accounts/<id>: one account, its history, and what a site admin may do to it: suspend,
 * restore, sign out everywhere. Each action is audited in its own transaction (`admin/actions.ts`).
 */

import { error } from '@sveltejs/kit';
import { restoreAccount, signOutEverywhere, suspendAccount } from '#lib/server/admin/actions.ts';
import { field, runAction } from '#lib/server/admin/form.ts';
import { accountDetail, listAudit } from '#lib/server/admin/queries.ts';
import { forgetSession } from '#lib/server/atproto/flow.ts';
import { getOAuth } from '#lib/server/atproto/index.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import type { Actions, PageServerLoad } from './$types';

const revokeOAuth = (did: string) => getOAuth().then((oauth) => forgetSession(oauth, did));

export const load: PageServerLoad = async (event) => {
	const admin = requireSiteAdmin(event);
	const detail = await accountDetail(sql, event.params.id);
	if (!detail) error(404, 'Not found');
	const history = await listAudit(sql, { accountId: detail.account.id, limit: 50 });
	return { ...detail, history, isSelf: detail.account.id === admin.id };
};

export const actions: Actions = {
	suspend: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		return runAction('suspend', async () => {
			const { sessionsEnded } = await suspendAccount(sql, { actorId: admin.id, accountId: event.params.id, reason: field(form, 'reason') }, { revokeOAuth });
			return `Suspended. ${sessionsEnded} session(s) ended.`;
		});
	},

	restore: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		return runAction('restore', async () => {
			await restoreAccount(sql, { actorId: admin.id, accountId: event.params.id, reason: field(form, 'reason') });
			return 'Restored. They can sign in again.';
		});
	},

	signOut: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		return runAction('signOut', async () => {
			const count = await signOutEverywhere(sql, { actorId: admin.id, accountId: event.params.id, reason: field(form, 'reason') }, { revokeOAuth });
			return `Signed out everywhere (${count} session(s)).`;
		});
	}
};
