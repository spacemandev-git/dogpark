/**
 * Who may see a page. Call one of these at the top of a `load`, an action or an endpoint:
 *
 *   const user = requireUser(event);       // signed in, or off to /login (or /terms/accept) and back
 *   const admin = requireSiteAdmin(event); // a site admin on the platform, or a 404
 *   requirePlatform(event);                // the platform's host, or a 404
 *
 * Anyone who is not a site admin gets a 404 from an admin page, not a 403: the admin area does not
 * announce itself. Every admin route calls `requireSiteAdmin` itself as well as inheriting the
 * layout's check, because a layout's `load` does not run for a form action or an endpoint.
 */

import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import type { SessionUser } from './core/types.ts';
import { acceptPath, needsTerms } from './terms.ts';

export { safeReturnTo } from './core/return-to.ts';

type Event = Pick<RequestEvent, 'locals' | 'url'>;

export function requireUser(event: Event): SessionUser {
	const user = event.locals.user;
	const here = event.url.pathname + event.url.search;
	if (!user) redirect(303, `/login?returnTo=${encodeURIComponent(here)}`);
	// On a community's host the hand-off has already asked.
	if (event.locals.site.kind === 'platform' && needsTerms(user) && !withoutTerms(event.url.pathname)) {
		redirect(303, acceptPath({ returnTo: here }));
	}
	return user;
}

/** Open to someone who has not accepted the terms: the question itself, and deleting their data or signing out. */
function withoutTerms(path: string): boolean {
	return path === '/terms/accept' || path === '/account' || path.startsWith('/account/');
}

export function requirePlatform(event: Pick<RequestEvent, 'locals'>): void {
	if (event.locals.site.kind !== 'platform') error(404, 'Not found');
}

export function requireSiteAdmin(event: Event): SessionUser {
	requirePlatform(event);
	const user = event.locals.user;
	if (!user?.isSiteAdmin) error(404, 'Not found');
	return user;
}
