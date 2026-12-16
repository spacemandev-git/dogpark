/** The admin area's gate: a site admin on the platform, or a 404 for anyone else. */

import { requireSiteAdmin } from '#lib/server/guards.ts';
import { invitesConfigured } from '#lib/server/pds.ts';
import { approvalsOn } from '#lib/server/signup/index.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = (event) => {
	requireSiteAdmin(event);
	return { invitesConfigured, approvalsOn };
};
