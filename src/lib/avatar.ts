/**
 * Where an account's picture lives, for /account, admin and the community apps. Safe on both the
 * server and in the browser.
 */

export interface AvatarOwner {
	id: string;
	avatarVersion: number;
}

/** The avatar's URL, versioned so it can be cached for good, or null when there is none. */
export function avatarUrl(owner: AvatarOwner): string | null {
	if (!owner.avatarVersion || owner.avatarVersion <= 0) return null;
	return `/avatars/${owner.id}?v=${owner.avatarVersion}`;
}

/** One or two letters for someone without a picture. */
export function initials(name: string | null | undefined): string {
	const letters = (name ?? '')
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((part) => Array.from(part)[0] ?? '')
		.join('');
	return letters.toUpperCase() || '?';
}
