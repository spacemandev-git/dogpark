/**
 * An account's picture: `/avatars/<accountId>?v=<avatar_version>` (build it with `avatarUrl`).
 * Pictures are public, like the name and bio beside them (/account says so), on every host, so the
 * community apps show them. A suspended account's is a 404, the same answer as for no picture.
 *
 * With the current `?v=` it is `immutable` for a year (a new upload gets a new version, so the URL
 * changes). Without `?v=`, or with a stale one, the current picture comes back with a short cache.
 */

import { error } from '@sveltejs/kit';
import { getAvatar } from '#lib/server/account/avatar.ts';
import { isUuid } from '#lib/server/core/accounts.ts';
import { sql } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url, request }) => {
	if (!isUuid(params.accountId)) error(404, 'Not found');
	const [account] = await sql<{ id: string; avatarVersion: number }[]>`
		SELECT id, avatar_version FROM accounts WHERE id = ${params.accountId} AND NOT is_suspended
	`;
	if (!account || account.avatarVersion <= 0) error(404, 'Not found');
	const avatar = await getAvatar(sql, account.id);
	if (!avatar) error(404, 'Not found');

	const etag = `"${account.id}-${account.avatarVersion}"`;
	const current = url.searchParams.get('v') === String(account.avatarVersion);
	const headers = new Headers({
		'Content-Type': avatar.contentType,
		'Content-Security-Policy': "default-src 'none'; sandbox",
		'Last-Modified': avatar.updatedAt.toUTCString(),
		ETag: etag,
		'Cache-Control': current ? 'public, max-age=31536000, immutable' : 'public, max-age=60, must-revalidate'
	});
	if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
	headers.set('Content-Length', String(avatar.bytes.byteLength));
	return new Response(avatar.bytes as Uint8Array<ArrayBuffer>, { headers });
};
