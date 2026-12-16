/**
 * `/remote/<home host>/…`: another deployment's API and files, for a signed-in member here, passed
 * on by the social API (packages/api/src/federation/app). Mounted like /api.
 */

import { socialRequest } from '#lib/server/social/mount.ts';
import type { RequestHandler } from './$types';

const handler: RequestHandler = (event) => socialRequest(event);

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
