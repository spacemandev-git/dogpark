/**
 * /admin/communities/<id>: one community's usage and limits, its domains, how its making
 * went (with "try again"), its history, and what a site admin may do to it. Each action is checked
 * and audited in `#lib/server/platform/admin.ts`.
 */

import { error } from '@sveltejs/kit';
import { certificateMessage, LIMIT_NAMES, limitsFor } from '@dogpark/communities';
import type { LimitName } from '@dogpark/communities';
import type { AuditRow } from '#lib/server/admin/queries.ts';
import { field, runAction } from '#lib/server/admin/form.ts';
import { selfHosted } from '#lib/server/config.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import {
	restoreCommunity,
	retryProvisioning,
	setCommunityApprovals,
	setCommunityLimits,
	suspendCommunity,
	type CommunityAdminDeps
} from '#lib/server/platform/admin.ts';
import { loadCommunityReport } from '#lib/server/platform/dashboard.ts';
import { domainsEnabled, provisioner } from '#lib/server/platform/index.ts';
import { approvalsOn } from '#lib/server/signup/index.ts';
import { communities } from '#lib/server/site.ts';
import type { Actions, PageServerLoad } from './$types';

const deps = (): CommunityAdminDeps => ({ db: sql, service: communities(), provisioner: provisioner() });

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const service = communities();
	const community = service.byId(event.params.id);
	const row = service.core.row(event.params.id);
	if (!community || !row) error(404, 'Not found');

	const [usage, warnings, maker, history, allowance, report] = await Promise.all([
		service.limits.usage(community.id),
		service.limits.warnings(community.id),
		sql<{ id: string; name: string; handle: string | null }[]>`SELECT id, name, handle FROM accounts WHERE did = ${community.createdBy}`.then((r) => r[0] ?? null),
		sql<AuditRow[]>`
			SELECT l.id, l.action, l.detail, l.created_at, l.actor_id, a.name AS actor_name,
				l.target_account_id, NULL AS target_name, NULL AS target_handle
			FROM admin_audit l LEFT JOIN accounts a ON a.id = l.actor_id
			WHERE l.action LIKE 'community.%' AND l.detail->>'communityId' = ${community.id}
			ORDER BY l.created_at DESC, l.id LIMIT 50
		`,
		service.allowanceOf(community.createdBy),
		loadCommunityReport(sql, { community: { id: community.id, name: community.name, limits: service.limits.of(community.id) }, selfHosted })
	]);
	const effective = service.limits.of(community.id);
	const everyone = limitsFor({}, selfHosted);
	return {
		community,
		provision: { step: row.provisionStep, error: row.provisionError },
		usage,
		warnings,
		limits: LIMIT_NAMES.map((name) => ({
			name,
			effective: effective[name],
			everyone: everyone[name],
			override: name in row.limitOverrides ? (row.limitOverrides[name] ?? null) : undefined,
			used: name === 'members' ? usage.members : name === 'groups' ? usage.groups : name === 'storageBytes' ? usage.storageBytes : null
		})),
		domains: service.core.domains(community.id).map((d) => ({
			id: d.id,
			host: d.host,
			status: d.status,
			isPrimary: d.isPrimary,
			certStatus: d.certStatus,
			certMessage: certificateMessage(d.certStatus),
			certDetail: d.certDetail,
			handlesReady: d.handlesReady,
			wildcardRequested: d.wildcardRequested,
			misses: d.misses,
			lastCheckedAt: d.lastCheckedAt
		})),
		domainsEnabled: domainsEnabled(),
		approvalsOn,
		approvesSignups: row.approvesSignups,
		maker,
		allowance,
		history,
		report
	};
};

export const actions: Actions = {
	suspend: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		return runAction('suspend', async () => {
			await suspendCommunity(deps(), { actorId: admin.id, communityId: event.params.id, reason: field(form, 'reason') });
			return 'Suspended. Its app shows a notice and its API refuses; nothing is deleted.';
		});
	},

	restore: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		return runAction('restore', async () => {
			const after = await restoreCommunity(deps(), { actorId: admin.id, communityId: event.params.id, reason: field(form, 'reason') });
			return after.status === 'active' ? 'Restored. It is open again.' : 'Restored. It goes on being made.';
		});
	},

	limits: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		const values = Object.fromEntries(LIMIT_NAMES.map((name) => [name, field(form, name)])) as Partial<Record<LimitName, string>>;
		return runAction(
			'limits',
			async () => {
				await setCommunityLimits(deps(), { actorId: admin.id, communityId: event.params.id, values, reason: field(form, 'reason') });
				return 'Limits saved.';
			},
			{ ...values, reason: field(form, 'reason') } as Record<string, string>
		);
	},

	approvals: async (event) => {
		const admin = requireSiteAdmin(event);
		const form = await event.request.formData();
		const on = field(form, 'on') === 'on';
		return runAction('approvals', async () => {
			await setCommunityApprovals(deps(), { actorId: admin.id, communityId: event.params.id, on, reason: field(form, 'reason') });
			return on ? 'Its admins can now approve requests. Those waiting moved to their list.' : 'Its admins can no longer approve requests. Those waiting are on your list.';
		});
	},

	retry: async (event) => {
		const admin = requireSiteAdmin(event);
		return runAction('retry', () => retryProvisioning(deps(), { actorId: admin.id, communityId: event.params.id }));
	}
};
