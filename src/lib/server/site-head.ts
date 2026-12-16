/**
 * What a community's pages say about themselves before any script runs: the app renders in the
 * browser only, so without this a shared link would preview as nothing, and a tab would have no
 * name while it loads. `hooks.server.ts` puts it where `app.html` has `SITE_HEAD`. The platform's
 * own pages render on the server and carry their own.
 */

import type { Community } from '@dogpark/communities';
import { iconTagOf, iconUrl } from '#lib/social/site.ts';

/** The mark in `app.html` this replaces (not a comment: SvelteKit warns when one of those goes). */
export const SITE_HEAD = '<meta name="site-head" />';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Only what the community's signed-out front page shows anyone. */
export function communityHead(community: Community, origin: string): string {
	const name = escape(community.name);
	const description = escape(community.description || `${community.name}: groups, events and chat.`);
	const icon = escape(origin + iconUrl(iconTagOf(community.brand.iconVersion, community.brand.accent, community.name), 512));
	return [
		`<title>${name}</title>`,
		`<meta name="description" content="${description}" />`,
		// Unlisted means found by its address alone, so search engines are told to leave it out.
		...(community.listed ? [] : ['<meta name="robots" content="noindex" />']),
		'<meta property="og:type" content="website" />',
		`<meta property="og:site_name" content="${name}" />`,
		`<meta property="og:title" content="${name}" />`,
		`<meta property="og:description" content="${description}" />`,
		`<meta property="og:image" content="${icon}" />`,
		'<meta name="twitter:card" content="summary" />'
	].join('\n\t\t');
}
