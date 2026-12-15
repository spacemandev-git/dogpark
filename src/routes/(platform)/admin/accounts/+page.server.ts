/** /admin/accounts: find an account by name, handle, email or DID. */

import { findAccounts, PAGE_SIZE } from '#lib/server/admin/queries.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const params = event.url.searchParams;
	const q = (params.get('q') ?? '').slice(0, 200);
	const suspended = params.get('suspended') === '1';
	const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1);
	const { rows, total } = await findAccounts(sql, { q, suspended, page });
	return { q, suspended, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), total, rows };
};
