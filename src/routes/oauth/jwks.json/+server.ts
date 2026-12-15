/**
 * The public halves of the keys this site signs its OAuth client assertions with
 * (`token_endpoint_auth_method: private_key_jwt`). Built field by field in `keys.ts`, so a private
 * member can never reach this response.
 */

import { error, json } from '@sveltejs/kit';
import { publicJwks } from '#lib/server/atproto/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals }) => {
	if (locals.site.kind !== 'platform') error(404, 'Not found');
	const jwks = await publicJwks();
	if (!jwks) error(404, 'Not found');
	return json(jwks, {
		headers: {
			// Plain application/json: what the reference PDS asks for when it fetches a jwks_uri.
			'Content-Type': 'application/json',
			// Short, so a rotated key is seen soon; PDSes fetch it at most once per sign-in or refresh.
			'Cache-Control': 'public, max-age=300',
			'Access-Control-Allow-Origin': '*'
		}
	});
};
