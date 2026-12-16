/** `GET /start/available?slug=`: whether an address is free, for the form as someone types. Signed in only. */

import { json } from '@sveltejs/kit';
import { anyoneMayStart } from '#lib/server/config.ts';
import { requirePlatform } from '#lib/server/guards.ts';
import { communities } from '#lib/server/site.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requirePlatform(event);
	if (!event.locals.user) return json({ ok: false, reason: 'signed-out' }, { status: 401 });
	if (!anyoneMayStart && !event.locals.user.isSiteAdmin) return json({ ok: false, reason: 'forbidden' }, { status: 403 });
	const slug = (event.url.searchParams.get('slug') ?? '').slice(0, 64);
	return json(await communities().slugAvailable(slug), { headers: { 'Cache-Control': 'no-store' } });
};
