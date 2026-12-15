/** This host's app icons (`/icons/192.png` and the rest), drawn for the community it names or for the platform. */

import { error } from '@sveltejs/kit';
import { iconResponse } from '#lib/components/pwa/site-icons.server.ts';
import type { IconKind } from '#lib/components/pwa/icons.server.ts';
import type { RequestHandler } from './$types';

const FILES: Record<string, IconKind> = {
	'192.png': 'any-192',
	'512.png': 'any-512',
	'maskable-192.png': 'maskable-192',
	'maskable-512.png': 'maskable-512',
	'badge.png': 'badge'
};

export const GET: RequestHandler = ({ params, locals, url }) => {
	const kind = FILES[params.file];
	if (!kind) error(404, 'Not found');
	return iconResponse(locals.site, kind, url);
};
