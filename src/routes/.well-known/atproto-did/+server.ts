/**
 * A community's handle is its host, and that handle names its home group: this answers the home
 * group's DID, as atproto handle resolution over HTTPS asks. 404 on the platform's host and for a
 * community still being made. (A member handle under a community's own domain is answered in
 * `hooks.server.ts`, before any site is resolved.)
 */

import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
	const did = locals.site.kind === 'community' ? locals.site.community.homeGroupDid : null;
	if (!did) error(404, 'Not found');
	return new Response(did, {
		headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' }
	});
};
