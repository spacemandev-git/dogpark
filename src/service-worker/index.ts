/**
 * The service worker that makes dogpark.space an installable app that opens offline.
 * SvelteKit bundles and registers it (production builds only; `vite dev` has none).
 *
 * What it keeps, all in caches named after the build version and deleted when a new version
 * takes over:
 *   - shell: the build's JS and CSS, the Latin font files, the small static files (manifest,
 *     icons) and the prerendered pages, among them /offline. Fetched at install, served first.
 *   - pages: copies of public pages people have opened, so a reload without a network shows the
 *     last copy. Network first, always.
 *   - media: images, avatars and the other build files (font subsets, pictures) as they are
 *     used, a bounded number of each.
 *
 * Privacy rule: nothing that is not public is ever stored. A response is stored only when it is
 * a same-origin GET that answered 200 with no `private` or `no-store` in its Cache-Control (every
 * response rendered for a signed-in person carries `private, no-store`, set in hooks.server.ts),
 * and never for the paths in PRIVATE_PATHS (`private-paths.ts`), which are not even read from the cache. Anything
 * else (other methods, other origins, SvelteKit's data requests) goes straight to the network.
 * The social space is private from end to end: its pages, its API, its media and map tiles are
 * never stored, and a social page with no network lands on /offline like any other private page.
 *
 * It also shows the social space's web pushes, keeps the app icon's badge at the number of them
 * showing, and opens a tapped notification's page: in a window already there, else by telling an
 * open window to go there without reloading (`dogpark:open`, handled in the social
 * `data/pwa.svelte.ts`, which the root layout starts), else in a new window.
 * Expected push payload (JSON): { title: string, body?: string, url?: string, tag?: string },
 * built by the social API (`push/payload.ts`). It comes from our server through the browser's push
 * service, but is still checked here.
 */

import { self } from '$app/service-worker';
import { version } from '$app/env';
import { assets, immutable, prerendered } from '$app/manifest';
import { isPrivatePath } from './private-paths.ts';

const SHELL = `dogpark-shell-${version}`;
const PAGES = `dogpark-pages-${version}`;
const MEDIA = `dogpark-media-${version}`;
const CURRENT = new Set([SHELL, PAGES, MEDIA]);

const MAX_PAGES = 40;
const MAX_MEDIA = 120;

const OFFLINE_PATH = '/offline';

const withSlash = (path: string) => (path.startsWith('/') ? path : `/${path}`);

/**
 * Fonts come in one file per script subset (Cyrillic, Greek, Vietnamese …); only the Latin ones
 * are needed for every page, so only those are fetched up front. The rest are cached if used.
 */
const isUpfrontBuildFile = (path: string) =>
	/\.(js|css)$/.test(path) || (/\.woff2$/.test(path) && /-latin-(?!ext)/.test(path));

/**
 * Static files worth having before the first offline moment: the app's identity and nothing
 * heavier. Photos (images/, og.png) are cached as they are seen.
 */
const isUpfrontStaticFile = (path: string) =>
	path === 'manifest.webmanifest' ||
	path.startsWith('favicon.') ||
	path.startsWith('icons/') ||
	path === 'images/emblem-96.webp';

const PRECACHE = [
	...immutable.map((file) => withSlash(file.path)).filter(isUpfrontBuildFile),
	...assets.map((file) => withSlash(file.path)).filter((path) => isUpfrontStaticFile(path.slice(1))),
	...prerendered.map((file) => withSlash(file.path))
];
if (!PRECACHE.includes(OFFLINE_PATH)) PRECACHE.push(OFFLINE_PATH);
const PRECACHED = new Set(PRECACHE);

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(SHELL);
			// Fetched without cookies: whoever installs it, the shell is the public one.
			await Promise.all(
				PRECACHE.map(async (path) => {
					const response = await fetch(path, { credentials: 'omit', cache: 'no-cache' });
					if (!response.ok) throw new Error(`precache ${path}: ${response.status}`);
					await cache.put(path, response);
				})
			);
		})()
	);
	// No skipWaiting() here: a new version waits until the page asks for it (the "New version
	// available" prompt), so nobody's open tab has its scripts swapped under it.
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key.startsWith('dogpark-') && !CURRENT.has(key)) await caches.delete(key);
			}
			if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
			// The first install takes the open page straight away, so it works offline without a reload.
			await self.clients.claim();
		})()
	);
});

self.addEventListener('message', (event) => {
	if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});

/** May this response be stored? Only a plain, public, complete 200 from this origin. */
function isStorable(response: Response): boolean {
	if (response.status !== 200 || response.type !== 'basic' || response.redirected) return false;
	const cacheControl = response.headers.get('cache-control')?.toLowerCase() ?? '';
	if (cacheControl.includes('no-store') || cacheControl.includes('private')) return false;
	if (response.headers.get('vary')?.includes('*')) return false;
	return true;
}

/** Drops the oldest entries (a cache lists its keys in insertion order) beyond `max`. */
async function trim(cacheName: string, max: number): Promise<void> {
	const cache = await caches.open(cacheName);
	const keys = await cache.keys();
	for (const request of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(request);
}

async function store(cacheName: string, max: number, request: Request, response: Response) {
	const cache = await caches.open(cacheName);
	await cache.delete(request);
	await cache.put(request, response);
	await trim(cacheName, max);
}

/**
 * Where a navigation that cannot reach the network and has no saved copy lands. A redirect, not
 * the page itself at the requested address: the page's script URLs are relative to where it
 * was rendered, so it only loads correctly at /offline.
 */
function offlineRedirect(url: URL): Response {
	const from = url.pathname + url.search;
	return Response.redirect(`${OFFLINE_PATH}?from=${encodeURIComponent(from)}`, 302);
}

async function navigate(event: FetchEvent, url: URL): Promise<Response> {
	const privatePath = isPrivatePath(url.pathname);
	try {
		const preloaded = (await event.preloadResponse) as Response | undefined;
		const response = preloaded ?? (await fetch(event.request));
		if (!privatePath && isStorable(response)) {
			event.waitUntil(store(PAGES, MAX_PAGES, event.request, response.clone()));
		}
		return response;
	} catch {
		if (url.pathname === OFFLINE_PATH) {
			const offline = await caches.match(OFFLINE_PATH, { cacheName: SHELL });
			if (offline) return offline;
		}
		if (!privatePath) {
			const saved =
				(await caches.match(event.request, { cacheName: PAGES, ignoreVary: true })) ??
				(PRECACHED.has(url.pathname)
					? await caches.match(url.pathname, { cacheName: SHELL })
					: undefined);
			if (saved) return saved;
		}
		return offlineRedirect(url);
	}
}

async function cacheFirst(request: Request, url: URL): Promise<Response> {
	const shelled = PRECACHED.has(url.pathname)
		? await caches.match(url.pathname, { cacheName: SHELL })
		: undefined;
	if (shelled) return shelled;
	const saved = await caches.match(request, { cacheName: MEDIA });
	if (saved) return saved;
	const response = await fetch(request);
	if (isStorable(response)) await store(MEDIA, MAX_MEDIA, request, response.clone());
	return response;
}

/** Images that can change in place (avatars, static photos): the saved one now, a fresh one next time. */
async function staleWhileRevalidate(event: FetchEvent): Promise<Response> {
	const saved = await caches.match(event.request, { cacheName: MEDIA });
	const fresh = fetch(event.request).then(async (response) => {
		if (isStorable(response)) await store(MEDIA, MAX_MEDIA, event.request, response.clone());
		return response;
	});
	if (saved) {
		event.waitUntil(fresh.catch(() => undefined));
		return saved;
	}
	return fresh;
}

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;

	if (request.mode === 'navigate') {
		event.respondWith(navigate(event, url));
		return;
	}

	if (isPrivatePath(url.pathname) || request.headers.has('range')) return;

	if (PRECACHED.has(url.pathname) || url.pathname.startsWith('/_app/immutable/')) {
		event.respondWith(cacheFirst(request, url));
		return;
	}

	if (/^\/(avatars|images|icons)\//.test(url.pathname)) {
		event.respondWith(staleWhileRevalidate(event));
	}
	// Everything else, SvelteKit's __data.json and version.json among them, is network only.
});

// --- Push --------------------------------------------------------------------------------------

interface PushPayload {
	title: string;
	body: string;
	url: string;
	tag?: string;
}

const MAX_TITLE = 120;
const MAX_BODY = 400;

function text(value: unknown, max: number): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : undefined;
}

/** Only same-origin paths are opened, so a payload can never send someone to another site. */
function safePath(value: unknown): string {
	if (typeof value !== 'string') return '/notifications';
	try {
		const url = new URL(value, self.location.origin);
		return url.origin === self.location.origin ? `${url.pathname}${url.search}${url.hash}` : '/notifications';
	} catch {
		return '/notifications';
	}
}

function parsePayload(data: PushMessageData | null): PushPayload {
	let raw: unknown = null;
	try {
		raw = data?.json();
	} catch {
		raw = null;
	}
	const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
	return {
		title: text(o.title, MAX_TITLE) ?? 'Dog Park',
		body: text(o.body, MAX_BODY) ?? 'You have something new.',
		url: safePath(o.url),
		tag: text(o.tag, 64)
	};
}

/** The app icon's badge, where the platform has one: the number of notifications showing. */
async function updateBadge(): Promise<void> {
	const nav = self.navigator as WorkerNavigator & {
		setAppBadge?: (n?: number) => Promise<void>;
		clearAppBadge?: () => Promise<void>;
	};
	if (!nav.setAppBadge) return;
	const count = (await self.registration.getNotifications()).length;
	await (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.())?.catch(() => {});
}

self.addEventListener('push', (event) => {
	const payload = parsePayload(event.data);
	event.waitUntil(
		(async () => {
			await self.registration.showNotification(payload.title, {
				body: payload.body,
				tag: payload.tag,
				icon: '/icons/icon-192.png',
				// Android draws only the badge's shape, in one colour, in the status bar.
				badge: '/icons/badge-96.png',
				data: { url: payload.url }
			});
			await updateBadge();
		})()
	);
});

self.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const data: unknown = event.notification.data;
	const path = safePath(data && typeof data === 'object' ? (data as { url?: unknown }).url : undefined);
	event.waitUntil(
		(async () => {
			await updateBadge();
			const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
			const target = new URL(path, self.location.origin).href;
			// A window already on the page, then any open window, which moves there without
			// reloading, then a new window.
			const exact = windows.find((w) => w.url === target);
			if (exact) return exact.focus();
			const open = windows[0];
			if (open) {
				open.postMessage({ type: 'dogpark:open', path });
				return open.focus();
			}
			return self.clients.openWindow(target);
		})()
	);
});

self.addEventListener('notificationclose', (event) => {
	event.waitUntil(updateBadge());
});
