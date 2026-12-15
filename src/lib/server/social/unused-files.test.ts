/** The hourly sweep takes files nothing shows, and never one that was posted, even after its post is gone from the index. */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../db/testing.ts';
import { NEVER_POSTED_AFTER_MS, removeUnusedFiles } from './unused-files.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_unused_files');
});
afterAll(() => t?.drop());

const NOW = 1_800_000_000_000;
const OLD = NOW - NEVER_POSTED_AFTER_MS - 1;

async function sweep(): Promise<string[]> {
	const removed: string[] = [];
	await removeUnusedFiles(t.sql, { remove: async (ids) => void removed.push(...ids) }, NOW);
	if (removed.length > 0) await t.sql`DELETE FROM social_media WHERE id = ANY(${removed})`;
	return removed.sort();
}

test('removes the files of gone chats and uploads never posted, and keeps the rest', async () => {
	const file = (id: string, scope: string, scopeId: string, at = OLD, status = 'ready') =>
		t.sql`INSERT INTO social_media (id, owner_did, scope_kind, scope_id, created_at, status) VALUES (${id}, 'cat', ${scope}, ${scopeId}, ${at}, ${status})`;
	const carrying = (id: string) => JSON.stringify([{ id, kind: 'image' }]);

	await t.sql`INSERT INTO social_chats (id) VALUES ('chat')`;
	await t.sql`INSERT INTO social_groups (did, avatar_url, banner_url) VALUES ('g', '/media/avatar', '/media/banner')`;
	await t.sql`INSERT INTO social_channels (id, group_did) VALUES ('ch', 'g')`;
	await t.sql`INSERT INTO social_posts (uri, group_did, seq, author_did, media) VALUES ('p', 'g', 1, 'cat', ${carrying('in_post')})`;
	await t.sql`INSERT INTO social_comments (uri, post_uri, group_did, author_did, media) VALUES ('c', 'p', 'g', 'cat', ${carrying('in_comment')})`;
	await t.sql`INSERT INTO social_channel_messages (uri, channel_id, seq, group_did, author_did, media) VALUES ('m', 'ch', 1, 'g', 'cat', ${carrying('in_message')})`;
	await t.sql`INSERT INTO social_events (uri, group_did, banner_url) VALUES ('e', 'g', '/media/event')`;
	await Promise.all([
		file('in_post', 'group', 'g'), file('in_comment', 'group', 'g'), file('in_message', 'group', 'g'), file('event', 'group', 'g'),
		file('avatar', 'profile', ''), file('banner', 'group', 'g'),
		file('chat_kept', 'chat', 'chat'), file('chat_gone', 'chat', 'no-such-chat', NOW),
		file('just_attached', 'group', 'g', NOW - 1000), file('abandoned', 'group', 'g'), file('abandoned_picture', 'profile', ''),
		file('failed', 'group', 'g', OLD, 'failed')
	]);

	expect(await sweep()).toEqual(['abandoned', 'abandoned_picture', 'chat_gone', 'failed']);

	// The index lost the group, and its records may bring it back: what was posted there stays.
	await t.sql`DELETE FROM social_groups`;
	await t.sql`DELETE FROM social_comments`;
	await t.sql`DELETE FROM social_events`;
	expect(await sweep()).toEqual([]);
});
