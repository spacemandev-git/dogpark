/**
 * Who may run a community from the platform's pages: the people holding `manageGroup` in its home
 * group (the community's roles are its home group's), and, while it is still being made and has no
 * home group to ask, the person who made it. Pure, so the rule is tested on its own
 * (`access.test.ts`); `access.server.ts` applies it to a request.
 *
 * The bot role never counts: its permissions are our service account's tool, not anyone's power.
 */

import { permissionsToPowers, POWERS } from '@dogpark/shared';
import type { Community } from '@dogpark/communities';
import type { ServiceIndexReads } from '@dogpark/index';

function strings(json: string): string[] {
	try {
		const value = JSON.parse(json) as unknown;
		return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

/** Whether `did` holds `manageGroup` in `groupDid`, by the index. Mirrors the API's `powersOf`. */
export function managesGroup(index: Pick<ServiceIndexReads, 'getMembership' | 'getRole'>, groupDid: string, did: string): boolean {
	const membership = index.getMembership(groupDid, did);
	if (!membership) return false;
	for (const roleId of strings(membership.roles)) {
		const role = index.getRole(groupDid, roleId);
		if (!role || role.isBot) continue;
		const powers = strings(role.powers).filter((p) => (POWERS as readonly string[]).includes(p));
		if (powers.includes('manageGroup') || permissionsToPowers(strings(role.permissions)).includes('manageGroup')) return true;
	}
	return false;
}

export function mayRun(
	community: Pick<Community, 'status' | 'createdBy' | 'homeGroupDid'>,
	did: string,
	index: Pick<ServiceIndexReads, 'getMembership' | 'getRole'> | null
): boolean {
	if (community.status === 'provisioning') return community.createdBy === did;
	if (!community.homeGroupDid || !index) return false;
	return managesGroup(index, community.homeGroupDid, did);
}
