/**
 * Hands a request under one of the social API's prefixes (`/api`, `/media`, `/map`, `/xrpc`) to
 * the Hono app, with the signed-in member as its identity. The catch-all `+server.ts` routes under
 * `src/routes/{api,media,map,xrpc}` are this one function for every method.
 *
 * Nothing here imports the social API or the identity adapters statically: with the social space
 * off, the routes answer 404 and its code is never loaded.
 */

import type { RequestEvent } from '@sveltejs/kit';
import { originOfHost, socialEnabled } from '#lib/server/config.ts';
import { isOwnDomainHost, platformAddressOf } from '#lib/server/site.ts';

/**
 * The two routes that take an upload of up to 500 MB (they count the bytes themselves, see
 * `packages/api/src/media/`). Every other request is held to the site's own body limit
 * by `hooks.server.ts`.
 */
const UPLOAD_PATHS = new Set(['/api/media', '/api/media/encrypted']);

export function isSocialUpload(method: string, pathname: string): boolean {
	return socialEnabled && method === 'POST' && UPLOAD_PATHS.has(pathname);
}

const plain = (status: number, text: string, headers: Record<string, string> = {}) =>
	new Response(text, {
		status,
		headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
	});

/**
 * The client's address as SvelteKit reads it (adapter-bun takes it from the one header the
 * deployment names, `ADDRESS_HEADER`; nothing here reads a header itself). Null when it cannot:
 * the hub then caps that request's streams per person and in total only, and the request goes on.
 */
function clientAddress(event: RequestEvent): string | null {
	try {
		return event.getClientAddress() || null;
	} catch {
		return null;
	}
}

export async function socialRequest(event: RequestEvent): Promise<Response> {
	if (!socialEnabled) return plain(404, 'Not found');

	let runtime;
	let identityOf;
	try {
		runtime = await (await import('./runtime.ts')).socialRuntime();
		identityOf = (await import('./identity/index.ts')).requestIdentity;
	} catch {
		// runtime.ts has logged why (or hooks.server.ts's `init`, if the module itself failed to load).
		return plain(503, 'The social space is not available right now. Try again in a minute.', {
			'Retry-After': '30'
		});
	}

	// The community is the one the site resolved from the host (`hooks.server.ts`), never the client's word.
	const site = event.locals.site;
	const community =
		site.kind === 'community'
			? {
					id: site.community.id,
					origin: originOfHost(event.locals.host),
					// On the community's own domain the API reaches its groups only (`own-domain.ts` in the API).
					ownDomain: isOwnDomainHost(event.locals.host) ? { platformOrigin: platformAddressOf(site.community.slug) } : null
				}
			: null;
	const response = await runtime.fetch(event.request, await identityOf(event.locals.user), community, clientAddress(event));
	// An API answer that does not say otherwise is never stored anywhere, signed in or not (a
	// shared event link is read without a session). Media, tiles and link previews set their own.
	if (response.headers.has('Cache-Control')) return response;
	const headers = new Headers(response.headers);
	headers.set('Cache-Control', 'private, no-store');
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
