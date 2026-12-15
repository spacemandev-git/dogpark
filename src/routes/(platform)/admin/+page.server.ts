/**
 * /admin: the owner's dashboard. What Dog Park costs this month and is likely to, by month and by
 * community, with usage, recent activity, what needs a look and the latest admin actions.
 * Everything comes from `#lib/server/platform/dashboard.ts`, in a fixed number of queries.
 */

import { listAudit } from '#lib/server/admin/queries.ts';
import { selfHosted } from '#lib/server/config.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import { loadDashboard, tableQuery, type DashboardCommunity } from '#lib/server/platform/dashboard.ts';
import { communities } from '#lib/server/site.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const service = communities();
	const live: DashboardCommunity[] = service.all().map((c) => ({
		id: c.id,
		name: c.name,
		slug: c.slug,
		status: c.status,
		primaryHost: c.primaryHost,
		hosts: c.hosts,
		createdAt: c.createdAt,
		limits: service.limits.of(c.id)
	}));
	const [dashboard, recent] = await Promise.all([
		loadDashboard(sql, { live, selfHosted, query: tableQuery(event.url.searchParams, selfHosted) }),
		listAudit(sql, { limit: 10 })
	]);
	return { dashboard, recent };
};
