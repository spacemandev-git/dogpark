/**
 * A `PgServiceIndex` dressed as the API's `MemoryIndex`, so the API's route tests (which build
 * their world with `createHarness()`) run unchanged on Postgres. The tests read a few things no
 * `ServiceIndex` offers synchronously (every notification, post, comment and vote) and seed chat
 * members straight into a map; here those are mirrors re-read after every write, and a map whose
 * `set` writes the row as the hub would and refreshes the index (the harness waits for that
 * before its next request). Nothing else differs: every `ServiceIndex` method is the real one.
 */

import type postgres from 'postgres';
import type { ChatMemberRow, CommentRow, NotificationRow, PollVoteRow, PostRow } from '@dogpark/index';
import type { MemoryIndex } from '@dogpark/api/testing';
import { noopSink, select, toCommentRow, toNotificationRow, toPollVoteRow, toPostRow } from '../db/index.ts';
import { createPgServiceIndex, type PgServiceIndex } from './index.ts';
import { keptLog } from './testing.ts';

/** The write methods of `ServiceIndex`, by name. */
const WRITE = /^(put|delete|set|notify|checkIn|undo)/;

export interface RouteSuiteIndex extends MemoryIndex {
	/** The index underneath, and its database. */
	readonly pg: PgServiceIndex;
	readonly db: postgres.Sql;
}

export async function routeSuiteIndex(db: postgres.Sql, now: () => number): Promise<RouteSuiteIndex> {
	const pg = await createPgServiceIndex({ db, changes: noopSink, now, log: keptLog() });

	const notifications: NotificationRow[] = [];
	let posts: PostRow[] = [];
	let comments: CommentRow[] = [];
	let votes: PollVoteRow[] = [];
	const reloadMirrors = async () => {
		const [n, p, c, v] = await Promise.all([
			db`SELECT ${select(db, 'notification')} FROM social_notifications ORDER BY id`,
			db`SELECT ${select(db, 'post')} FROM social_posts ORDER BY group_did, seq`,
			db`SELECT ${select(db, 'comment')} FROM social_comments ORDER BY created_at, uri`,
			db`SELECT ${select(db, 'poll_vote')} FROM social_poll_votes ORDER BY voted_at, post_uri, voter_did`
		]);
		// The same array: a test may hold it.
		notifications.splice(0, notifications.length, ...n.map(toNotificationRow));
		posts = p.map(toPostRow);
		comments = c.map(toCommentRow);
		votes = v.map(toPollVoteRow);
	};

	const wrapped: Record<string, unknown> = {};
	for (const [name, method] of Object.entries(pg)) {
		if (typeof method !== 'function' || !WRITE.test(name)) continue;
		wrapped[name] = async (...args: unknown[]) => {
			try {
				return await (method as (...a: unknown[]) => Promise<void>)(...args);
			} finally {
				await reloadMirrors();
			}
		};
	}

	let seeding: Promise<void>[] = [];
	const seed = async (row: ChatMemberRow) => {
		await db`INSERT INTO social_chats (id, kind, created_by) VALUES (${row.chatId}, 'group', ${row.addedBy}) ON CONFLICT (id) DO NOTHING`;
		await db`
			INSERT INTO social_chat_members (chat_id, member_did, role, added_by, joined_at, joined_seq, last_read_seq, muted)
			VALUES (${row.chatId}, ${row.memberDid}, ${row.role}, ${row.addedBy}, ${row.joinedAt}::double precision, ${row.joinedSeq}, ${row.lastReadSeq}, ${row.muted})
			ON CONFLICT (chat_id, member_did) DO UPDATE SET role = EXCLUDED.role, muted = EXCLUDED.muted
		`;
		await pg.refresh([{ table: 'chat_member', chatId: row.chatId, did: row.memberDid }]);
	};
	class SeededChatMembers extends Map<string, ChatMemberRow> {
		override set(key: string, row: ChatMemberRow): this {
			super.set(key, row);
			seeding.push(seed(row));
			return this;
		}
	}

	return {
		...pg,
		...wrapped,
		pg,
		db,
		notifications,
		chatMembers: new SeededChatMembers(),
		allPosts: () => posts.map((r) => ({ ...r })),
		allComments: () => comments.map((r) => ({ ...r })),
		allPollVotes: () => votes.map((r) => ({ ...r })),
		async seeded() {
			const waiting = seeding;
			seeding = [];
			await Promise.all(waiting);
		}
	} as RouteSuiteIndex;
}
