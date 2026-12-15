/**
 * Who may see a page. Call one of these at the top of a `load`, an action or an endpoint:
 *
 *   const user = requireUser(event);       // signed in, or off to /login and back
 *   const admin = requireSiteAdmin(event); // a site admin on the platform, or a 404
 *   requirePlatform(event);                // the platform's host, or a 404
 *
 * Anyone who is not a site admin gets a 404 from an admin page, not a 403: the admin area does not
 * announce itself. Every admin route calls `requireSiteAdmin` itself as well as inheriting the
 * layout's check, because a layout's `load` does not run for a form action or an endpoint.
 */

import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import type { SessionUser } from './core/types.ts';

type Event = Pick<RequestEvent, 'locals' | 'url'>;

export function requireUser(event: Event): SessionUser {
	const user = event.locals.user;
	if (!user) redirect(303, `/login?returnTo=${encodeURIComponent(event.url.pathname + event.url.search)}`);
	return user;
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

/**
 * A path on this host to send someone back to, from a `returnTo` they handed us. Anything that
 * could leave the host (`//evil.example`, `https://…`, a backslash trick) gives `fallback`.
 */
export function safeReturnTo(value: string | null | undefined, fallback = '/'): string {
	if (!value || value.length > 2000 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
		return fallback;
	}
	try {
		const url = new URL(value, 'http://site.invalid');
		if (url.origin !== 'http://site.invalid') return fallback;
		return url.pathname + url.search;
	} catch {
		return fallback;
	}
}
