/**
 * Tells this host's service worker how the host looks now (name, color, icon version), so it
 * fetches its stored offline page again when a community changes its look. The worker compares
 * the value with the one it stored and does nothing when they match.
 */

export interface Look {
  name: string;
  accent?: string;
  iconVersion?: number;
}

export function lookKey(look: Look): string {
  return JSON.stringify([look.name, look.accent ?? '', look.iconVersion ?? 0]);
}

export function reportLook(look: Look): void {
  if (!('serviceWorker' in navigator)) return;
  const key = lookKey(look);
  void navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage({ type: 'dogpark:look', look: key })).catch(() => {});
}
