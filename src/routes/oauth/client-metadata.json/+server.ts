/**
 * The platform's OAuth client metadata (one client for every community). Only on the platform's host. Its URL is the client_id: a PDS fetches it to learn our
 * redirect URI, scopes and where our public keys are. A loopback (local development) client has
 * none, so the route is a 404 there.
 */

import { error, json } from '@sveltejs/kit';
import { clientMetadata } from '#lib/server/atproto/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
	if (locals.site.kind !== 'platform') error(404, 'Not found');
	const metadata = clientMetadata();
	if (!metadata) error(404, 'Not found');
	return json(metadata, {
		headers: {
			// PDSes cache it; a changed document reaches them within the hour.
			'Cache-Control': 'public, max-age=3600',
			'Access-Control-Allow-Origin': '*'
		}
	});
};
