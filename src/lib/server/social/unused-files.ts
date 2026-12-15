/**
 * Removes the stored files nothing will ever show again and nothing else would delete, so they do
 * not cost storage for good:
 *
 * - The files of chats that are gone. A chat goes when its last member leaves, inside the hub's
 *   transaction, which cannot reach the object storage. The sweep also covers a file that lands
 *   just after the chat went, and a crash in the middle.
 * - Uploads to a group or a new group's pictures that were never posted: someone attached a file
 *   and left, or its processing failed.
 *
 * A file is marked `used` the first time a sweep finds it in something, and a used file is never
 * swept: content can vanish from the index for a while and come back from its record, and bytes
 * cannot be rebuilt. Those go only when a route deletes what they were in.
 */

import type { Deps } from '@dogpark/api';
import type { Db } from '../db/client.ts';

export const UNUSED_FILES_SWEEP_MS = 60 * 60 * 1000;
/** Long enough for a post left open overnight, and for the reconciler to index one the API could not. */
export const NEVER_POSTED_AFTER_MS = 48 * 60 * 60 * 1000;

/** Returns how many files went. */
export async function removeUnusedFiles(db: Db, media: Pick<Deps['media'], 'remove'>, now: number): Promise<number> {
	// Marks first, in the same run: after days switched off, a posted file must not look abandoned.
	// Posts, comments and messages only ever carry their author's own uploads; a group's pictures
	// and an event's banner may have been set by someone else since.
	await db`
		WITH fresh AS (
			SELECT id, owner_did, '/media/' || id AS url FROM social_media WHERE NOT used AND scope_kind <> 'chat'
		)
		UPDATE social_media SET used = true WHERE id IN (
			SELECT f.id FROM fresh f JOIN social_posts p ON p.author_did = f.owner_did AND strpos(p.media, f.id) > 0
			UNION ALL
			SELECT f.id FROM fresh f JOIN social_comments c ON c.author_did = f.owner_did AND strpos(c.media, f.id) > 0
			UNION ALL
			SELECT f.id FROM fresh f JOIN social_channel_messages m ON m.author_did = f.owner_did AND strpos(m.media, f.id) > 0
			UNION ALL
			SELECT f.id FROM fresh f JOIN social_groups g ON g.avatar_url = f.url
			UNION ALL
			SELECT f.id FROM fresh f JOIN social_groups g ON g.banner_url = f.url
			UNION ALL
			SELECT f.id FROM fresh f JOIN social_events e ON e.banner_url = f.url
		)`;
	const rows = await db<{ id: string }[]>`
		SELECT m.id FROM social_media m
		 WHERE (m.scope_kind = 'chat' AND NOT EXISTS (SELECT 1 FROM social_chats c WHERE c.id = m.scope_id))
		    OR (m.scope_kind <> 'chat' AND NOT m.used AND m.created_at < ${now - NEVER_POSTED_AFTER_MS}::double precision)`;
	await media.remove(rows.map((r) => r.id));
	return rows.length;
}
