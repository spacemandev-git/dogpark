/**
 * What a page knows about the host it is on, as the root layout hands it to every page: the
 * platform, or a community's name, look and links. Plain data, so the server builds it and the
 * browser reads it (`page.data.site`); nothing here may say more than any visitor may see.
 */

import type { Community } from '@dogpark/communities';

export interface PlatformSiteView {
	kind: 'platform';
	name: string;
}

export interface CommunitySiteView {
	kind: 'community';
	id: string;
	slug: string;
	name: string;
	description: string;
	/** `#rrggbb`: the palettes derive from it. */
	accent: string;
	/** 0: no icon of its own, so its initials on its accent stand in. */
	iconVersion: number;
	/** What icon URLs carry as `?v=`: changes whenever the drawn icon would (`iconTagOf`). */
	iconTag: string;
	homeGroupDid: string | null;
	/** The platform's origin, for links to its pages (the community's look, address, domain and usage). */
	platformOrigin: string;
	/**
	 * On the community's own domain, its address on the platform (`https://<slug>.dogpark.space`),
	 * where the person's chats and groups from elsewhere are; null at that address itself. The server
	 * decides what is reachable here; this only says so.
	 */
	elsewhere: string | null;
}

export type SiteView = PlatformSiteView | CommunitySiteView;

export const PLATFORM_NAME = 'Dog Park';

export function communitySiteView(community: Community, platformOrigin: string, elsewhere: string | null = null): CommunitySiteView {
	return {
		kind: 'community',
		id: community.id,
		slug: community.slug,
		name: community.name,
		description: community.description,
		accent: community.brand.accent,
		iconVersion: community.brand.iconVersion,
		iconTag: iconTagOf(community.brand.iconVersion, community.brand.accent, community.name),
		homeGroupDid: community.homeGroupDid,
		platformOrigin,
		elsewhere
	};
}

/**
 * What changes an icon's URL, so an icon cached for good is never a stale one: the community's own
 * picture (its version), and, since icons without one are its initials on its accent, its accent
 * and name. A short hash of the last two.
 */
export function iconTagOf(iconVersion: number, accent: string, name: string): string {
	let h = 0x811c9dc5;
	for (const ch of `${accent.toLowerCase()}|${name}`) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
	return `${iconVersion}-${h.toString(36)}`;
}

/** The app icon of the host the page is on, cache-busted by its tag (`iconTagOf`). */
export const iconUrl = (tag: string, size: 192 | 512 = 192) => `/icons/${size}.png?v=${tag}`;

/** One letter for a one-word name, else the first and last words' first letters: for an icon with no picture. */
export function initialsOf(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	const letters = words.length > 1 ? [words[0]!, words[words.length - 1]!].map((w) => [...w][0]!) : [...(words[0] ?? '?')].slice(0, 1);
	return letters.join('').toUpperCase() || '?';
}

/** The platform's page where those who run a community change its look, address and domain, and see its usage. */
export const communitySettingsUrl = (site: CommunitySiteView) => `${site.platformOrigin}/manage/${encodeURIComponent(site.slug)}`;
