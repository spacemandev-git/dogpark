/**
 * /admin/communities: find a community by name, address, host or maker, see how many custom
 * domain certificates the operator pays for, and let a person make more communities than everyone
 * may. Every community is listed, private and suspended ones included.
 */

import { field, runAction, wholeNumber } from '#lib/server/admin/form.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import { COMMUNITIES_PER_PERSON } from '@dogpark/communities';
import { setCommunityAllowance } from '#lib/server/platform/admin.ts';
import { certificateCounts, domainsEnabled, provisioner } from '#lib/server/platform/index.ts';
import { communities } from '#lib/server/site.ts';
import type { Actions, PageServerLoad } from './$types';

const PAGE_SIZE = 50;
const STATUSES = ['provisioning', 'active', 'suspended'] as const;

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const params = event.url.searchParams;
	const q = (params.get('q') ?? '').trim().toLowerCase().slice(0, 200);
	const statusParam = params.get('status') ?? '';
	const status = (STATUSES as readonly string[]).includes(statusParam) ? statusParam : '';
	const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1);

	const all = communities()
		.all()
		.filter((c) => !status || c.status === status)
		.filter((c) => !q || c.slug.includes(q) || c.name.toLowerCase().includes(q) || c.hosts.some((h) => h.includes(q)) || c.createdBy === q || c.homeGroupDid === q)
		.sort((a, b) => b.createdAt - a.createdAt);
	const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
	const shown = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
	const makers = shown.length
		? await sql<{ did: string; id: string; name: string; handle: string | null }[]>`
			SELECT did, id, name, handle FROM accounts WHERE did = ANY(${[...new Set(shown.map((c) => c.createdBy))]})
		`
		: [];
	const byDid = new Map(makers.map((m) => [m.did, m]));
	return {
		q,
		status,
		page,
		pages,
		total: all.length,
		perPerson: COMMUNITIES_PER_PERSON,
		domainsEnabled: domainsEnabled(),
		certificates: certificateCounts(),
		rows: shown.map((c) => ({
			id: c.id,
			name: c.name,
			slug: c.slug,
			status: c.status,
			listed: c.listed,
			primaryHost: c.primaryHost,
			createdAt: c.createdAt,
			maker: byDid.get(c.createdBy) ?? { did: c.createdBy, id: null, name: '', handle: null }
		}))
	};
};

export const actions: Actions = {
	allowance: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		const did = field(form, 'did');
		const extra = wholeNumber(form, 'extra');
		return runAction(
			'allowance',
			async () => {
				await setCommunityAllowance({ db: sql, service: communities(), provisioner: provisioner() }, { actorId: admin.id, did, extra, reason: field(form, 'reason') });
				return `${did} may now make ${COMMUNITIES_PER_PERSON + extra} communities.`;
			},
			{ did, extra: field(form, 'extra'), reason: field(form, 'reason') }
		);
	}
};
