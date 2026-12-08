/**
 * The web app's service worker, which is what makes Dog Park an installable app: it keeps the
 * built app on the device so it opens without a network, shows push notifications, sets the app
 * icon's badge, and opens the right page when a notification is tapped. The app registers it on
 * every load (lib/data/pwa.svelte.ts); SvelteKit builds it but does not register it itself.
 *
 * Only the app's own build and static files are cached. Nothing a person can read is: API answers,
 * media and map tiles are private, and a shared computer must not keep one person's for the next.
 * Pages are fetched from the network first, so a deploy shows at once; the cached page is used
 * only when there is no network.
 *
 * Expected push payload (JSON): { title: string, body?: string, url?: string, tag?: string }.
 * The payload comes from our server through the browser's push service, but is still checked here.
 */

import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self as sw } from '$app/service-worker';

const CACHE = `dogpark-app-${version}`;
/** The page every app URL serves: apps/api answers each one with this file. */
const SHELL = '/index.html';
/** Paths the API owns. Kept in step with `RESERVED_PREFIXES` in apps/api/src/app.ts. */
const SERVER_PATHS = ['/api', '/auth', '/media', '/map', '/xrpc', '/oauth', '/.well-known', '/livez', '/healthz'];
/** The build's fingerprinted files and the static ones (icons, manifest). Paths are from the site root. */
const ASSETS = [...immutable, ...assets].map(({ path }) => `/${String(path).replace(/^\//, '')}`);
const PRECACHED = new Set(ASSETS);
/** In development `immutable` is empty and Vite serves everything fresh; caching would only get in the way. */
const CACHING = immutable.length > 0;

interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

const MAX_TITLE = 120;
const MAX_BODY = 400;

function str(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : undefined;
}

/** Only same-origin paths are opened, so a payload can never send someone to another site. */
function safePath(value: unknown): string {
  if (typeof value !== 'string') return '/';
  try {
    const url = new URL(value, sw.location.origin);
    return url.origin === sw.location.origin ? `${url.pathname}${url.search}${url.hash}` : '/';
  } catch {
    return '/';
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
    title: str(o.title, MAX_TITLE) ?? 'Dog Park',
    body: str(o.body, MAX_BODY) ?? 'You have something new.',
    url: safePath(o.url),
    tag: str(o.tag, 64),
  };
}

const isServerPath = (path: string) => SERVER_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

// ----- Install and update -----------------------------------------------------------------------

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      if (CACHING) {
        const cache = await caches.open(CACHE);
        // One by one, not `addAll`: a file that fails leaves the rest cached instead of none.
        await Promise.allSettled([...ASSETS, SHELL].map((path) => cache.add(new Request(path, { cache: 'reload' }))));
      }
      await sw.skipWaiting();
    })(),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('dogpark-') && key !== CACHE) await caches.delete(key);
      // Lets a page's request start while this worker is still waking up.
      if (CACHING) await sw.registration.navigationPreload?.enable().catch(() => {});
      await sw.clients.claim();
    })(),
  );
});

// ----- Fetch ------------------------------------------------------------------------------------

async function page(event: FetchEvent): Promise<Response> {
  try {
    const preloaded = (await event.preloadResponse) as Response | undefined;
    const response = preloaded ?? (await fetch(event.request));
    if (response.ok && response.headers.get('Content-Type')?.startsWith('text/html')) {
      // Every app URL is the same page, so the newest copy of it is the shell for next time offline.
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put(SHELL, copy)));
    }
    return response;
  } catch {
    return (await caches.match(SHELL)) ?? Response.error();
  }
}

async function asset(request: Request): Promise<Response> {
  return (await caches.match(request)) ?? fetch(request);
}

sw.addEventListener('fetch', (event) => {
  if (!CACHING) return;
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin || isServerPath(url.pathname)) return;
  if (request.mode === 'navigate') event.respondWith(page(event));
  else if (PRECACHED.has(url.pathname)) event.respondWith(asset(request));
});

// ----- Push -------------------------------------------------------------------------------------

/** The app icon's badge, where the platform has one: the number of Dog Park notifications showing. */
async function updateBadge(): Promise<void> {
  const nav = sw.navigator as WorkerNavigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (!nav.setAppBadge) return;
  const count = (await sw.registration.getNotifications()).length;
  await (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.())?.catch(() => {});
}

sw.addEventListener('push', (event) => {
  const p = parsePayload(event.data);
  event.waitUntil(
    (async () => {
      await sw.registration.showNotification(p.title, {
        body: p.body,
        tag: p.tag,
        icon: '/icon-192.png',
        // Android draws only the badge's shape, in one colour, in the status bar.
        badge: '/badge-96.png',
        data: { url: p.url },
      });
      await updateBadge();
    })(),
  );
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data: unknown = event.notification.data;
  const path = safePath(data && typeof data === 'object' ? (data as { url?: unknown }).url : undefined);
  event.waitUntil(
    (async () => {
      await updateBadge();
      const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const target = new URL(path, sw.location.origin).href;
      // Prefer a window already on the page, then any open window, which moves there without
      // reloading (lib/data/pwa.svelte.ts listens), then a new window.
      const exact = windows.find((w) => w.url === target);
      if (exact) return exact.focus();
      const any = windows[0];
      if (any) {
        any.postMessage({ type: 'dogpark:open', path });
        return any.focus();
      }
      return sw.clients.openWindow(target);
    })(),
  );
});

sw.addEventListener('notificationclose', (event) => {
  event.waitUntil(updateBadge());
});
