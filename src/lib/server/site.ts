/**
 * This deployment's communities, loaded from the database once, and the one place a request's
 * `Host` is resolved (`hooks.server.ts` calls `siteOf`; nothing else reads the host).
 *
 * `hooks.server.ts` waits for `communitiesReady()` before anything else runs, so every page,
 * endpoint and the social runtime can read `communities()` synchronously.
 */

import { createCommunities, type CommunityService } from '@dogpark/communities';
import { clientModeFor } from './atproto/metadata.ts';
import { resolveSite, type Resolved } from './communities.ts';
import { defaultPlan, platformHost, platformUrl } from './config.ts';
import { sql } from './db/index.ts';

let loaded: CommunityService | undefined;
let loading: Promise<CommunityService> | undefined;

/** Loads the communities on first use. A failure (Postgres unreachable) is not kept: the next request tries again. */
export function communitiesReady(): Promise<CommunityService> {
	loading ??= createCommunities({
		db: sql,
		platformHost,
		platformOrigin: platformUrl.origin,
		defaultPlan,
		log: (line, fields) => console.info(line, fields ?? '')
	}).then(
		(service) => (loaded = service),
		(error: unknown) => {
			loading = undefined;
			throw error;
		}
	);
	return loading;
}

export function communities(): CommunityService {
	if (!loaded) throw new Error('The communities are not loaded yet: await communitiesReady() first.');
	return loaded;
}

const loopback = (() => {
	try {
		return clientModeFor(platformUrl.origin) === 'loopback';
	} catch {
		return false;
	}
})();

export function siteOf(hostHeader: string | null, pathname: string): Resolved {
	return resolveSite(hostHeader, pathname, { communities: communities(), platformHost, platformOrigin: platformUrl.origin, loopback });
}
