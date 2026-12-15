/**
 * What a community's host answers while the community is not open (`hooks.server.ts` asks this for
 * every request to a community, after the host and the person are known):
 *
 * - suspended: everyone gets a plain notice, and the social API a refusal it can show. Nothing is
 *   deleted; a site admin's `restore` opens it again as it was.
 * - provisioning: only the person who made it (and site admins) see it. Anyone else gets the same
 *   404 as a host that names nothing, so a half-made community does not show.
 *
 * Either way `/.well-known/atproto-did` still answers: the community's handle is its host, and the
 * group host resolves it there while the community is still being made.
 *
 * No SvelteKit here, so a test calls it directly.
 */

import type { Community } from '@dogpark/communities';

export interface GateRefusal {
	status: number;
	body: string;
	contentType: string;
}

/** The social API's prefixes (`RESERVED_PREFIXES`): answered with JSON its client can show. */
const API_PREFIXES = ['/api/', '/media/', '/map/', '/xrpc/'];
const isApi = (pathname: string) => API_PREFIXES.some((p) => pathname.startsWith(p) || pathname === p.slice(0, -1));

/** The way in for the maker while signed out: sign-in starts and comes back through these. */
const SIGN_IN_PATHS = ['/login', '/logout', '/auth/'];
const isSignIn = (pathname: string) => SIGN_IN_PATHS.some((p) => pathname === p || (p.endsWith('/') ? pathname.startsWith(p) : pathname.startsWith(`${p}/`)));

export function communityGate(
	community: Pick<Community, 'name' | 'status' | 'createdBy'>,
	pathname: string,
	viewer: { did: string; isSiteAdmin: boolean } | null
): GateRefusal | null {
	if (pathname === '/.well-known/atproto-did') return null;
	if (community.status === 'suspended') {
		const message = `${community.name} is closed for now. Nothing in it has been deleted.`;
		if (isApi(pathname)) {
			return { status: 403, body: JSON.stringify({ error: 'CommunitySuspended', message }), contentType: 'application/json' };
		}
		return { status: 403, body: message, contentType: 'text/plain; charset=utf-8' };
	}
	if (community.status === 'provisioning') {
		if (viewer && (viewer.did === community.createdBy || viewer.isSiteAdmin)) return null;
		if (!viewer && isSignIn(pathname)) return null;
		if (isApi(pathname)) {
			return { status: 404, body: JSON.stringify({ error: 'NotFound', message: 'Not found' }), contentType: 'application/json' };
		}
		return { status: 404, body: 'Not found', contentType: 'text/plain; charset=utf-8' };
	}
	return null;
}
