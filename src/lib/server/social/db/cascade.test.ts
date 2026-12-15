/**
 * Removals take everything under them, by foreign key or by hand, and say so in changes; and the
 * foreign keys accept every order of writes the index sees (children before their parents where
 * there is no key).
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { recordingSink, withChanges } from './changes.ts';
import { removeChannel, removeChat, removeChatMember, removeCommentTree, removeEvent, removeGroup, removePost } from './cascade.ts';
import { checkChatId, dmChatIdOf, dmPairKey } from './chat-ids.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_cascade');
});
afterAll(() => t?.drop());

const count = async (table: string, where = 'true') => (await t.sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0]!.n;

async function seedGroup(g: string) {
	// In the order the reconciler might read them: roles, members, comments, channels and events before the group.
	await t.sql`INSERT INTO social_roles (group_did, role_id) VALUES (${g}, 'member')`;
	await t.sql`INSERT INTO social_memberships (group_did, member_did) VALUES (${g}, 'a'), (${g}, 'b')`;
	await t.sql`INSERT INTO social_group_invites (group_did, member_did) VALUES (${g}, 'c')`;
	await t.sql`INSERT INTO social_join_requests (group_did, member_did) VALUES (${g}, 'd')`;
	await t.sql`INSERT INTO social_comments (uri, post_uri, group_did) VALUES (${g + '/c1'}, ${g + '/p1'}, ${g}), (${g + '/orphan'}, ${g + '/never'}, ${g})`;
	await t.sql`INSERT INTO social_channels (id, group_did) VALUES (${g + '/ch'}, ${g})`;
	await t.sql`INSERT INTO social_events (uri, group_did) VALUES (${g + '/ev'}, ${g})`;
	// Then the group, and what needs it.
	await t.sql`INSERT INTO social_groups (did) VALUES (${g})`;
	await t.sql`INSERT INTO social_posts (uri, group_did, seq) VALUES (${g + '/p1'}, ${g}, 1)`;
	await t.sql`INSERT INTO social_poll_votes (post_uri, voter_did, group_did, option) VALUES (${g + '/p1'}, 'a', ${g}, 0)`;
	await t.sql`INSERT INTO social_channel_messages (uri, channel_id, seq, group_did) VALUES (${g + '/m1'}, ${g + '/ch'}, 1, ${g})`;
	await t.sql`INSERT INTO social_channel_reads (channel_id, member_did) VALUES (${g + '/ch'}, 'a')`;
	await t.sql`INSERT INTO social_rsvps (event_uri, attendee_did, status) VALUES (${g + '/ev'}, 'a', 'going')`;
	await t.sql`INSERT INTO social_tickets (event_uri, attendee_did) VALUES (${g + '/ev'}, 'a')`;
}

describe('removeGroup', () => {
	test('takes everything under the group, by key and by hand, and nothing of another group', async () => {
		await seedGroup('g1');
		await seedGroup('g2');
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => removeGroup(tx, c, 'g1'))).toBe(true);
		for (const [table, col] of [
			['social_groups', 'did'], ['social_roles', 'group_did'], ['social_memberships', 'group_did'], ['social_group_invites', 'group_did'],
			['social_join_requests', 'group_did'], ['social_posts', 'group_did'], ['social_poll_votes', 'group_did'], ['social_comments', 'group_did'],
			['social_channels', 'group_did'], ['social_channel_messages', 'group_did'], ['social_events', 'group_did']
		]) {
			expect({ table, g1: await count(table!, `${col} = 'g1'`) }).toEqual({ table, g1: 0 });
			expect({ table, g2: (await count(table!, `${col} = 'g2'`)) > 0 }).toEqual({ table, g2: true });
		}
		expect(await count('social_channel_reads', `channel_id = 'g1/ch'`)).toBe(0);
		expect(await count('social_rsvps', `event_uri = 'g1/ev'`)).toBe(0);
		expect(await count('social_tickets', `event_uri = 'g1/ev'`)).toBe(0);
		expect(await count('social_tickets', `event_uri = 'g2/ev'`)).toBe(1);
		const tables = new Set(sink.all().map((c) => c.table));
		for (const table of ['group', 'role', 'membership', 'group_invite', 'join_request', 'post', 'poll_vote', 'comment', 'channel', 'channel_message', 'channel_read', 'event', 'rsvp', 'ticket']) {
			expect(tables.has(table as never)).toBe(true);
		}
		expect(sink.all()).toContainEqual({ table: 'membership', groupDid: 'g1', did: 'a' });
		expect(sink.all()).toContainEqual({ table: 'ticket', eventUri: 'g1/ev' });
	});
});

describe('removePost and removeCommentTree', () => {
	test('a post takes its comments and votes', async () => {
		await seedGroup('g3');
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => removePost(tx, c, 'g3/p1'))).toBe('g3');
		expect(await count('social_posts', `uri = 'g3/p1'`)).toBe(0);
		expect(await count('social_comments', `post_uri = 'g3/p1'`)).toBe(0);
		expect(await count('social_poll_votes', `post_uri = 'g3/p1'`)).toBe(0);
		expect(sink.all()).toContainEqual({ table: 'poll_vote', groupDid: 'g3', postUri: 'g3/p1' });
		// Comments that arrived without their post go too.
		expect(await withChanges(t.sql, sink, (tx, c) => removePost(tx, c, 'g3/never'))).toBeNull();
		expect(await count('social_comments', `post_uri = 'g3/never'`)).toBe(0);
	});

	test('a comment takes every reply under it, even a loop, and the count follows', async () => {
		await t.sql`INSERT INTO social_groups (did) VALUES ('g4')`;
		await t.sql`INSERT INTO social_posts (uri, group_did, seq, comment_count) VALUES ('g4/p', 'g4', 1, 6)`;
		await t.sql`
			INSERT INTO social_comments (uri, post_uri, parent_uri, group_did) VALUES
				('r', 'g4/p', '', 'g4'), ('r1', 'g4/p', 'r', 'g4'), ('r11', 'g4/p', 'r1', 'g4'), ('r2', 'g4/p', 'r', 'g4'),
				('loop', 'g4/p', 'r11', 'g4'), ('other', 'g4/p', '', 'g4')
		`;
		// A malformed record makes the root a reply to its own descendant.
		await t.sql`UPDATE social_comments SET parent_uri = 'loop' WHERE uri = 'r'`;
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => removeCommentTree(tx, c, 'r'))).toBe(5);
		expect((await t.sql`SELECT uri FROM social_comments WHERE post_uri = 'g4/p'`).map((r) => r.uri)).toEqual(['other']);
		const [p] = await t.sql`SELECT comment_count FROM social_posts WHERE uri = 'g4/p'`;
		expect(p!.commentCount).toBe(1);
		expect(sink.all()).toContainEqual({ table: 'post', groupDid: 'g4', postUri: 'g4/p' });
		expect(await withChanges(t.sql, sink, (tx, c) => removeCommentTree(tx, c, 'missing'))).toBe(0);
	});
});

describe('channels and events', () => {
	test('a channel takes its messages and read markers; an event its RSVPs and tickets', async () => {
		await seedGroup('g5');
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => removeChannel(tx, c, 'g5/ch'))).toBe(true);
		expect(await count('social_channel_messages', `channel_id = 'g5/ch'`)).toBe(0);
		expect(await count('social_channel_reads', `channel_id = 'g5/ch'`)).toBe(0);
		expect(await withChanges(t.sql, sink, (tx, c) => removeEvent(tx, c, 'g5/ev'))).toBe(true);
		expect(await count('social_rsvps', `event_uri = 'g5/ev'`)).toBe(0);
		expect(await count('social_tickets', `event_uri = 'g5/ev'`)).toBe(0);
		expect(sink.all()).toContainEqual({ table: 'channel_read', channelId: 'g5/ch' });
		expect(sink.all()).toContainEqual({ table: 'rsvp', eventUri: 'g5/ev' });
		expect(await withChanges(t.sql, sink, (tx, c) => removeEvent(tx, c, 'g5/ev'))).toBe(false);
	});

	test('a ticket cannot outlive its RSVP, but either may be written first in a transaction', async () => {
		await t.sql`INSERT INTO social_events (uri, group_did) VALUES ('e6', 'g6')`;
		await t.sql.begin(async (tx) => {
			await tx`INSERT INTO social_tickets (event_uri, attendee_did) VALUES ('e6', 'a')`;
			await tx`INSERT INTO social_rsvps (event_uri, attendee_did, status) VALUES ('e6', 'a', 'going')`;
		});
		await t.sql`DELETE FROM social_rsvps WHERE event_uri = 'e6' AND attendee_did = 'a'`;
		expect(await count('social_tickets', `event_uri = 'e6'`)).toBe(0);
		await expect(t.sql`INSERT INTO social_tickets (event_uri, attendee_did) VALUES ('e6', 'nobody')`).rejects.toThrow();
	});
});

describe('chats', () => {
	async function seedChat(id: string) {
		await t.sql`INSERT INTO social_chats (id, kind) VALUES (${id}, 'group')`;
		await t.sql.begin(async (tx) => {
			// Keys before members: the key's foreign key is checked at commit.
			await tx`INSERT INTO social_chat_keys (chat_id, epoch, recipient_did) VALUES (${id}, 1, 'a'), (${id}, 1, 'b'), (${id}, 2, 'b')`;
			await tx`INSERT INTO social_chat_members (chat_id, member_did) VALUES (${id}, 'a'), (${id}, 'b')`;
		});
		await t.sql`INSERT INTO social_chat_messages (chat_id, seq) VALUES (${id}, 1)`;
		await t.sql`INSERT INTO social_chat_sends (chat_id, sender_did, client_id, seq) VALUES (${id}, 'a', 'x', 1)`;
	}

	test('taking someone out takes every key sealed to them in that chat, and no one else’s', async () => {
		await seedChat('chat-0001');
		await seedChat('chat-0002');
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => removeChatMember(tx, c, 'chat-0001', 'b'))).toBe(true);
		expect(await count('social_chat_keys', `chat_id = 'chat-0001' AND recipient_did = 'b'`)).toBe(0);
		expect(await count('social_chat_keys', `chat_id = 'chat-0001' AND recipient_did = 'a'`)).toBe(1);
		expect(await count('social_chat_keys', `chat_id = 'chat-0002' AND recipient_did = 'b'`)).toBe(2);
		expect(sink.all()).toEqual([
			{ table: 'chat_member', chatId: 'chat-0001', did: 'b' },
			{ table: 'chat_key', chatId: 'chat-0001', did: 'b' }
		]);
		expect(await withChanges(t.sql, sink, (tx, c) => removeChatMember(tx, c, 'chat-0001', 'b'))).toBe(false);
	});

	test('a chat takes everything in it', async () => {
		await t.sql`INSERT INTO social_dm_index (pair_key, chat_id) VALUES ('a#b', 'chat-0002')`;
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => removeChat(tx, c, 'chat-0002'))).toBe(true);
		for (const table of ['social_chat_members', 'social_chat_keys', 'social_chat_messages', 'social_chat_sends', 'social_dm_index']) {
			expect({ table, n: await count(table, `chat_id = 'chat-0002'`) }).toEqual({ table, n: 0 });
		}
		expect(sink.all()).toContainEqual({ table: 'chat_key', chatId: 'chat-0002', did: 'a' });
		expect(sink.all()).toContainEqual({ table: 'chat_message', chatId: 'chat-0002' });
	});
});

describe('chat IDs', () => {
	const a = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
	const b = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';

	test('a direct message has the one ID its two members give', () => {
		const id = dmChatIdOf(a, b)!;
		expect(id.startsWith('dm-')).toBe(true);
		expect(dmChatIdOf(b, a)).toBe(id);
		expect(checkChatId(id, 'dm', [a, b])).toBeNull();
		expect(checkChatId(id, 'dm', [b, a])).toBeNull();
		expect(checkChatId(dmChatIdOf(a, 'did:plc:cccccccccccccccccccccccc')!, 'dm', [a, b])).toBe('Invalid chat ID.');
		expect(checkChatId(id, 'dm', [a, b, 'did:plc:c'])).not.toBeNull();
		expect(checkChatId(id, 'dm', [a, a])).not.toBeNull();
		expect(dmChatIdOf(a, a)).toBeNull();
		expect(dmPairKey(b, a)).toBe(`${a}#${b}`);
	});

	test('a group chat never takes a dm- ID, and a dm never another', () => {
		expect(checkChatId('0a1b2c3d-4e5f-6789-abcd-ef0123456789', 'group', [a, b])).toBeNull();
		expect(checkChatId(dmChatIdOf(a, b)!, 'group', [a, b])).toBe('Invalid chat ID.');
		expect(checkChatId('0a1b2c3d-4e5f-6789-abcd-ef0123456789', 'dm', [a, b])).toBe('Invalid chat ID.');
		expect(checkChatId('short', 'group', [a, b])).toBe('Invalid chat ID.');
		expect(checkChatId('0a1b2c3d-4e5f', 'channel', [a, b])).toBe('A chat is a dm or a group.');
	});
});
