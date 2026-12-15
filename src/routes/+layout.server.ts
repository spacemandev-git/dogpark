import { socialEnabled } from '#lib/server/config.ts';
import { operator } from '#lib/server/operator.ts';
import type { LayoutServerLoad } from './$types';

/**
 * Every page gets the signed-in account (`data.user`), what this host is (`data.site`: the
 * platform, or a community's name), who provides it (`data.operator`, null on a self-hosted
 * server), and whether the social space is on.
 */
export const load: LayoutServerLoad = ({ locals }) => {
	const site =
		locals.site.kind === 'community'
			? { kind: 'community' as const, name: locals.site.community.name }
			: { kind: 'platform' as const, name: 'Dog Park' };
	return { user: locals.user, site, operator, socialEnabled };
};
