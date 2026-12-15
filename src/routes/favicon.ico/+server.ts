/** The tab icon, for this host: 32 and 48 px in one ICO. */

import { faviconIco, iconCacheControl } from '#lib/components/pwa/icons.server.ts';
import { iconSourceOf, iconTagOfSite } from '#lib/components/pwa/site-icons.server.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) =>
	new Response(new Uint8Array(await faviconIco(iconSourceOf(locals.site))), {
		headers: { 'Content-Type': 'image/x-icon', 'Cache-Control': iconCacheControl(url.searchParams.get('v'), iconTagOfSite(locals.site)) }
	});
