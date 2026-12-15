/**
 * The service worker that makes each host (a community's app, or the platform's site) an
 * installable app that opens offline. SvelteKit bundles and registers it (under `vite dev` too,
 * where UpdatePrompt lets each new one take over unasked). One worker per origin, so each
 * community's app has its own.
 *
 * What it keeps, all in caches named after the build version and deleted when a new version
 * takes over:
 *   - shell: the build's JS and CSS and the Latin font files. Fetched at install, served first.
 *   - offline: this host's /offline page with what it needs to look like the host (/theme.css,
 *     the icon). Rendered per host, so fetched rather than built: at install, and again whenever
 *     an open page reports a different look (`dogpark:look`: name, color, icon). The page holds
 *     nothing about the person (the root layout gives /offline no user) and is fetched without
 *     cookies. If it cannot be fetched the worker still installs; it tries again at the next look.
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
import { immutable } from '$app/manifest';
import { isPrivatePath } from './private-paths.ts';

const SHELL = `dogpark-shell-${version}`;
const PAGES = `dogpark-pages-${version}`;
const MEDIA = `dogpark-media-${version}`;
const OFFLINE = `dogpark-offline-${version}`;
const CURRENT = new Set([SHELL, PAGES, MEDIA, OFFLINE]);

const MAX_PAGES = 40;
const MAX_MEDIA = 120;

const OFFLINE_PATH = '/offline';
const THEME_PATH = '/theme.css';
/** Where the offline cache notes the look it was fetched for. */
const LOOK_KEY = '/__dogpark-look';

const withSlash = (path: string) => (path.startsWith('/') ? path : `/${path}`);

/**
 * Fonts come in one file per script subset (Cyrillic, Greek, Vietnamese …); only the Latin ones
 * are needed for every page, so only those are fetched up front. The rest are cached if used.
 */
const isUpfrontBuildFile = (path: string) =>
	/\.(js|css)$/.test(path) || (/\.woff2$/.test(path) && /-latin-(?!ext)/.test(path));

const PRECACHE = immutable.map((file) => withSlash(file.path)).filter(isUpfrontBuildFile);
const PRECACHED = new Set(PRECACHE);

/**
 * Fetches this host's /offline page, its stylesheet and its icon into the offline cache, and notes
 * the look they are for. Never throws: an offline page that could not be fetched now is fetched at
 * the next look an open page reports.
 */
async function refreshOffline(look: string): Promise<void> {
	try {
		// Without cookies: whoever is signed in, this is the public page.
		const get = (path: string) => fetch(path, { credentials: 'omit', cache: 'no-cache' });
		const [page, theme] = await Promise.all([get(OFFLINE_PATH), get(THEME_PATH)]);
		if (!page.ok || !theme.ok) return;
		const html = await page.clone().text();
		// The icon the page shows, with its version, so it draws offline too.
		const icons = [...new Set(html.match(/\/icons\/[\w-]+\.png\?v=[\w-]+/g) ?? [])];
		const iconResponses = await Promise.all(icons.map((path) => get(path).catch(() => null)));
		const cache = await caches.open(OFFLINE);
		await cache.put(OFFLINE_PATH, page);
		await cache.put(THEME_PATH, theme);
		for (const [i, response] of iconResponses.entries()) if (response?.ok) await cache.put(icons[i], response);
		await cache.put(LOOK_KEY, new Response(look));
	} catch {
		// No network, or the host did not answer: keep whatever copy there was.
	}
}

/** The look the stored offline page is for, or null when there is none yet. */
async function storedLook(): Promise<string | null> {
	const saved = await caches.match(LOOK_KEY, { cacheName: OFFLINE });
	return saved ? saved.text() : null;
}

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(SHELL);
			// Fetched without cookies: whoever installs it, the shell is the public one.
			// The offline page is fetched beside it, but may fail without failing the install.
			const offline = refreshOffline('');
			await Promise.all(
				PRECACHE.map(async (path) => {
					const response = await fetch(path, { credentials: 'omit', cache: 'no-cache' });
					if (!response.ok) throw new Error(`precache ${path}: ${response.status}`);
					await cache.put(path, response);
				})
			);
			await offline;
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
	const data = event.data as { type?: string; look?: unknown } | null;
	if (data?.type === 'SKIP_WAITING') void self.skipWaiting();
	// An open page says how the host looks now (name, color, icon): a change, or no stored copy
	// yet, means the offline page is fetched again.
	if (data?.type === 'dogpark:look' && typeof data.look === 'string' && data.look.length <= 400) {
		const look = data.look;
		event.waitUntil(storedLook().then((stored) => (stored === look ? undefined : refreshOffline(look))));
	}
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
			const offline = await caches.match(OFFLINE_PATH, { cacheName: OFFLINE });
			if (offline) return offline;
			return new Response('You are offline.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
		}
		if (!privatePath) {
			const saved = await caches.match(event.request, { cacheName: PAGES, ignoreVary: true });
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

/** The network, and the offline page's own copy when there is none (its stylesheet). */
async function networkFirst(request: Request, url: URL): Promise<Response> {
	try {
		return await fetch(request);
	} catch (error) {
		const saved = await caches.match(url.pathname, { cacheName: OFFLINE });
		if (saved) return saved;
		throw error;
	}
}

/** Images that can change in place (avatars, icons): the saved one now, a fresh one next time. */
async function staleWhileRevalidate(event: FetchEvent): Promise<Response> {
	const saved =
		(await caches.match(event.request, { cacheName: MEDIA })) ??
		(await caches.match(event.request, { cacheName: OFFLINE }));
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

	if (url.pathname === THEME_PATH) {
		event.respondWith(networkFirst(request, url));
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
		title: text(o.title, MAX_TITLE) ?? 'Notification',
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
				// This host's own icon: the community's, drawn per host (src/routes/icons).
				icon: '/icons/192.png',
				// Android draws only the badge's shape, in one color, in the status bar.
				badge: '/icons/badge.png',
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
