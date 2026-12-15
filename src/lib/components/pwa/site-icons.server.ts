/** What the icon, manifest and theme routes of a host draw from: the platform, or the community the host names. */

import { communities } from '#lib/server/site.ts';
import { iconTagOf } from '#lib/social/site.ts';
import { iconCacheControl, iconPng, type IconKind, type IconSource } from './icons.server.ts';

export function iconSourceOf(site: App.Locals['site']): IconSource {
	if (site.kind !== 'community') return { kind: 'platform' };
	const c = site.community;
	return {
		kind: 'community',
		id: c.id,
		name: c.name,
		slug: c.slug,
		accent: c.brand.accent,
		iconVersion: c.brand.iconVersion,
		loadIcon: async () => (await communities().icon(c.id))?.bytes ?? null
	};
}

/** What busts caches of this host's icons (`iconTagOf`); the platform's dog never changes. */
export const iconTagOfSite = (site: App.Locals['site']): string =>
	site.kind === 'community' ? iconTagOf(site.community.brand.iconVersion, site.community.brand.accent, site.community.name) : '0';

export async function iconResponse(site: App.Locals['site'], kind: IconKind, url: URL): Promise<Response> {
	const bytes = await iconPng(iconSourceOf(site), kind);
	return new Response(new Uint8Array(bytes), {
		headers: {
			'Content-Type': 'image/png',
			'Cache-Control': iconCacheControl(url.searchParams.get('v'), iconTagOfSite(site))
		}
	});
}
