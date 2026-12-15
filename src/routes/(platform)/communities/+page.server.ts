/**
 * /communities: the directory of listed, active communities. `?q=` searches names and addresses,
 * every host a community answers at included, so its own domain finds it too.
 */

import { communities } from '#lib/server/site.ts';
import { requirePlatform } from '#lib/server/guards.ts';
import type { PageServerLoad } from './$types';

/** Lowercase, accents and spaces gone, and any `https://` or path someone pasted dropped. */
function fold(s: string): string {
	return s
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/^\s*https?:\/\//, '')
		.replace(/\/.*$/, '')
		.trim();
}

export const load: PageServerLoad = (event) => {
	requirePlatform(event);
	const q = (event.url.searchParams.get('q') ?? '').slice(0, 100);
	const needle = fold(q);
	const listed = communities()
		.all()
		.filter((c) => c.listed && c.status === 'active')
		.sort((a, b) => a.name.localeCompare(b.name, 'en'));
	const results = needle
		? listed.filter((c) => fold(c.name).includes(needle) || c.slug.includes(needle) || c.hosts.some((h) => h.includes(needle)))
		: listed;
	return {
		q,
		total: listed.length,
		results: results.map((c) => ({
			slug: c.slug,
			name: c.name,
			description: c.description,
			accent: c.brand.accent,
			iconVersion: c.brand.iconVersion,
			host: c.primaryHost,
			origin: communities().originOf(c.id)
		}))
	};
};
