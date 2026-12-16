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
import { anyoneMayStart, originOfHost, platformHost, platformUrl, selfHosted } from './config.ts';
import { sql } from './db/index.ts';

let loaded: CommunityService | undefined;
let loading: Promise<CommunityService> | undefined;

/** Loads the communities on first use. A failure (Postgres unreachable) is not kept: the next request tries again. */
export function communitiesReady(): Promise<CommunityService> {
	loading ??= createCommunities({
		db: sql,
		platformHost,
		platformOrigin: platformUrl.origin,
		selfHosted,
		anyoneMayStart,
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

/**
 * Whether `host` is one of its community's own domains, in any state: anything that is not the
 * community's platform address. What a request there may reach is narrowed (`own-domain.ts` in the
 * API); deciding by any domain row, not only a verified one, keeps that closed while a domain fails
 * its checks.
 */
export function isOwnDomainHost(host: string): boolean {
	const site = communities().siteFor(host);
	return site.kind === 'community' && communities().core.domains(site.community.id).some((d) => d.host === host);
}

/** A community's address on the platform, `https://<slug>.<platform host>`. */
export function platformAddressOf(slug: string): string {
	return originOfHost(communities().core.subdomainHost(slug));
}

/**
 * The verified domain row `host` answers under when it is a community's own domain, else null (the
 * platform, and `<slug>.<platform host>`). A session made there carries it (`core/sessions.ts`), and
 * what a session there may reach is narrowed to that community (`own-domain.ts`).
 */
export function customDomainIdOf(host: string): string | null {
	const site = communities().siteFor(host);
	if (site.kind !== 'community') return null;
	return communities().core.domains(site.community.id).find((d) => d.host === host && d.status === 'verified')?.id ?? null;
}
