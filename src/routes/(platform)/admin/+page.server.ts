/** /admin: how many accounts there are, and the latest admin actions. */

import { listAudit, overview } from '#lib/server/admin/queries.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const [counts, recent] = await Promise.all([overview(sql), listAudit(sql, { limit: 10 })]);
	return { counts, recent };
};
