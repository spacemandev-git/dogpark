/**
 * Where media bytes are fetched from. Live, that is the API's `/media/:id` routes (same origin, so
 * the session cookie authorises the read); the fixture seam points it at bundled sample images.
 */
import { RAW_PATHS } from '@dogpark/shared';

export interface MediaResolver {
  full: (id: string) => string;
  thumb: (id: string) => string;
  /** A link preview's image, always fetched through the API's proxy so the viewer's IP never reaches the site. */
  embedImage: (url: string) => string;
}

let resolver: MediaResolver = { full: RAW_PATHS.media, thumb: RAW_PATHS.mediaThumb, embedImage: RAW_PATHS.embedImage };

/** Sets where media comes from and answers the previous resolver, so a caller can put it back. */
export function setMediaResolver(next: MediaResolver): MediaResolver {
  const previous = resolver;
  resolver = next;
  return previous;
}

export const mediaUrl = (id: string) => resolver.full(id);
export const mediaThumbUrl = (id: string) => resolver.thumb(id);
export const embedImageUrl = (url: string) => resolver.embedImage(url);
