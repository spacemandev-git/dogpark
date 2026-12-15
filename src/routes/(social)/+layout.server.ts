/**
 * The gate in front of every page of a community's app, on the server. The app exists only on a
 * community's host: on the platform's host (and while `socialEnabled` is off) every page here,
 * the development gallery included, is a 404. A signed-out visitor to the app's front page gets the
 * community's public front page (`/welcome`); anywhere else they go to sign in and come back.
 * Shared event links stay open signed out. The client finishes the job (onboarding, a session that
 * ends while the page is open) in `+layout.svelte`.
 *
 * `url` is read only for a signed-out visitor, so for members this load does not run again on
 * every navigation inside the space.
 */

import { error, redirect } from '@sveltejs/kit';
import { socialEnabled } from '#lib/server/config.ts';
import { HOME_PATH, WELCOME_PATH, isPublicSocialPath, loginPath } from '#lib/social/paths.ts';
import type { LayoutServerLoad } from './$types';

/**
 * The social space renders in the browser only: its client reads `location` and the browser's
 * storage as it loads. A page that is not rendered on the server never runs this load for the
 * document request, though, so while the space is off it is rendered on the server, where the
 * load answers with a real 404 status before any social component is imported.
 */
export const ssr = !socialEnabled;

export const load: LayoutServerLoad = ({ locals, url }) => {
	if (!socialEnabled || locals.site.kind !== 'community') error(404, 'Not found');
	if (!locals.user) {
		if (url.pathname === HOME_PATH) redirect(303, WELCOME_PATH);
		if (!isPublicSocialPath(url.pathname)) redirect(303, loginPath(url.pathname + url.search));
	} else if (url.pathname === WELCOME_PATH) {
		redirect(303, HOME_PATH);
	}
	return {};
};
