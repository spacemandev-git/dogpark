/**
 * The social space's side of the installed app: keeps the browser's install prompt for the
 * Settings button (and the site's install card, which shares it), says whether this is the installed app (iPhone and iPad deliver push only to
 * that), keeps the app icon's badge at the unread count, follows a tapped notification to its page
 * without reloading, and says when the device is offline.
 *
 * The service worker is the site's one (`src/service-worker`), which SvelteKit registers; nothing
 * here registers another. `startPwa` runs from the site's root layout, so a tapped notification
 * moves an open window on any page, and the install prompt is kept wherever the visit began.
 */

import { goto } from '$app/navigation';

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
let keeping = false;

/**
 * Holds the browser's install prompt in this one place, for both ways of using it: the site's
 * install card (its own pages) and the Settings button (the social space, which shows no card).
 * One holder means a prompt used by one is gone from the other, never offered twice. Call as
 * early as possible: the browser offers the prompt once per page load. Safe to call again.
 */
export function keepInstallPrompt(): void {
  if (keeping) return;
  keeping = true;
  state.installed = standalone();
  addEventListener('beforeinstallprompt', (event) => {
    // Kept for the card and the Settings button instead of the browser's own mini-bar.
    event.preventDefault();
    state.prompt = event as InstallPromptEvent;
  });
  addEventListener('appinstalled', () => {
    state.prompt = null;
    state.installed = true;
  });
}

/** Call once, as early as possible: the install prompt is offered only once per page load. */
export function startPwa(): void {
  if (started) return;
  started = true;
  keepInstallPrompt();
  // `onLine` false is reliable; true only means some network is attached.
  state.offline = navigator.onLine === false;
  addEventListener('online', () => (state.offline = false));
  addEventListener('offline', () => (state.offline = true));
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
    try {
      await prompt.prompt();
      return (await prompt.userChoice).outcome === 'accepted';
    } catch {
      return false;
    }
  },
  /** The number on the app icon, where the platform shows one; zero clears it. */
  setBadge(count: number): void {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!nav.setAppBadge) return;
    void (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.())?.catch(() => {});
  },
};
