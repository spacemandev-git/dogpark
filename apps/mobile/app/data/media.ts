/**
 * Media URLs for components. Media is never public: native image views send no cookie, so every
 * URL carries the short-lived media token from `GET /api/me` as `?t=`. client-core's `Media` builds
 * them (`dp.media.src` and `dp.media.url`); the live data layer installs it here with
 * `setMediaResolver`, and components call these functions.
 */

import type { MediaRef } from '@dogpark/shared';

export interface MediaResolver {
  /** A media path or URL the API gave (avatars, banners), made loadable. */
  src(url: string): string;
  /** The URL of a media item, or its thumbnail, by ID. */
  byId(id: string, thumb: boolean): string;
  /** The proxied, loadable URL of a link preview's image. */
  embedImage(url: string): string;
}

let resolver: MediaResolver | null = null;
let opener: ((m: MediaRef) => void) | null = null;

export function setMediaResolver(next: MediaResolver): void {
  resolver = next;
}

export function mediaSrc(url: string): string {
  return url && resolver ? resolver.src(url) : '';
}

export function mediaUrl(id: string, thumb = false): string {
  return id && resolver ? resolver.byId(id, thumb) : '';
}

export function embedImageUrl(url: string): string {
  return url && resolver ? resolver.embedImage(url) : '';
}

/** How tapping an attachment opens it; `nav/routes.ts` installs it (components cannot import routes). */
export function setMediaOpener(open: (m: MediaRef) => void): void {
  opener = open;
}

export function openMedia(m: MediaRef): void {
  opener?.(m);
}
