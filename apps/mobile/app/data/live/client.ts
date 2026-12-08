/**
 * The app's one `DogPark` client (`@dogpark/client-core`), created once with the NativeScript
 * platform and the SpacetimeDB connector. The operating system's NFKC normalizer and secure random
 * source are installed before the client exists, so no key is ever made or opened without them.
 */

import { createDogPark } from '@dogpark/client-core';
import { connectRealtime } from '@dogpark/stdb';
import { installNativeCrypto } from '../../lib/native/crypto-native.ts';
import { setMediaResolver } from '../media.ts';
import { nativeClientPlatform } from './platform.ts';

/** The API origin, fixed at build time (see webpack.config.js). */
export const API_URL: string = __API_URL__;

installNativeCrypto();

export const dp = createDogPark({ platform: nativeClientPlatform, apiBaseUrl: API_URL, connectRealtime });

// Native image views send no cookie, so media URLs carry the current media token (`?t=`).
let withToken: (url: string) => string = (url) => url;
dp.media.src.subscribe((fn) => (withToken = fn));
setMediaResolver({
  src: (url) => withToken(url),
  byId: (id, thumb) => dp.media.url(id, thumb),
  embedImage: (url) => withToken(dp.media.embedImageUrl(url)),
});

/** Media links carry a token that lasts four hours; renewing `me` hourly keeps images loading. */
const REFRESH_ME_MS = 60 * 60_000;
let started = false;

/** Restores the stored session and connects. Safe to call more than once. */
export function startClient(): void {
  if (started) return;
  started = true;
  void dp.init().catch((error: unknown) => console.error(`Dog Park could not start: ${error instanceof Error ? error.message : String(error)}`));
  setInterval(() => {
    if (dp.session.current.status === 'signedIn') void dp.session.refreshMe().catch(() => undefined);
  }, REFRESH_ME_MS);
}
