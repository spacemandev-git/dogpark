/**
 * The web app's service worker: shows push notifications and opens the right page when one is
 * tapped. It caches nothing. SvelteKit builds it but does not register it (`serviceWorker.register:
 * false` in vite.config.ts): the app registers it only when the person turns push on
 * (`serviceWorker` in lib/data/platform.ts).
 *
 * Expected push payload (JSON): { title: string, body?: string, url?: string, tag?: string }.
 * The payload comes from our server through the browser's push service, but is still checked here.
 */

// The WebWorker lib types `self` as a plain worker; this file only ever runs as a service worker.
const sw = self as unknown as ServiceWorkerGlobalScope;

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

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(sw.clients.claim());
});

sw.addEventListener('push', (event) => {
  const p = parsePayload(event.data);
  event.waitUntil(
    sw.registration.showNotification(p.title, {
      body: p.body,
      tag: p.tag,
      icon: '/icon-192.png',
      badge: '/favicon-32.png',
      data: { url: p.url },
    }),
  );
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data: unknown = event.notification.data;
  const path = safePath(data && typeof data === 'object' ? (data as { url?: unknown }).url : undefined);
  event.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Prefer a tab that is already on the page, then any open tab, then a new window.
      const target = new URL(path, sw.location.origin).href;
      const exact = windows.find((w) => w.url === target);
      if (exact) return exact.focus();
      const any = windows[0];
      if (any) {
        await any.focus();
        return any.navigate(target);
      }
      return sw.clients.openWindow(target);
    })(),
  );
});
