/**
 * The web app manifest of this host: the community's name, colors and icons, so each community
 * installs as its own app; Dog Park's on the platform. Icons carry the icon version, so a new icon
 * reaches installed apps.
 */

import { paletteFor } from '@dogpark/shared/theme';
import { buildManifest } from '#lib/components/pwa/manifest.ts';
import { iconTagOfSite } from '#lib/components/pwa/site-icons.server.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
	const manifest = buildManifest(
		locals.site.kind === 'community'
			? {
					kind: 'community',
					name: locals.site.community.name,
					description: locals.site.community.description,
					iconTag: iconTagOfSite(locals.site),
					background: paletteFor(locals.site.community.brand.accent, 'light').bg
				}
			: { kind: 'platform', background: paletteFor('', 'light').bg }
	);
	return new Response(JSON.stringify(manifest), {
		headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=0, must-revalidate' }
	});
};
