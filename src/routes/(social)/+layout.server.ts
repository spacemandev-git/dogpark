/**
 * The gate in front of every social page, on the server: the whole space is a 404 while
 * `socialEnabled` is off, and a signed-out visitor goes to the site's sign-in and comes back.
 * Shared event links (and the dev gallery) stay open signed out. The client finishes the job
 * (onboarding, a session that ends while the page is open) in `+layout.svelte`.
 *
 * `url` is read only for a signed-out visitor, so for members this load does not run again on
 * every navigation inside the space.
 */

import { error, redirect } from '@sveltejs/kit';
import { socialEnabled } from '#lib/server/config.ts';
import { isPublicSocialPath, loginPath } from '#lib/social/paths.ts';
import type { LayoutServerLoad } from './$types';

/**
 * The social space renders in the browser only: its client reads `location` and the browser's
 * storage as it loads. A page that is not rendered on the server never runs this load for the
 * document request, though, so while the space is off it is rendered on the server, where the
 * load answers with a real 404 status before any social component is imported.
 */
export const ssr = !socialEnabled;

export const load: LayoutServerLoad = ({ locals, url }) => {
	if (!socialEnabled) error(404, 'Not found');
	if (!locals.user && !isPublicSocialPath(url.pathname)) redirect(303, loginPath(url.pathname + url.search));
	return {};
};
