/**
 * The paths the service worker never stores and never answers from a cache: signed-in areas, the
 * sign-in flow, and the whole social space (its pages and its API). One list, imported by the
 * worker (`index.ts`) and by `scripts/pwa-check.ts`, which checks that nothing under these is ever
 * in Cache Storage. Plain data with no imports, so both can load it.
 */

export const PRIVATE_PATHS = [
	'/admin',
	// The platform's signed-in pages and the way in.
	'/account',
	'/manage',
	'/start',
	'/signup',
	'/terms/accept',
	'/auth',
	'/oauth',
	'/login',
	'/logout',
	'/dev',
	'/healthz',
	// Documents for other servers (the site's DID document), never pages.
	'/.well-known',
	// The social API (kept in step with RESERVED_PREFIXES in packages/api/src/app.ts).
	'/api',
	'/media',
	'/map',
	'/xrpc',
	// The social pages (src/routes/(social)).
	'/home',
	'/groups',
	'/g',
	'/events',
	'/e',
	'/chats',
	'/inbox',
	'/notifications',
	'/settings',
	'/community',
	'/onboarding',
	'/u'
] as const;

export const isPrivatePath = (pathname: string): boolean =>
	PRIVATE_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
