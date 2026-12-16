/**
 * What a site admin may do to a community (/admin/communities): suspend and restore, change its
 * limits, try provisioning again, and let a person make more communities than everyone may. Each is checked
 * here, done through the communities service, and audited (`admin_audit`, `community.*`).
 *
 * The service writes in its own transaction, so the audit row follows the change rather than
 * sharing its transaction: a change that fails leaves no row, and one that succeeds is written
 * down at once after. A refusal is an `AdminActionError`, written for the admin to read.
 */

import { CommunityError, LIMIT_NAMES, type CommunityService, type LimitName, type Provisioner } from '@dogpark/communities';
import { AdminActionError } from '../admin/actions.ts';
import { recordAudit } from '../core/audit.ts';
import type { Db } from '../db/client.ts';

export interface CommunityAdminDeps {
	db: Db;
	service: CommunityService;
	provisioner: Pick<Provisioner, 'advance' | 'publishRecord'>;
}

const MAX_REASON = 500;

function reasonOf(raw: string, required: boolean): string | null {
	const text = (raw ?? '').trim().replace(/\s+/g, ' ');
	if (!text) {
		if (required) throw new AdminActionError('invalid', 'Give a reason. It is kept in the audit log.');
		return null;
	}
	if (text.length > MAX_REASON) throw new AdminActionError('invalid', `Keep the reason under ${MAX_REASON} characters.`);
	return text;
}

function find(deps: CommunityAdminDeps, id: string) {
	const c = deps.service.byId(id);
	if (!c) throw new AdminActionError('not_found', 'That community does not exist.');
	return c;
}

/** The communities service's refusals, in words for the admin page. */
function refused(err: unknown): never {
	if (err instanceof CommunityError) throw new AdminActionError(err.code === 'not-found' ? 'not_found' : 'invalid', err.message);
	throw err;
}

async function audit(deps: CommunityAdminDeps, actorId: string, action: string, detail: Record<string, unknown>) {
	await recordAudit(deps.db, { actorId, action, detail });
}

/** Republishing never blocks an admin action; a failure is logged and the next change tries again. */
async function republish(deps: CommunityAdminDeps, id: string) {
	await deps.provisioner.publishRecord(id).catch((error: unknown) =>
		console.error('communities: publishing the record failed', { communityId: id, error: error instanceof Error ? error.message : 'error' })
	);
}

export async function suspendCommunity(deps: CommunityAdminDeps, input: { actorId: string; communityId: string; reason: string }) {
	const c = find(deps, input.communityId);
	const reason = reasonOf(input.reason, true);
	if (c.status === 'suspended') throw new AdminActionError('no_change', 'That community is already suspended.');
	await deps.service.suspend(c.id).catch(refused);
	await audit(deps, input.actorId, 'community.suspend', { communityId: c.id, slug: c.slug, reason });
	// A suspended community publishes nothing (`communityRecord` answers null).
	await republish(deps, c.id);
}

export async function restoreCommunity(deps: CommunityAdminDeps, input: { actorId: string; communityId: string; reason: string }) {
	const c = find(deps, input.communityId);
	const reason = reasonOf(input.reason, false);
	if (c.status !== 'suspended') throw new AdminActionError('no_change', 'That community is not suspended.');
	const after = await deps.service.restore(c.id).catch(refused);
	await audit(deps, input.actorId, 'community.restore', { communityId: c.id, slug: c.slug, reason });
	await republish(deps, c.id);
	return after;
}

/**
 * Limits typed into the admin form: empty leaves everyone's limit, `none` is no limit, a whole
 * number replaces it. Storage and upload sizes are typed in megabytes.
 */
export function overridesFromForm(values: Partial<Record<LimitName, string>>): Partial<Record<LimitName, number | null>> {
	const out: Partial<Record<LimitName, number | null>> = {};
	for (const name of LIMIT_NAMES) {
		const text = (values[name] ?? '').trim().toLowerCase().replace(/[\s,_]/g, '');
		if (text === '') continue;
		if (text === 'none') {
			out[name] = null;
			continue;
		}
		if (!/^\d{1,12}$/.test(text)) throw new AdminActionError('invalid', `${name}: a whole number, "none", or leave it empty.`);
		const n = Number(text);
		out[name] = name === 'storageBytes' || name === 'uploadBytes' ? n * 1024 * 1024 : n;
	}
	return out;
}

export async function setCommunityLimits(
	deps: CommunityAdminDeps,
	input: { actorId: string; communityId: string; values: Partial<Record<LimitName, string>>; reason: string }
) {
	const c = find(deps, input.communityId);
	const reason = reasonOf(input.reason, true);
	const overrides = overridesFromForm(input.values);
	await deps.service.setLimitOverrides(c.id, overrides).catch(refused);
	await audit(deps, input.actorId, 'community.limits', { communityId: c.id, slug: c.slug, overrides, reason });
}

/** "Try again": runs the provisioner now and says how it went. */
export async function retryProvisioning(deps: CommunityAdminDeps, input: { actorId: string; communityId: string }): Promise<string> {
	const c = find(deps, input.communityId);
	if (c.status !== 'provisioning') throw new AdminActionError('no_change', 'That community is not being made.');
	const result = await deps.provisioner.advance(c.id).catch(refused);
	await audit(deps, input.actorId, 'community.provision', { communityId: c.id, slug: c.slug, result: result.state });
	switch (result.state) {
		case 'active':
			return 'Done. The community is open.';
		case 'busy':
			return 'It is being tried right now. Look again in a minute.';
		case 'suspended':
			return 'It is suspended. Restore it first.';
		case 'failed':
			throw new AdminActionError('invalid', `It failed again at "${result.step}": ${result.message}`);
	}
}

/**
 * Lets a community's runners say yes to requests for an account from countries sign-up is not
 * open to, or stops them. Off for every community until a site admin switches it on; its waiting
 * requests follow the switch (`waitingRequests`).
 */
export async function setCommunityApprovals(deps: CommunityAdminDeps, input: { actorId: string; communityId: string; on: boolean; reason: string }) {
	const c = find(deps, input.communityId);
	const reason = reasonOf(input.reason, input.on);
	const before = deps.service.core.row(c.id)?.approvesSignups ?? false;
	if (before === input.on) throw new AdminActionError('no_change', input.on ? 'Its runners can already approve requests.' : 'Its runners already cannot approve requests.');
	await deps.service.setApprovesSignups(c.id, input.on).catch(refused);
	await audit(deps, input.actorId, 'community.approvals', { communityId: c.id, slug: c.slug, on: input.on, reason });
}

/** Lets one person make `extra` more communities than everyone may. Taking some back deletes nothing. */
export async function setCommunityAllowance(deps: CommunityAdminDeps, input: { actorId: string; did: string; extra: number; reason: string }) {
	const did = input.did.trim();
	if (!/^did:[a-z]+:[a-zA-Z0-9._:%-]{1,200}$/.test(did)) throw new AdminActionError('invalid', 'That is not a DID.');
	if (!Number.isSafeInteger(input.extra) || input.extra < 0 || input.extra > 1000) {
		throw new AdminActionError('invalid', 'Give a whole number from 0 to 1000.');
	}
	const reason = reasonOf(input.reason, true);
	const before = await deps.service.allowanceOf(did);
	if (before.extra === input.extra) throw new AdminActionError('no_change', `They may already make ${before.total}.`);
	await deps.service.setAllowance(did, input.extra).catch(refused);
	await audit(deps, input.actorId, 'community.allowance', { did, from: before.extra, to: input.extra, reason });
}
