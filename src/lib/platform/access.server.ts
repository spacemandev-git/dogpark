/**
 * The check at the top of every load, action and endpoint under /manage/[slug]: the community, and
 * the signed-in person, who must be allowed to run it (`access.ts` says who is). Anyone else gets a
 * 404, the same as for a slug that names nothing, so a community still being made does not show.
 */

import { error } from '@sveltejs/kit';
import type { Community } from '@dogpark/communities';
import type { ServiceIndexReads } from '@dogpark/index';
import { socialEnabled } from '#lib/server/config.ts';
import type { SessionUser } from '#lib/server/core/types.ts';
import { requirePlatform, requireUser } from '#lib/server/guards.ts';
import { communities } from '#lib/server/site.ts';
import { mayRun } from './access.ts';

type Event = Parameters<typeof requireUser>[0] & { params: { slug?: string } };

async function socialIndex(): Promise<ServiceIndexReads> {
	if (!socialEnabled) error(503, 'Groups are switched off on this server, so nobody can be checked as running a community.');
	try {
		const { socialRuntime } = await import('#lib/server/social/runtime.ts');
		return (await socialRuntime()).index;
	} catch {
		error(503, 'We cannot check who runs this community right now. Try again in a minute.');
	}
}

export async function requireRunner(event: Event): Promise<{ user: SessionUser; community: Community }> {
	requirePlatform(event);
	const user = requireUser(event);
	const community = communities().bySlug(String(event.params.slug ?? '').toLowerCase());
	if (!community) error(404, 'Not found');
	const index = community.status === 'provisioning' ? null : await socialIndex();
	if (!mayRun(community, user.did, index)) error(404, 'Not found');
	return { user, community };
}

/**
 * `requireRunner` for anything that changes the community. While a site admin has it suspended,
 * its runners can look but not change it, add domains or delete it: `restore` must find it as it was.
 */
export async function requireRunnerToChange(event: Event): Promise<{ user: SessionUser; community: Community }> {
	const found = await requireRunner(event);
	if (found.community.status === 'suspended') error(403, 'This community is suspended, so nothing about it can be changed. Write to the people who run this site to ask why.');
	return found;
}
