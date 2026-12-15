/**
 * A community's icon, for the platform's own pages (the directory, the page for running it). Icons
 * are public: the community's app shows them to anyone. A community still being made has none to
 * show. `?v=<iconVersion>` changes with every new icon, so a versioned answer is cached for good.
 */

import { error } from '@sveltejs/kit';
import { communities } from '#lib/server/site.ts';
import { requirePlatform } from '#lib/server/guards.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requirePlatform(event);
	const service = communities();
	const community = service.bySlug(event.params.slug.toLowerCase());
	if (!community || community.status === 'provisioning') error(404, 'Not found');
	const icon = await service.icon(community.id);
	if (!icon) error(404, 'Not found');
	const versioned = event.url.searchParams.get('v') === String(icon.version);
	return new Response(Buffer.from(icon.bytes), {
		headers: {
			'Content-Type': icon.contentType,
			'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300'
		}
	});
};
