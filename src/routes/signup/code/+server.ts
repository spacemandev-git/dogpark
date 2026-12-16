/**
 * One single-use invite code for our PDS, for a name and a passed Turnstile check
 * (`#lib/server/signup/code.ts`). Platform only, and only when sign-up runs on Turnstile.
 * The password never comes here: a body with one is refused.
 */

import { error, json } from '@sveltejs/kit';
import { mintCode, signupMode } from '#lib/server/signup/index.ts';
import type { RequestHandler } from './$types';

const STATUS: Record<string, number> = { 'too-many': 429, 'full-today': 429, 'needs-approval': 403, 'pds-unreachable': 502, unreachable: 502, 'name-taken': 409 };

export const POST: RequestHandler = async ({ request, locals, getClientAddress }) => {
	if (locals.site.kind !== 'platform' || signupMode !== 'turnstile') error(404, 'Not found');
	const text = await request.text();
	const result = await mintCode(text, getClientAddress());
	if (!result.ok) return json({ error: result.reason }, { status: STATUS[result.reason] ?? 400 });
	return json({ code: result.code, handle: result.handle }, { headers: { 'cache-control': 'no-store' } });
};
