/**
 * Removes the files of chats that are gone. A chat goes when its last member leaves, inside the
 * hub's transaction, which cannot reach the object storage; after that nobody can open its files
 * and nothing else would ever delete them. So they are swept, which also covers a file that lands
 * just after the chat went and a crash in the middle.
 */

import type { Deps } from '@dogpark/api';
import type { Db } from '../db/client.ts';

export const CHAT_FILES_SWEEP_MS = 60 * 60 * 1000;

/** Returns how many files went. */
export async function removeFilesOfGoneChats(db: Db, media: Pick<Deps['media'], 'remove'>): Promise<number> {
	const rows = await db<{ id: string }[]>`
		SELECT m.id FROM social_media m
		 WHERE m.scope_kind = 'chat' AND NOT EXISTS (SELECT 1 FROM social_chats c WHERE c.id = m.scope_id)`;
	await media.remove(rows.map((r) => r.id));
	return rows.length;
}
