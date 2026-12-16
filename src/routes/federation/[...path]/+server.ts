/**
 * `/federation/<path>`: this deployment's own API, for members of other deployments, asked by their
 * app with a session from `space.dogpark.federation.createSession` (docs/federation.md, "A member's
 * requests"). Served by the social API (packages/api/src/federation/home); no cookie is read here,
 * and only the platform's own host answers, since another deployment calls only that one.
 */

import { socialEnabled } from '#lib/server/config.ts';
import type { RequestHandler } from './$types';

const notFound = () => Response.json({ error: 'NotFound', message: 'That page could not be found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });

const handler: RequestHandler = async (event) => {
	if (!socialEnabled || event.locals.site.kind !== 'platform') return notFound();
	let runtime;
	try {
		runtime = await (await import('#lib/server/social/runtime.ts')).socialRuntime();
	} catch {
		return Response.json({ error: 'UpstreamFailure', message: 'This server is not available right now. Try again in a minute.' }, { status: 503, headers: { 'Retry-After': '30' } });
	}
	if (!runtime.home) return notFound();
	// The app server's address, which the hub counts a member's live streams under (as mount.ts reads it).
	let address: string | null = null;
	try {
		address = event.getClientAddress() || null;
	} catch {
		address = null;
	}
	const response = await runtime.home.serve(event.request, address);
	// Everything here is one member's, unless the route said otherwise (public media).
	if (response.headers.has('Cache-Control')) return response;
	const headers = new Headers(response.headers);
	headers.set('Cache-Control', 'private, no-store');
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
