/** Where to send someone after a sign-in. Apart from `guards.ts` (which exports it) so that it needs no settings. */

/**
 * A path on this host to send someone back to, from a `returnTo` they handed us. Anything that
 * could leave the host (`//evil.example`, `https://…`, a backslash trick) gives `fallback`.
 */
export function safeReturnTo(value: string | null | undefined, fallback = '/'): string {
	if (!value || value.length > 2000 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
		return fallback;
	}
	try {
		const url = new URL(value, 'http://site.invalid');
		if (url.origin !== 'http://site.invalid') return fallback;
		return url.pathname + url.search;
	} catch {
		return fallback;
	}
}
