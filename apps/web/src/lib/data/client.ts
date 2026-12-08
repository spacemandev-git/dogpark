/**
 * The one `DogPark` client the web app runs on, created when this module first loads, and the
 * helpers screens use to read its stores. The API serves this app from its own origin (the Vite
 * proxy does the same in development), so the API base URL is the page's origin and the session
 * cookie goes with every request.
 */

import { createDogPark, type DogPark } from '@dogpark/client-core';
import { connectRealtime } from '@dogpark/stdb';
import { fromStore, type Readable } from 'svelte/store';
import { setMediaResolver } from '../media.ts';
import { browserPlatform } from './platform.ts';

export const platform = browserPlatform();
export const dp: DogPark = createDogPark({ platform, apiBaseUrl: location.origin, connectRealtime });

// The browser sends the session cookie with image requests itself, so `media.url` only makes the
// path absolute; going through `dp.media` keeps one rule for every client.
setMediaResolver({
  full: (id) => dp.media.url(id),
  thumb: (id) => dp.media.url(id, true),
  embedImage: (url) => dp.media.embedImageUrl(url),
});

let started: Promise<void> | null = null;

/** Restores the session (once) and connects. */
export function startClient(): Promise<void> {
  return (started ??= dp.init());
}

/**
 * A client-core store as a rune-friendly value. It subscribes only while something on screen reads
 * `.current`, so building one costs nothing until it is shown.
 */
export function live<T>(store: Readable<T>): { readonly current: T } {
  return fromStore(store);
}
