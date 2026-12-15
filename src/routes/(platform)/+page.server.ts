/** `/`: the platform's front page; on a community's host, its app's home. */

import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => {
	if (locals.site.kind === 'community') redirect(303, '/home');
	return {};
};
