/**
 * Per-container sequence numbers: a group's posts, a channel's messages, a chat's messages. Each
 * container's row holds its newest `seq`; taking the next one is a single `UPDATE ... RETURNING`,
 * which locks that row until the transaction ends, so concurrent writers to one container queue
 * and get distinct, consecutive numbers (and a rolled-back writer's number is never used, because
 * its increment rolls back with it). Writers to different containers never wait for each other.
 *
 * Call these inside the transaction that inserts the row the number is for, and insert it there.
 * Views page by these numbers (`seq > newest - limit`, and a chat member never reads at or below
 * their `joinedSeq`), so a number is never reused and an update keeps the row's `seq`.
 */

import type { Db } from '../../db/client.ts';
import type { ChangeCollector } from './changes.ts';
import { select, toChatRow } from './rows.ts';
import type { ChatRow } from '@dogpark/index';

/**
 * The next `seq` for a new post in a group, raising `social_groups.post_seq`. Null when the index
 * holds no such group: a post is refused then ("Unknown group").
 */
export async function nextPostSeq(db: Db, changes: ChangeCollector, groupDid: string): Promise<number | null> {
	const [row] = await db<{ postSeq: number }[]>`
		UPDATE social_groups SET post_seq = post_seq + 1 WHERE did = ${groupDid} RETURNING post_seq
	`;
	if (!row) return null;
	changes.touch({ table: 'group', groupDid });
	return row.postSeq;
}

/**
 * The next `seq` for a new message in a channel, raising `message_seq` and moving
 * `last_message_at` up to `createdAt` (never back: a message indexed late does not make the channel
 * look older). Null when there is no such channel ("Unknown channel"). Returns the channel's group,
 * which the message row copies.
 */
export async function nextChannelSeq(
	db: Db,
	changes: ChangeCollector,
	channelId: string,
	createdAt: number
): Promise<{ seq: number; groupDid: string } | null> {
	const [row] = await db<{ messageSeq: number; groupDid: string }[]>`
		UPDATE social_channels
		   SET message_seq = message_seq + 1, last_message_at = greatest(last_message_at, ${createdAt}::double precision)
		 WHERE id = ${channelId}
		RETURNING message_seq, group_did
	`;
	if (!row) return null;
	changes.touch({ table: 'channel', groupDid: row.groupDid, channelId });
	return { seq: row.messageSeq, groupDid: row.groupDid };
}

/**
 * The next `seq` for a new message in a chat, raising `message_seq` and setting `last_message_at`
 * to `at`. Null when there is no such chat. Check the epoch first, under `lockChat`.
 */
export async function nextChatSeq(db: Db, changes: ChangeCollector, chatId: string, at: number): Promise<number | null> {
	const [row] = await db<{ messageSeq: number }[]>`
		UPDATE social_chats SET message_seq = message_seq + 1, last_message_at = ${at}::double precision
		 WHERE id = ${chatId}
		RETURNING message_seq
	`;
	if (!row) return null;
	changes.touch({ table: 'chat', chatId });
	return row.messageSeq;
}

/**
 * Reads a chat and locks its row until the transaction ends. Every client call that checks a
 * chat's epoch, membership or roles and then changes them takes this first: the rule that each
 * change moves the chat to exactly `keyEpoch + 1` only refuses the second of two concurrent
 * changes if the second one reads the chat after the first has committed.
 */
export async function lockChat(db: Db, chatId: string): Promise<ChatRow | undefined> {
	const [row] = await db`SELECT ${select(db, 'chat')} FROM social_chats WHERE id = ${chatId} FOR UPDATE`;
	return row ? toChatRow(row) : undefined;
}
