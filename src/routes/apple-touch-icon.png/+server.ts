/** The icon iOS puts on the Home Screen, for this host. */

import { iconResponse } from '#lib/components/pwa/site-icons.server.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals, url }) => iconResponse(locals.site, 'apple', url);
