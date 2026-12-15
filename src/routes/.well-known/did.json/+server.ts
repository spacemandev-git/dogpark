/**
 * The site's own DID document (`did:web:<host of PUBLIC_URL>`), which the closed group host reads
 * to check the admissions the site signs for its members (`infra/groups/README.md`, "How the site
 * vouches for its members"). One `#atproto` Multikey, the public half of `SITE_DID_PRIVATE_JWK`.
 *
 * Served on the platform's host only, with the social space on and the key set; a 404 otherwise, so a site that does not
 * vouch does not claim an identity. A public document: no sign-in, no redirect, and cacheable by anyone for a few
 * minutes, so a new key reaches the host soon after it is published.
 */

import { error, json } from '@sveltejs/kit';
import { SITE_DID_PRIVATE_JWK } from '$app/env/private';
import { publicUrl, socialEnabled } from '#lib/server/config.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals }) => {
	if (locals.site.kind !== 'platform' || !socialEnabled || !SITE_DID_PRIVATE_JWK) error(404, 'Not found');
	// Loaded only here: with the social space off this route never loads the social API.
	const { parseSiteKey, siteDidDocument, siteDidFor } = await import('@dogpark/api');
	return json(siteDidDocument(siteDidFor(publicUrl), parseSiteKey(SITE_DID_PRIVATE_JWK)), {
		headers: {
			'Cache-Control': 'public, max-age=300',
			'Access-Control-Allow-Origin': '*'
		}
	});
};
