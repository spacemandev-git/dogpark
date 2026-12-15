/**
 * How a request's `Host` header becomes a site: the platform, a community, a redirect to either,
 * or nobody's (a plain 404). No environment here, so tests call it directly; `site.ts` binds it
 * to this deployment's settings and its communities.
 */

import { normalizeHost, type Communities, type Site } from '@dogpark/communities';

/** What a request's `Host` header comes to. */
export type Resolved =
	| { kind: 'serve'; site: Exclude<Site, { kind: 'unknown' }>; host: string }
	/** A redirect to `location` plus the request's path. */
	| { kind: 'redirect'; location: string }
	/** A member handle under a community's own domain: its `/.well-known/atproto-did` answers this. */
	| { kind: 'handle'; did: string }
	| { kind: 'unknown' };

export interface ResolveDeps {
	communities: Pick<Communities, 'siteFor' | 'handleFor'>;
	platformHost: string;
	/** The platform's origin, where `www.` sends people. */
	platformOrigin: string;
	/**
	 * A loopback (development) OAuth client signs in on 127.0.0.1 only (`atproto/metadata.ts`),
	 * so there that address is the platform too. Nowhere else.
	 */
	loopback: boolean;
}

export function resolveSite(hostHeader: string | null, pathname: string, deps: ResolveDeps): Resolved {
	const host = normalizeHost(hostHeader ?? '');
	if (!host) return { kind: 'unknown' };
	if (deps.loopback && (host === '127.0.0.1' || host === 'localhost')) return { kind: 'serve', site: { kind: 'platform' }, host };
	// One address for the platform: cookies and OAuth live on the apex.
	if (host === `www.${deps.platformHost}`) return { kind: 'redirect', location: deps.platformOrigin };
	const site = deps.communities.siteFor(host);
	if (site.kind === 'community' && site.redirectTo) return { kind: 'redirect', location: site.redirectTo };
	if (site.kind !== 'unknown') return { kind: 'serve', site, host };
	const did = pathname === '/.well-known/atproto-did' ? deps.communities.handleFor(host) : null;
	return did ? { kind: 'handle', did } : { kind: 'unknown' };
}
