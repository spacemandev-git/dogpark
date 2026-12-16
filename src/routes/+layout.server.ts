import { platformUrl, socialEnabled } from '#lib/server/config.ts';
import { isOwnDomainHost, platformAddressOf } from '#lib/server/site.ts';
import { operator } from '#lib/server/operator.ts';
import { communitySiteView, PLATFORM_NAME, type SiteView } from '#lib/social/site.ts';
import type { LayoutServerLoad } from './$types';

/**
 * Every page gets the signed-in account (`data.user`), what this host is (`data.site`: the
 * platform, or a community's name, look and links), who provides it (`data.operator`, null on a
 * self-hosted server), and whether the social space is on.
 */
export const load: LayoutServerLoad = ({ locals, route }) => {
	const site: SiteView =
		locals.site.kind === 'community'
			? communitySiteView(
					locals.site.community,
					platformUrl.origin,
					// On its own domain, where the rest of the person's things are (`own-domain.ts` in the API).
					isOwnDomainHost(locals.host) ? platformAddressOf(locals.site.community.slug) : null
				)
			: { kind: 'platform', name: PLATFORM_NAME };
	// /offline is stored by the service worker and shown to whoever uses the browser next, so it
	// carries nothing about the person who asked for it.
	const user = route.id === '/offline' ? null : locals.user;
	return { user, site, operator, socialEnabled };
};
