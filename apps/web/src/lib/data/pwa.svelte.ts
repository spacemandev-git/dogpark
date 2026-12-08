/**
 * Dog Park as an installed app: registers the service worker on every load, keeps the browser's
 * install prompt for the Settings button, says whether this is the installed app (iPhone and iPad
 * deliver push only to that), keeps the app icon's badge at the unread count, follows a tapped
 * notification to its page without reloading, and says when the device is offline.
 */

import { goto } from '$app/navigation';
import { serviceWorker } from './platform.ts';

/** Chromium's install prompt, which no TypeScript lib describes yet. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/**
 * - `available`: the browser will install it when asked (Chrome, Edge, Android).
 * - `ios`: Safari on iPhone or iPad, where installing is Share → Add to Home Screen.
 * - `installed`: this is the installed app.
 * - `unavailable`: this browser does not install web apps, or already has.
 */
export type InstallState = 'available' | 'ios' | 'installed' | 'unavailable';

const state = $state({ prompt: null as InstallPromptEvent | null, installed: false, offline: false });

function standalone(): boolean {
  return matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPadOS reports itself as a Mac; a touch screen gives it away. */
export function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

let started = false;

/** Call once, as early as possible: the install prompt is offered only once per page load. */
export function startPwa(): void {
  if (started) return;
  started = true;
  state.installed = standalone();
  // `onLine` false is reliable; true only means some network is attached.
  state.offline = navigator.onLine === false;
  addEventListener('online', () => (state.offline = false));
  addEventListener('offline', () => (state.offline = true));
  addEventListener('beforeinstallprompt', (event) => {
    // Kept for the Settings button instead of the browser's own mini-bar.
    event.preventDefault();
    state.prompt = event as InstallPromptEvent;
  });
  addEventListener('appinstalled', () => {
    state.prompt = null;
    state.installed = true;
  });
  const worker = serviceWorker();
  worker?.catch(() => {
    // Without a worker the site still works; it just cannot be installed or receive pushes.
  });
  navigator.serviceWorker?.addEventListener('message', (event: MessageEvent) => {
    const data: unknown = event.data;
    if (!data || typeof data !== 'object' || (data as { type?: unknown }).type !== 'dogpark:open') return;
    const path = (data as { path?: unknown }).path;
    // The worker only ever sends paths in this app, but a message is checked like any input.
    if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')) void goto(path);
  });
}

export const pwa = {
  get offline(): boolean {
    return state.offline;
  },
  /**
   * Resolves once the device has a network. The installed app opens from the cache with none, and
   * starting the client then would find no session and show the person as signed out.
   */
  online(): Promise<void> {
    if (navigator.onLine !== false) return Promise.resolve();
    return new Promise((resolve) => addEventListener('online', () => resolve(), { once: true }));
  },
  get install(): InstallState {
    if (state.installed) return 'installed';
    if (state.prompt) return 'available';
    return isIos() ? 'ios' : 'unavailable';
  },
  /** Shows the browser's install dialog. Answers whether the person installed. */
  async promptInstall(): Promise<boolean> {
    const prompt = state.prompt;
    if (!prompt) return false;
    // The browser allows one prompt per event.
    state.prompt = null;
    await prompt.prompt();
    return (await prompt.userChoice).outcome === 'accepted';
  },
  /** The number on the app icon, where the platform shows one; zero clears it. */
  setBadge(count: number): void {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!nav.setAppBadge) return;
    void (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.())?.catch(() => {});
  },
};
