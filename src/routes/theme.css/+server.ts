/**
 * This host's colors as a stylesheet, linked from `app.html` so they apply before the first
 * paint: the community's palettes from its accent, Dog Park's on the platform. The page background
 * follows the person's theme choice on this device (a cookie the app sets), or the system's.
 */

import { THEME_COOKIE, isThemeChoice, themeCss } from '#lib/social/theme/tokens.ts';
import { DEFAULT_ACCENT } from '@dogpark/shared/theme';
import { createHash } from 'node:crypto';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals, cookies, request }) => {
	const accent = locals.site.kind === 'community' ? locals.site.community.brand.accent : DEFAULT_ACCENT;
	const stored = cookies.get(`__Host-${THEME_COOKIE}`) ?? cookies.get(THEME_COOKIE);
	const choice = isThemeChoice(stored) ? stored : 'system';
	// The platform's own pages have their own stylesheet; only the app root's variables apply there.
	const css = themeCss(accent, choice, locals.site.kind === 'community');
	const etag = `"${createHash('sha256').update(css).digest('base64url').slice(0, 16)}"`;
	const headers = { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Cookie' };
	if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
	return new Response(css, { headers });
};
