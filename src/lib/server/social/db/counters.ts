/**
 * The counters the index keeps on a row from the rows under it: a group's member count, an
 * event's going count, a post's comment count and its poll's tally. Each is counted afresh, never
 * adjusted by +1/-1: rows reach the index in no particular order (a role after the memberships
 * that hold it, comments before their post), and a count kept by adding and subtracting stays
 * wrong after one of them arrives late.
 *
 * Each locks the parent row before counting. Without that, two transactions that each add a row
 * and recount would each count only their own addition, and the second to commit would write a
 * number one short. With it, the second waits, then counts in a fresh statement that sees the
 * first's row.
 *
 * Call them in the same transaction as the write that changed the rows counted, after it. Each
 * touches the parent's change only when the number moved, and does nothing when the parent is
 * not indexed (its count is worked out when it arrives: call the recount after inserting it).
 */

import { parsePoll } from '@dogpark/shared';
import type { Db } from '../../db/client.ts';
import type { ChangeCollector } from './changes.ts';

/**
 * Sets `social_groups.member_count` to the group's memberships, leaving out anyone holding a bot
 * role (`is_bot`): the Dog Park service account is a member of every group so it can read its
 * spaces, and is nobody's neighbour. Call after a membership is put or removed, after a role is
 * put or removed (which role is the bot's decides who counts), and after a group is inserted.
 */
export async function recountMembers(db: Db, changes: ChangeCollector, groupDid: string): Promise<number | null> {
	const [locked] = await db`SELECT member_count FROM social_groups WHERE did = ${groupDid} FOR UPDATE`;
	if (!locked) return null;
	const [row] = await db<{ n: number }[]>`
		SELECT count(*)::int AS n
		  FROM social_memberships m
		 WHERE m.group_did = ${groupDid}
		   AND NOT (m.role_ids && ARRAY(SELECT r.role_id FROM social_roles r WHERE r.group_did = ${groupDid} AND r.is_bot))
	`;
	const n = row!.n;
	if (n !== locked.memberCount) {
		await db`UPDATE social_groups SET member_count = ${n} WHERE did = ${groupDid}`;
		changes.touch({ table: 'group', groupDid });
	}
	return n;
}

/** Sets `social_events.going_count` to the event's RSVPs with status `going`. */
export async function recountGoing(db: Db, changes: ChangeCollector, eventUri: string): Promise<number | null> {
	const [locked] = await db`SELECT going_count, group_did FROM social_events WHERE uri = ${eventUri} FOR UPDATE`;
	if (!locked) return null;
	const [row] = await db<{ n: number }[]>`
		SELECT count(*)::int AS n FROM social_rsvps WHERE event_uri = ${eventUri} AND status = 'going'
	`;
	const n = row!.n;
	if (n !== locked.goingCount) {
		await db`UPDATE social_events SET going_count = ${n} WHERE uri = ${eventUri}`;
		changes.touch({ table: 'event', groupDid: locked.groupDid, eventUri });
	}
	return n;
}

/**
 * Sets `social_posts.comment_count` to every comment indexed under the post, hidden ones and
 * replies included. Call after a comment is inserted or a comment tree deleted, and after a post
 * is inserted (its comments may have arrived first).
 */
export async function recountComments(db: Db, changes: ChangeCollector, postUri: string): Promise<number | null> {
	const [locked] = await db`SELECT comment_count, group_did FROM social_posts WHERE uri = ${postUri} FOR UPDATE`;
	if (!locked) return null;
	const [row] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM social_comments WHERE post_uri = ${postUri}`;
	const n = row!.n;
	if (n !== locked.commentCount) {
		await db`UPDATE social_posts SET comment_count = ${n} WHERE uri = ${postUri}`;
		changes.touch({ table: 'post', groupDid: locked.groupDid, postUri });
	}
	return n;
}

/**
 * The tally a post's poll shows: JSON votes per option, in option order, or empty for a post
 * without a poll. A vote for an option the poll no longer has is not counted.
 */
export function tallyJson(pollJson: string, votes: readonly { option: number; n: number }[]): string {
	const poll = parsePoll(pollJson);
	if (!poll) return '';
	const counts = poll.options.map(() => 0);
	for (const v of votes) if (v.option >= 0 && v.option < counts.length) counts[v.option]! += v.n;
	return JSON.stringify(counts);
}

/**
 * Sets `social_posts.poll_tally` from the post's votes (`tallyJson`). Call after a vote is set or
 * taken back, and after a post is inserted or its poll changed. Returns the tally, or null when
 * the post is not indexed.
 */
export async function recountPollTally(db: Db, changes: ChangeCollector, postUri: string): Promise<string | null> {
	const [locked] = await db`SELECT poll, poll_tally, group_did FROM social_posts WHERE uri = ${postUri} FOR UPDATE`;
	if (!locked) return null;
	const votes = await db<{ option: number; n: number }[]>`
		SELECT option, count(*)::int AS n FROM social_poll_votes WHERE post_uri = ${postUri} GROUP BY option
	`;
	const tally = tallyJson(locked.poll, votes);
	if (tally !== locked.pollTally) {
		await db`UPDATE social_posts SET poll_tally = ${tally} WHERE uri = ${postUri}`;
		changes.touch({ table: 'post', groupDid: locked.groupDid, postUri });
	}
	return tally;
}
