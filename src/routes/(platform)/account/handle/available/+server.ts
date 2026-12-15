/**
 * As someone types a name on /account: what the handle would be and whether it is free for them.
 * The same checks the change makes first (`precheck`), so the answer cannot disagree with it.
 */

import { error, json } from '@sveltejs/kit';
import { requireUser } from '#lib/server/guards.ts';
import { precheck } from '#lib/server/handles/change.ts';
import { changeDeps } from '#lib/server/handles/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	if (event.locals.site.kind !== 'platform') error(404, 'Not found');
	const user = requireUser(event);
	const communityId = event.url.searchParams.get('community') ?? '';
	const label = (event.url.searchParams.get('label') ?? '').trim().toLowerCase().slice(0, 63);
	if (!/^[0-9a-f-]{36}$/i.test(communityId) || !label) error(400, 'community and label are required');
	const result = await precheck(changeDeps(), user.did, { kind: 'community', communityId, label });
	if (result.ok) {
		const mine = result.handle === user.handle;
		return json({ ok: !mine, handle: result.handle, message: mine ? 'This is your handle now.' : `${result.handle} is free.` });
	}
	return json({ ok: false, handle: result.handle ?? null, message: result.message });
};
