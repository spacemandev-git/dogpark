/**
 * The community whose app this is, for any screen: what the root layout handed every page
 * (`page.data.site`). The social routes answer only on a community's host, so inside them it is
 * always a community.
 */

import { page } from '$app/state';
import { PLATFORM_NAME, type CommunitySiteView } from './site.ts';

export function currentCommunity(): CommunitySiteView | null {
  const site = page.data.site as { kind: string } | undefined;
  return site?.kind === 'community' ? (site as CommunitySiteView) : null;
}

/** The community's name, for text people read. */
export function communityName(): string {
  return currentCommunity()?.name ?? PLATFORM_NAME;
}

/**
 * Where a person changes their name, bio and picture: the platform's /account, one for every
 * community they use.
 */
export function accountUrl(): string {
  const community = currentCommunity();
  return community ? `${community.platformOrigin}/account` : '/account';
}

/** A page title: what the page is, then the community. */
export function titled(what: string): string {
  return what ? `${what} · ${communityName()}` : communityName();
}
