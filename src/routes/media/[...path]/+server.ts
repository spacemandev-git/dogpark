/**
 * Everything under /media belongs to the social API (packages/api), mounted by
 * #lib/server/social/mount.ts. Every method the API uses goes there; SvelteKit answers HEAD from GET.
 */

import { socialRequest } from '#lib/server/social/mount.ts';
import type { RequestHandler } from './$types';

const handler: RequestHandler = (event) => socialRequest(event);

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
