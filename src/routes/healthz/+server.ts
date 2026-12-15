import { socialEnabled } from '#lib/server/config.ts';
import { sql } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

/**
 * Up, and able to reach the database. Fly checks this. The second line says where the social
 * space is (off, idle, starting, ready, failed); it never decides the status, so the site stays
 * in service while the social space is off, starting or broken.
 */
export const GET: RequestHandler = async () => {
	const social = socialEnabled
		? await import('#lib/server/social/runtime.ts').then(
				(runtime) => runtime.socialStatus(),
				() => 'failed'
			)
		: 'off';
	const headers = { 'Cache-Control': 'no-store' };
	try {
		await sql`SELECT 1`;
		return new Response(`ok\nsocial: ${social}`, { headers });
	} catch {
		return new Response(`database unreachable\nsocial: ${social}`, { status: 503, headers });
	}
};
