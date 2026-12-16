/**
 * /manage/<slug>: running a community, for the people who run it (`requireRunner`, checked in the
 * load and again in every action, since a layout's or page's load does not run for an action).
 *
 * While the community is being made it shows the provisioner's progress and runs it (`advance`).
 * Once made: people asking for an account from a country sign-up is not open to, details, icon,
 * usage against its limits, custom domain and member handles, and deleting it.
 */

import { error, fail, redirect } from '@sveltejs/kit';
import { certificateMessage, CommunityError, type DnsRecord } from '@dogpark/communities';
import { requireRunner, requireRunnerToChange } from '#lib/platform/access.server.ts';
import { IconError, processIcon } from '#lib/platform/icon.server.ts';
import { communityLimits } from '#lib/platform/limits.server.ts';
import { ACCENTS } from '#lib/platform/start.ts';
import { platformHost } from '#lib/server/config.ts';
import { sql } from '#lib/server/db/index.ts';
import { recordAudit } from '#lib/server/core/audit.ts';
import { askWhom } from '#lib/server/operator.ts';
import { afterCommunityChange, domains, domainsEnabled, provisioner } from '#lib/server/platform/index.ts';
import { answerRequest, approvalsOn } from '#lib/server/signup/index.ts';
import { DecisionError, waitingRequests } from '#lib/server/signup/requests.ts';
import { communities } from '#lib/server/site.ts';
import type { Actions, PageServerLoad } from './$types';

const DOMAIN_PROBLEMS: Record<string, string> = {
	invalid: 'That is not a domain name. Type it like club.example.com, without https://.',
	ip: 'Use a domain name, not an IP address.',
	'single-label': 'Use a full domain name, like club.example.com.',
	ours: 'That domain belongs to Dog Park.'
};

/** The words for a refusal from the communities package, by its stable code. */
function refusal(err: CommunityError): string {
	switch (err.code) {
		case 'domain-invalid':
			return DOMAIN_PROBLEMS[String(err.detail?.problem)] ?? DOMAIN_PROBLEMS.invalid!;
		case 'domain-taken':
			return 'Another community already uses that domain.';
		case 'domain-not-verified':
			return 'Verify the domain first.';
		case 'domains-disabled':
			return 'Custom domains are not available on this server.';
		case 'limit':
			return `This community already has as many domains as it can. Remove one first, or ${askWhom} for more.`;
		default:
			return 'That did not work. Try again.';
	}
}

export const load: PageServerLoad = async (event) => {
	const { user, community } = await requireRunner(event);
	const service = communities();
	const row = service.core.row(community.id)!;
	const base = {
		community: {
			id: community.id,
			slug: community.slug,
			name: community.name,
			description: community.description,
			accent: community.brand.accent,
			iconVersion: community.brand.iconVersion,
			listed: community.listed,
			status: community.status,
			primaryHost: community.primaryHost,
			origin: service.originOf(community.id)
		},
		platformHost,
		viewerIsMaker: community.createdBy === user.did
	};

	if (community.status === 'provisioning') {
		return {
			...base,
			mode: 'provisioning' as const,
			step: row.provisionStep,
			failed: row.provisionError !== ''
		};
	}

	const limits = service.limits.of(community.id);
	const usage = await service.limits.usage(community.id);
	const ds = domainsEnabled() || service.core.domains(community.id).length ? service.core.domains(community.id) : [];
	return {
		...base,
		mode: 'running' as const,
		/** Null where nobody has to ask for an account, or a site admin has not let this community answer. */
		requests: approvalsOn && row.approvesSignups ? await waitingRequests(sql, { communityId: community.id }) : null,
		accents: ACCENTS,
		limits,
		warningRatio: communityLimits().warningRatio,
		usage,
		warnings: await service.limits.warnings(community.id),
		domainsEnabled: domainsEnabled(),
		domains: ds.map((d) => ({
			id: d.id,
			host: d.host,
			status: d.status,
			isPrimary: d.isPrimary,
			certStatus: d.certStatus,
			certMessage: certificateMessage(d.certStatus),
			handlesReady: d.handlesReady,
			handlesOn: d.wildcardRequested,
			records: domains().records(d)
		}))
	};
};

/**
 * Written to the site admins' audit log, which /admin/communities/<id> shows: a domain change can
 * sign people out, and a deletion cannot be undone, so who did it is kept.
 */
async function audit(actorId: string, community: { id: string; slug: string }, action: string, detail: Record<string, unknown> = {}) {
	await recordAudit(sql, { actorId, action: `community.${action}`, detail: { communityId: community.id, slug: community.slug, ...detail } });
}

/** A domain of this community, or a 404: an ID from the form is never trusted to be ours. */
function ownDomain(communityId: string, form: FormData) {
	const id = String(form.get('domain') ?? '');
	const d = communities().core.domains(communityId).find((x) => x.id === id);
	if (!d) error(404, 'Not found');
	return d;
}

async function answer(event: Parameters<Actions[string]>[0], approve: boolean) {
	const { user, community } = await requireRunnerToChange(event);
	// A suspended community takes nobody in: its admins are who it was suspended for.
	if (community.status !== 'active') error(403, 'This community is suspended.');
	const requestId = String((await event.request.formData()).get('request') ?? '');
	try {
		return { action: 'requests' as const, ok: true, message: await answerRequest({ requestId, approve, actorId: user.id, whose: { communityId: community.id } }) };
	} catch (err) {
		if (err instanceof DecisionError) return fail(400, { action: 'requests' as const, ok: false, message: err.message });
		throw err;
	}
}

export const actions: Actions = {
	approveRequest: (event) => answer(event, true),
	declineRequest: (event) => answer(event, false),

	advance: async (event) => {
		const { community } = await requireRunnerToChange(event);
		if (community.status !== 'provisioning') return { action: 'advance' as const, result: { state: 'active' as const } };
		const result = await provisioner().advance(community.id);
		return { action: 'advance' as const, result: result.state === 'failed' ? { state: 'failed' as const, step: result.step } : result };
	},

	details: async (event) => {
		const { community } = await requireRunnerToChange(event);
		const form = await event.request.formData();
		const values = {
			name: String(form.get('name') ?? '').trim(),
			description: String(form.get('description') ?? '').trim(),
			accent: String(form.get('accent') === 'custom' ? (form.get('custom') ?? '') : (form.get('accent') ?? '')).toLowerCase(),
			listed: form.get('listed') === 'on'
		};
		const errors: Partial<Record<'name' | 'description' | 'accent', string>> = {};
		if (!values.name || values.name.length > 60) errors.name = 'Give it a name of up to 60 characters.';
		if (values.description.length > 300) errors.description = 'Keep the description to 300 characters.';
		if (!/^#[0-9a-f]{6}$/.test(values.accent)) errors.accent = 'Pick a color.';
		if (Object.keys(errors).length) return fail(400, { action: 'details' as const, values, errors });
		await communities().updateDetails(community.id, values);
		await afterCommunityChange(community.id);
		return { action: 'details' as const, saved: true };
	},

	icon: async (event) => {
		const { community } = await requireRunnerToChange(event);
		const file = (await event.request.formData()).get('icon');
		if (!(file instanceof File) || file.size === 0) return fail(400, { action: 'icon' as const, error: 'Choose an image to upload.' });
		try {
			await communities().setIcon(community.id, await processIcon(new Uint8Array(await file.arrayBuffer())));
		} catch (err) {
			if (err instanceof IconError) return fail(400, { action: 'icon' as const, error: err.message });
			if (err instanceof CommunityError) return fail(400, { action: 'icon' as const, error: 'That image could not be used. Try another.' });
			throw err;
		}
		await afterCommunityChange(community.id);
		return { action: 'icon' as const, saved: true };
	},

	removeIcon: async (event) => {
		const { community } = await requireRunnerToChange(event);
		await communities().clearIcon(community.id);
		await afterCommunityChange(community.id);
		return { action: 'icon' as const, removed: true };
	},

	addDomain: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const host = String((await event.request.formData()).get('host') ?? '').trim();
		if (!host) return fail(400, { action: 'domain' as const, field: 'host' as const, host, error: 'Type the domain you want to use.' });
		try {
			const { domain } = await domains().add(community.id, host);
			await audit(user.id, community, 'domain.add', { host: domain.host });
		} catch (err) {
			if (err instanceof CommunityError) return fail(400, { action: 'domain' as const, field: 'host' as const, host, error: refusal(err) });
			throw err;
		}
		return { action: 'domain' as const, added: true };
	},

	verifyDomain: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const d = ownDomain(community.id, await event.request.formData());
		let result;
		try {
			result = await domains().verify(d.id);
		} catch (err) {
			if (err instanceof CommunityError) return fail(400, { action: 'domain' as const, domain: d.id, error: refusal(err) });
			throw err;
		}
		if (result.ok) {
			await audit(user.id, community, 'domain.verify', { host: d.host });
			return { action: 'domain' as const, domain: d.id, verified: true };
		}
		const why = {
			'token-missing': `We could not find the TXT record at ${'_dogpark-challenge.' + d.host} yet. New records can take up to an hour to show.`,
			'not-pointing': `The TXT record is there, but ${d.host} does not point at Dog Park yet. Check the ${d.host.split('.').length === 2 ? 'A and AAAA records' : 'CNAME record'}.`,
			'dns-unavailable': 'We could not ask DNS just now. Try again in a minute.'
		}[result.reason];
		return fail(400, { action: 'domain' as const, domain: d.id, error: why });
	},

	refreshCertificate: async (event) => {
		const { community } = await requireRunnerToChange(event);
		const d = ownDomain(community.id, await event.request.formData());
		try {
			await domains().refreshCertificate(d.id);
		} catch (err) {
			if (err instanceof CommunityError) return fail(400, { action: 'domain' as const, domain: d.id, error: refusal(err) });
			throw err;
		}
		return { action: 'domain' as const, domain: d.id, refreshed: true };
	},

	makePrimary: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const d = ownDomain(community.id, await event.request.formData());
		try {
			await domains().makePrimary(d.id);
			await audit(user.id, community, 'domain.primary', { host: d.host });
		} catch (err) {
			if (err instanceof CommunityError) return fail(400, { action: 'domain' as const, domain: d.id, error: refusal(err) });
			throw err;
		}
		return { action: 'domain' as const, domain: d.id, primary: true };
	},

	removeDomain: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const d = ownDomain(community.id, await event.request.formData());
		await domains().remove(d.id);
		await audit(user.id, community, 'domain.remove', { host: d.host });
		return { action: 'domain' as const, removed: d.host };
	},

	setUpHandles: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const d = ownDomain(community.id, await event.request.formData());
		try {
			const r = await domains().setUpHandles(d.id);
			await audit(user.id, community, 'domain.handles', { host: d.host, ready: r.ready });
			return { action: 'handles' as const, domain: d.id, ready: r.ready, records: r.records as DnsRecord[], certMessage: certificateMessage(r.certificate.state) };
		} catch (err) {
			if (err instanceof CommunityError) return fail(400, { action: 'handles' as const, domain: d.id, error: refusal(err) });
			throw err;
		}
	},

	turnOffHandles: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const d = ownDomain(community.id, await event.request.formData());
		await domains().turnOffHandles(d.id);
		await audit(user.id, community, 'domain.handles-off', { host: d.host });
		return { action: 'handles' as const, domain: d.id, off: true };
	},

	delete: async (event) => {
		const { user, community } = await requireRunnerToChange(event);
		const typed = String((await event.request.formData()).get('confirm') ?? '').trim().toLowerCase();
		if (typed !== community.slug) return fail(400, { action: 'delete' as const, error: `Type ${community.slug} to confirm.` });
		const service = communities();
		// Take the public record down while the home group is still ours to write to.
		if (community.listed && community.status === 'active') {
			await service.updateDetails(community.id, { listed: false });
			await afterCommunityChange(community.id);
		}
		for (const d of service.core.domains(community.id)) {
			await domains().remove(d.id);
		}
		await service.remove(community.id);
		await audit(user.id, community, 'delete', { name: community.name });
		redirect(303, `/account?deleted=${encodeURIComponent(community.name)}`);
	}
};
