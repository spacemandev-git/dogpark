/**
 * Starting a community: the colours offered, the slug suggested from a name, and the words for why
 * an address cannot be had. Shared by the form (as someone types) and its action.
 */

/** Mid-tone colours that work as a community's accent in both themes. */
export const ACCENTS = [
	{ value: '#f4a259', name: 'Apricot' },
	{ value: '#e27d8f', name: 'Rose' },
	{ value: '#b58de0', name: 'Lavender' },
	{ value: '#6fa8dc', name: 'Lake' },
	{ value: '#5fb3a1', name: 'Teal' },
	{ value: '#7cbf6b', name: 'Grass' },
	{ value: '#e6c34a', name: 'Butter' },
	{ value: '#9a8f84', name: 'Stone' }
] as const;

/** `Lakefront Runners!` to `lakefront-runners`, cut to fit. */
export function suggestSlug(name: string): string {
	return name
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 30)
		.replace(/-+$/, '');
}

export type SlugAnswer = { ok: true } | { ok: false; reason: 'invalid' | 'reserved' | 'taken' | 'signed-out' };

/** What a person is told about an address they cannot have. */
export function slugMessage(slug: string, answer: SlugAnswer): string | null {
	if (answer.ok) return null;
	switch (answer.reason) {
		case 'taken':
			return 'That address is taken. Addresses are never reused, so try another.';
		case 'reserved':
			return 'That address is kept for Dog Park itself. Try another.';
		case 'signed-out':
			return null;
		case 'invalid':
			if (slug.length < 3) return 'Use at least 3 characters.';
			if (slug.length > 30) return 'Use at most 30 characters.';
			if (/[^a-z0-9-]/.test(slug)) return 'Use lowercase letters, numbers and hyphens only.';
			return 'A hyphen cannot start or end the address, and two cannot sit together.';
	}
}
