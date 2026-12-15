/** /admin/audit: every admin action, newest first. */

import { listAudit, PAGE_SIZE } from '#lib/server/admin/queries.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const page = Math.max(1, Number.parseInt(event.url.searchParams.get('page') ?? '1', 10) || 1);
	// One more than a page, to know whether there is a next one without counting.
	const rows = await listAudit(sql, { page, limit: PAGE_SIZE + 1 });
	return { page, rows: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE };
};
