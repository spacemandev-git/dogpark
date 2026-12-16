/**
 * Media: uploads, processing (sharp, ffmpeg), private storage and serving. `app.ts` imports
 * `createMediaService` and `mediaRoutes`; the rest of the API reaches media only through
 * `MediaService`.
 */

import type { Deps, MediaService, RoutesPart } from '../context.ts';
import { createMediaRoutes } from './routes.ts';
import { createMediaCore, type MediaOptions } from './service.ts';

export function createMediaService(base: Omit<Deps, 'media'>, options?: MediaOptions): MediaService {
  return createMediaCore(base, options).service;
}

export const mediaRoutes: RoutesPart = (deps, auth) => createMediaRoutes(deps, auth);

export { createMediaCore, createMediaRoutes };
/** The one queue every picture the process decodes waits in: the site's own avatar and icon uploads too. */
export { imageQueue } from './process.ts';
export type { MediaOptions };
