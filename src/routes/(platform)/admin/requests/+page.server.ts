/**
 * /admin/requests: everyone waiting for a yes to their request for an account
 * (`#lib/server/signup/requests.ts`). Those who came to Dog Park itself are the site admins' to
 * answer. A community's are its own admins' to answer, and a site admin can too.
 */

import { error, fail } from '@sveltejs/kit';
import { field } from '#lib/server/admin/form.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import { answerRequest, approvalsOn } from '#lib/server/signup/index.ts';
import { DecisionError, waitingRequests } from '#lib/server/signup/requests.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	if (!approvalsOn) error(404, 'Not found');
	return { requests: await waitingRequests(sql, 'all') };
};

async function answer(actorId: string, form: FormData, approve: boolean) {
	try {
		return { action: 'requests', ok: true, message: await answerRequest({ requestId: field(form, 'request'), approve, actorId, whose: 'all' }) };
	} catch (err) {
		if (err instanceof DecisionError) return fail(400, { action: 'requests', ok: false, message: err.message });
		throw err;
	}
}

export const actions: Actions = {
	approveRequest: async (event) => {
		const admin = requireSiteAdmin(event);
		return answer(admin.id, await event.request.formData(), true);
	},
	declineRequest: async (event) => {
		const admin = requireSiteAdmin(event);
		return answer(admin.id, await event.request.formData(), false);
	}
};
