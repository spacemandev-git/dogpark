/**
 * The one social client the social pages run on, created when this module first loads, and the
 * helpers screens use to read its stores. The API is mounted on the site's own origin (`/api`,
 * `/media`, `/map`), so its base URL is the page's origin and the site's session cookie goes with
 * every request.
 *
 * Browser only: it reads `location` as it loads. Only the social route group imports it, and that
 * group never renders on the server (`ssr = false` in `routes/(social)/+layout.ts`); no server
 * module may import it, directly or through another module.
 */

import { createSocialClient, type SocialClient } from '@dogpark/client';
import { connectRealtime } from '@dogpark/index';
import { fromStore, type Readable } from 'svelte/store';
import { setMediaResolver } from '../media.ts';
import { browserPlatform } from './platform.ts';

export const platform = browserPlatform();
export const social: SocialClient = createSocialClient({ platform, apiBaseUrl: location.origin, connectRealtime });

// The browser sends the session cookie with image requests itself, so `media.url` only makes the
// path absolute; going through `social.media` keeps one rule for every client.
setMediaResolver({
  full: (id) => social.media.url(id),
  thumb: (id) => social.media.url(id, true),
  embedImage: (url) => social.media.embedImageUrl(url),
});

let started: Promise<void> | null = null;

/** Restores the session (once) and connects. */
export function startClient(): Promise<void> {
  return (started ??= social.init());
}

/**
 * A social-client store as a rune-friendly value. It subscribes only while something on screen
 * reads `.current`, so building one costs nothing until it is shown.
 */
export function live<T>(store: Readable<T>): { readonly current: T } {
  return fromStore(store);
}
