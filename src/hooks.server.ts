/**
 * Runs for every request: resolves the `Host` header once into the platform or a community
 * (`event.locals.site`; an unknown host is a plain 404), works out who is signed in on that host
 * (`event.locals.user`), refuses cross-site writes and oversized bodies, and sets the headers every
 * response carries. `init` loads the
 * communities and starts the social space when the server starts.
 */

import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import { originOfHost, platformCsp, SITE_BODY_LIMIT, socialEnabled } from '#lib/server/config.ts';
import { extendCsp } from '#lib/server/csp.ts';
import { communitiesReady, customDomainIdOf, isOwnDomainHost, siteOf } from '#lib/server/site.ts';
import { SITE_HEAD, communityHead } from '#lib/server/site-head.ts';
import { clearCookie, readCookie } from '#lib/server/cookies.ts';
import { asSeenOnOwnDomain } from '#lib/server/core/accounts.ts';
import { getSessionUser } from '#lib/server/core/sessions.ts';
import { sql } from '#lib/server/db/index.ts';
import { isFederatedUpload, isRemoteUpload, refusal } from '#lib/server/request-guard.ts';
import { isSocialUpload } from '#lib/server/social/mount.ts';
import { communityGate } from '#lib/server/platform/gate.ts';

const plain = (status: number, text: string, headers: Record<string, string> = {}) =>
	new Response(text, {
		status,
		headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
	});

/**
 * Builds the social space at server start rather than on its first request, so a broken
 * configuration shows in the log at once. A failure is logged by the runtime and never stops the
 * site from starting; the social routes answer 503 meanwhile.
 */
export const init: ServerInit = async () => {
	if (building) return;
	// Nothing may escape: SvelteKit fails every request if `init` throws. `handle` tries the
	// communities again itself; the social start is not awaited, so the site serves meanwhile.
	try {
		await communitiesReady();
		// Provisioning, domain rechecks, certificates and housekeeping (`platform/work.ts`).
		const { startPlatformWork } = await import('#lib/server/platform/index.ts');
		startPlatformWork();
	} catch (error) {
		console.error('communities: could not load; every page answers 503 until they do', error);
	}
	if (!socialEnabled) return;
	try {
		const { socialRuntime } = await import('#lib/server/social/runtime.ts');
		socialRuntime().catch(() => undefined); // the runtime logs a failed start itself
	} catch (error) {
		console.error('social: could not load the runtime; its routes answer 503', error);
	}
};

/**
 * After adapter-bun has stopped taking requests and drained (or, past SHUTDOWN_TIMEOUT, closed)
 * those in flight, it emits `sveltekit:shutdown` and leaves the exit to us. The social space's
 * background work stops first, since it may still write; then the database pool, whose open
 * connections would otherwise keep the process alive until Fly kills it. Hooked once per process
 * (a dev server evaluates this module again on every reload, and never emits the event).
 */
const SHUTDOWN_HOOKED = Symbol.for('dogpark.shutdown-hooked');
if (!building && !(globalThis as Record<symbol, unknown>)[SHUTDOWN_HOOKED]) {
	(globalThis as Record<symbol, unknown>)[SHUTDOWN_HOOKED] = true;
	process.on('sveltekit:shutdown', async () => {
		await import('#lib/server/platform/index.ts')
			.then((platform) => platform.stopPlatformWork())
			.catch((error: unknown) => console.error('platform: stop failed', error));
		if (socialEnabled) {
			await import('#lib/server/social/runtime.ts')
				.then((runtime) => runtime.stopSocialRuntime())
				.catch((error: unknown) => console.error('social: stop failed', error));
		}
		await sql.end({ timeout: 5 }).catch(() => undefined);
	});
}

/** Fly checks a machine by its own address, which names no site, so this one path answers on any host. */
const HEALTH_PATH = '/healthz';

export const handle: Handle = async ({ event, resolve }) => {
	if (event.url.pathname === HEALTH_PATH && event.request.method === 'GET') return resolve(event);
	try {
		await communitiesReady();
	} catch {
		return plain(503, 'This site is not available right now. Try again in a minute.', { 'Retry-After': '10' });
	}
	const resolved = siteOf(event.request.headers.get('host'), event.url.pathname);
	if (resolved.kind === 'unknown') return plain(404, 'Not found');
	if (resolved.kind === 'handle') return plain(200, resolved.did, { 'Cache-Control': 'public, max-age=300' });
	if (resolved.kind === 'redirect') {
		return new Response(null, { status: 308, headers: { location: `${resolved.location}${event.url.pathname}${event.url.search}` } });
	}
	const { site, host } = resolved;
	event.locals.site = site;
	event.locals.host = host;

	const token = readCookie(event.cookies, 'session');

	// Oversized bodies and cross-site writes, before anything reads the request
	// (`request-guard.ts` says what each rule is for).
	const refused = refusal({
		method: event.request.method,
		pathname: event.url.pathname,
		headers: event.request.headers,
		// Built from the Host, not `event.url`: with ORIGIN set the adapter gives every host one origin.
		siteOrigin: originOfHost(host),
		signedIn: Boolean(token),
		upload: isSocialUpload(event.request.method, event.url.pathname) || (socialEnabled && (isRemoteUpload(event.request.method, event.url.pathname) || isFederatedUpload(event.request.method, event.url.pathname))),
		bodyLimit: SITE_BODY_LIMIT
	});
	if (refused) {
		return plain(refused.status, refused.message);
	}

	event.locals.user = null;
	if (token) {
		const user = await getSessionUser(sql, token, host, customDomainIdOf(host));
		event.locals.user = user && isOwnDomainHost(host) ? asSeenOnOwnDomain(user) : user;
		if (!user) clearCookie(event.cookies, 'session');
	}

	// A suspended community shows a notice; one still being made shows only to its maker.
	if (site.kind === 'community') {
		const closed = communityGate(site.community, event.url.pathname, event.locals.user);
		if (closed) {
			return new Response(closed.body, { status: closed.status, headers: { 'Content-Type': closed.contentType, 'Cache-Control': 'no-store' } });
		}
	}

	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace(SITE_HEAD, () => (site.kind === 'community' ? communityHead(site.community, originOfHost(host)) : ''))
	});

	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('X-Frame-Options', 'DENY');
	const policy = site.kind === 'platform' ? response.headers.get('content-security-policy') : null;
	if (policy) response.headers.set('content-security-policy', extendCsp(policy, platformCsp));
	// Anything rendered for a signed-in person is theirs alone. (Media, map tiles and link previews
	// from the social API set their own `private, max-age=…`, which is left alone.)
	if (event.locals.user && !response.headers.has('Cache-Control')) {
		response.headers.set('Cache-Control', 'private, no-store');
	}
	return response;
};
