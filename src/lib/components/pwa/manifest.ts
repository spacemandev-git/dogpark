/** The web app manifest for a host, as data: pure, so the test checks it per host. */

import { PLATFORM_NAME } from '#lib/social/site.ts';

export type ManifestInput =
	| { kind: 'community'; name: string; description: string; iconTag: string; background: string }
	| { kind: 'platform'; background: string };

export interface WebManifest {
	id: string;
	name: string;
	short_name: string;
	description: string;
	start_url: string;
	scope: string;
	display: 'standalone';
	background_color: string;
	theme_color: string;
	icons: { src: string; sizes: string; type: string; purpose: 'any' | 'maskable' }[];
}

/** Home screens cut long names off; a name that fits stays whole, a longer one keeps its first words. */
export function shortName(name: string): string {
	if (name.length <= 12) return name;
	let out = '';
	for (const word of name.split(/\s+/)) {
		if ((out ? `${out} ${word}` : word).length > 12) break;
		out = out ? `${out} ${word}` : word;
	}
	return out || name.slice(0, 12);
}

export function buildManifest(input: ManifestInput): WebManifest {
	const v = input.kind === 'community' ? input.iconTag : '0';
	const icon = (file: string, size: number, purpose: 'any' | 'maskable') => ({ src: `/icons/${file}?v=${v}`, sizes: `${size}x${size}`, type: 'image/png', purpose });
	const name = input.kind === 'community' ? input.name : PLATFORM_NAME;
	return {
		id: '/',
		name,
		short_name: shortName(name),
		description: input.kind === 'community' ? input.description || `${input.name}'s groups, events and chats.` : 'Communities with groups, events and private chats.',
		start_url: input.kind === 'community' ? '/home' : '/',
		scope: '/',
		display: 'standalone',
		background_color: input.background,
		theme_color: input.background,
		icons: [icon('192.png', 192, 'any'), icon('512.png', 512, 'any'), icon('maskable-192.png', 192, 'maskable'), icon('maskable-512.png', 512, 'maskable')]
	};
}
