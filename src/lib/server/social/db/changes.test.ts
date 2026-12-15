/**
 * Changes are published once, after commit, and never for a transaction that rolled back; and
 * `mightAffect` ties each change to the views it can change.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { ChangeCollector, mightAffect, mightAffectUsers, noopSink, recordingSink, VIEW_DEPENDENCIES, withChanges, type Change } from './changes.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_changes');
});
afterAll(() => t?.drop());

describe('withChanges', () => {
	test('publishes everything touched once, after commit, de-duplicated, then runs the hooks', async () => {
		const sink = recordingSink();
		const order: string[] = [];
		const result = await withChanges(t.sql, { publish: (c) => (sink.publish(c), order.push('publish')) }, async (tx, changes) => {
			await tx`INSERT INTO social_users (did) VALUES ('did:plc:a')`;
			changes.touch({ table: 'user', did: 'did:plc:a' });
			changes.touch({ table: 'user', did: 'did:plc:a' }, { table: 'group', groupDid: 'g' });
			changes.afterCommit(() => order.push('hook'));
			// Nothing is published while the transaction is open.
			expect(sink.published).toHaveLength(0);
			return 42;
		});
		expect(result).toBe(42);
		expect(sink.published).toEqual([[{ table: 'user', did: 'did:plc:a' }, { table: 'group', groupDid: 'g' }]]);
		expect(order).toEqual(['publish', 'hook']);
		// The publish came after commit: another connection sees the row.
		const [row] = await t.sql`SELECT did FROM social_users WHERE did = 'did:plc:a'`;
		expect(row).toBeDefined();
	});

	test('publishes nothing and runs no hook when the transaction rolls back', async () => {
		const sink = recordingSink();
		let hooked = false;
		const failing = withChanges(t.sql, sink, async (tx, changes) => {
			await tx`INSERT INTO social_users (did) VALUES ('did:plc:b')`;
			changes.touch({ table: 'user', did: 'did:plc:b' });
			changes.afterCommit(() => (hooked = true));
			throw new Error('refused');
		});
		await expect(failing).rejects.toThrow('refused');
		expect(sink.published).toEqual([]);
		expect(hooked).toBe(false);
		expect(await t.sql`SELECT did FROM social_users WHERE did = 'did:plc:b'`).toHaveLength(0);
	});

	test('publishes nothing when the commit itself fails', async () => {
		const sink = recordingSink();
		await t.sql`INSERT INTO social_chats (id) VALUES ('chat-commit-1')`;
		// A deferred foreign key is checked at commit: a key for someone who is not in the chat.
		const failing = withChanges(t.sql, sink, async (tx, changes) => {
			await tx`INSERT INTO social_chat_keys (chat_id, epoch, recipient_did) VALUES ('chat-commit-1', 1, 'did:plc:nobody')`;
			changes.touch({ table: 'chat_key', chatId: 'chat-commit-1', did: 'did:plc:nobody' });
		});
		await expect(failing).rejects.toThrow();
		expect(sink.published).toEqual([]);
	});

	test('publishes no empty batch', async () => {
		const sink = recordingSink();
		await withChanges(t.sql, sink, async () => undefined);
		expect(sink.published).toEqual([]);
	});

	test('refuses a transaction, and a collector refuses touches once its transaction is over', async () => {
		await t.sql.begin(async (tx) => {
			await expect(withChanges(tx as never, noopSink, async () => 1)).rejects.toThrow('root client');
		});
		let kept: ChangeCollector | undefined;
		await withChanges(t.sql, noopSink, async (_tx, changes) => {
			kept = changes;
		});
		expect(() => kept!.touch({ table: 'user', did: 'x' })).toThrow();
	});

	test('a failing publish still runs the hooks and says the write was saved', async () => {
		let hooked = false;
		const failing = withChanges(
			t.sql,
			{
				publish() {
					throw new Error('hub down');
				}
			},
			async (tx, changes) => {
				await tx`INSERT INTO social_users (did) VALUES ('did:plc:c')`;
				changes.touch({ table: 'user', did: 'did:plc:c' });
				changes.afterCommit(() => (hooked = true));
			}
		);
		await expect(failing).rejects.toThrow('saved');
		expect(hooked).toBe(true);
		expect(await t.sql`SELECT did FROM social_users WHERE did = 'did:plc:c'`).toHaveLength(1);
	});
});

describe('mightAffect', () => {
	const me = 'did:plc:me';
	const other = 'did:plc:other';

	test('a "my" view hears only of its own person, or of everyone when the change names nobody', () => {
		expect(mightAffect({ table: 'membership', groupDid: 'g', did: me }, 'my_memberships', [], me)).toBe(true);
		expect(mightAffect({ table: 'membership', groupDid: 'g', did: other }, 'my_memberships', [], me)).toBe(false);
		expect(mightAffect({ table: 'membership', groupDid: 'g' }, 'my_memberships', [], me)).toBe(true);
		expect(mightAffect({ table: 'notification', did: other }, 'my_notifications', [20], me)).toBe(false);
		expect(mightAffect({ table: 'chat_key', chatId: 'c', did: me }, 'my_chat_keys', [], me)).toBe(true);
	});

	test('a view with a container argument hears only of that container', () => {
		expect(mightAffect({ table: 'post', groupDid: 'g1', postUri: 'p' }, 'group_posts', ['g1', 20], me)).toBe(true);
		expect(mightAffect({ table: 'post', groupDid: 'g2', postUri: 'p' }, 'group_posts', ['g1', 20], me)).toBe(false);
		expect(mightAffect({ table: 'chat_message', chatId: 'c1' }, 'chat_messages', ['c2', 50], me)).toBe(false);
		expect(mightAffect({ table: 'chat_message', chatId: 'c1' }, 'chat_messages', ['c1', 50], me)).toBe(true);
		expect(mightAffect({ table: 'comment', groupDid: 'g', postUri: 'p1' }, 'post_comments', ['p1'], me)).toBe(true);
		expect(mightAffect({ table: 'comment', groupDid: 'g', postUri: 'p1' }, 'post_comments', ['p2'], me)).toBe(false);
		expect(mightAffect({ table: 'rsvp', eventUri: 'e', did: other }, 'event_rsvps', ['e'], me)).toBe(true);
		expect(mightAffect({ table: 'rsvp', eventUri: 'e', did: other }, 'my_rsvps', [], me)).toBe(false);
	});

	test('access changes reach the views they gate', () => {
		// Gaining a role can show hidden posts and open a channel.
		expect(mightAffect({ table: 'role', groupDid: 'g1' }, 'group_posts', ['g1', 20], me)).toBe(true);
		expect(mightAffect({ table: 'membership', groupDid: 'g1', did: me }, 'channel_messages', ['ch', 50], me)).toBe(true);
		expect(mightAffect({ table: 'membership', groupDid: 'g1', did: other }, 'channel_messages', ['ch', 50], me)).toBe(false);
		// A group going private changes who may read its posts.
		expect(mightAffect({ table: 'group', groupDid: 'g1' }, 'post_by_uri', ['p'], me)).toBe(true);
		// Someone else joining changes a group's member list for everyone reading it.
		expect(mightAffect({ table: 'membership', groupDid: 'g1', did: other }, 'group_members', ['g1', 50], me)).toBe(true);
		// A role's powers decide where its holders sort, so a role change re-runs the list.
		expect(mightAffect({ table: 'role', groupDid: 'g1' }, 'group_members', ['g1', 50], me)).toBe(true);
		// A chat member being added or removed changes my chat members list.
		expect(mightAffect({ table: 'chat_member', chatId: 'c', did: other }, 'my_chat_members', [], me)).toBe(true);
	});

	test('tables a view does not read never affect it', () => {
		expect(mightAffect({ table: 'notification', did: me }, 'my_groups', [], me)).toBe(false);
		expect(mightAffect({ table: 'user', did: me }, 'my_profile', [], me)).toBe(false);
		expect(mightAffectUsers({ table: 'user', did: me }, [me])).toBe(true);
		expect(mightAffectUsers({ table: 'user', did: me }, [other])).toBe(false);
		expect(mightAffectUsers({ table: 'user_private', did: me }, [me])).toBe(false);
	});

	test('every view has dependencies, and every table a change can name is read by some view', () => {
		const tables = new Set<string>();
		for (const deps of Object.values(VIEW_DEPENDENCIES)) {
			expect(Object.keys(deps).length).toBeGreaterThan(0);
			for (const table of Object.keys(deps)) tables.add(table);
		}
		const named: Change['table'][] = [
			'user_private', 'group', 'role', 'membership', 'group_invite', 'join_request', 'post', 'comment', 'poll_vote', 'channel', 'channel_message',
			'channel_read', 'event', 'rsvp', 'ticket', 'notification', 'notify_setting', 'chat', 'chat_member', 'chat_key', 'chat_message'
		];
		// `user` is read by subscribeUsers rather than a view.
		for (const table of named) expect(tables.has(table)).toBe(true);
		expect(Object.keys(VIEW_DEPENDENCIES)).toHaveLength(28);
	});
});
