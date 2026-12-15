/**
 * The counters: members without bots, going RSVPs, comments, the poll tally. Each counted afresh,
 * right under concurrent writers, and announced only when it moved.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type postgres from 'postgres';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { noopSink, recordingSink, withChanges, type ChangeCollector } from './changes.ts';
import { recountComments, recountGoing, recountMembers, recountPollTally, tallyJson } from './counters.ts';

let t: TestDb;
let wide: postgres.Sql;
beforeAll(async () => {
	t = await createTestDb('social_counters');
	wide = createSql(t.url, { max: 12 });
});
afterAll(async () => {
	await wide?.end({ timeout: 2 });
	await t?.drop();
});

const run = <T>(fn: (tx: postgres.TransactionSql, changes: ChangeCollector) => Promise<T>) => withChanges(t.sql, noopSink, fn);

describe('recountMembers', () => {
	test('counts memberships, leaving out holders of a bot role, wherever the roles came in the order', async () => {
		await t.sql`INSERT INTO social_groups (did) VALUES ('g')`;
		await t.sql`
			INSERT INTO social_memberships (group_did, member_did, roles) VALUES
				('g', 'a', '["member"]'), ('g', 'b', '["admin","member"]'), ('g', 'bot', '["dogpark-app"]'), ('g', 'odd', 'not json')
		`;
		// The bot's role has not arrived yet: everyone counts.
		expect(await run((tx, c) => recountMembers(tx, c, 'g'))).toBe(4);
		await t.sql`INSERT INTO social_roles (group_did, role_id, is_bot) VALUES ('g', 'dogpark-app', true), ('g', 'member', false)`;
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => recountMembers(tx, c, 'g'))).toBe(3);
		expect(sink.all()).toEqual([{ table: 'group', groupDid: 'g' }]);
		const [g] = await t.sql`SELECT member_count FROM social_groups WHERE did = 'g'`;
		expect(g!.memberCount).toBe(3);
		// Unchanged: nothing to announce.
		sink.clear();
		await withChanges(t.sql, sink, (tx, c) => recountMembers(tx, c, 'g'));
		expect(sink.all()).toEqual([]);
		// A bot role in another group does not count against this one.
		await t.sql`INSERT INTO social_roles (group_did, role_id, is_bot) VALUES ('other', 'member', true)`;
		expect(await run((tx, c) => recountMembers(tx, c, 'g'))).toBe(3);
		expect(await run((tx, c) => recountMembers(tx, c, 'nope'))).toBeNull();
	});

});

describe('recountGoing', () => {
	test('counts going RSVPs only', async () => {
		await t.sql`INSERT INTO social_events (uri, group_did) VALUES ('e', 'g')`;
		await t.sql`
			INSERT INTO social_rsvps (event_uri, attendee_did, status) VALUES
				('e', 'a', 'going'), ('e', 'b', 'interested'), ('e', 'c', 'going'), ('e', 'd', 'declined'), ('e', 'f', 'requested')
		`;
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => recountGoing(tx, c, 'e'))).toBe(2);
		expect(sink.all()).toEqual([{ table: 'event', groupDid: 'g', eventUri: 'e' }]);
		expect(await run((tx, c) => recountGoing(tx, c, 'nope'))).toBeNull();
	});
});

describe('recountComments', () => {
	test('counts every comment of the post, including those that arrived before it', async () => {
		await t.sql`INSERT INTO social_comments (uri, post_uri, group_did, hidden, parent_uri) VALUES ('c1', 'p', 'g', false, ''), ('c2', 'p', 'g', true, 'c1')`;
		// No post yet: nothing to count onto.
		expect(await run((tx, c) => recountComments(tx, c, 'p'))).toBeNull();
		await t.sql`INSERT INTO social_posts (uri, group_did, seq) VALUES ('p', 'g', 1)`;
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => recountComments(tx, c, 'p'))).toBe(2);
		expect(sink.all()).toEqual([{ table: 'post', groupDid: 'g', postUri: 'p' }]);
	});
});

describe('recountPollTally', () => {
	test('tallies votes per option, ignoring options the poll no longer has; empty without a poll', async () => {
		await t.sql`INSERT INTO social_posts (uri, group_did, seq, poll) VALUES ('poll', 'g', 2, '{"options":["yes","no","maybe"],"endsAt":5}')`;
		await t.sql`
			INSERT INTO social_poll_votes (post_uri, voter_did, group_did, option) VALUES
				('poll', 'a', 'g', 0), ('poll', 'b', 'g', 2), ('poll', 'c', 'g', 2), ('poll', 'd', 'g', 7)
		`;
		const sink = recordingSink();
		expect(await withChanges(t.sql, sink, (tx, c) => recountPollTally(tx, c, 'poll'))).toBe('[1,0,2]');
		expect(sink.all()).toEqual([{ table: 'post', groupDid: 'g', postUri: 'poll' }]);
		const [p] = await t.sql`SELECT poll_tally FROM social_posts WHERE uri = 'poll'`;
		expect(p!.pollTally).toBe('[1,0,2]');
		expect(await run((tx, c) => recountPollTally(tx, c, 'p'))).toBe('');
		expect(await run((tx, c) => recountPollTally(tx, c, 'nope'))).toBeNull();
	});

	test('tallyJson matches what the poll reads', () => {
		expect(tallyJson('', [{ option: 0, n: 3 }])).toBe('');
		expect(tallyJson('{"options":["a","b"],"endsAt":1}', [])).toBe('[0,0]');
		expect(tallyJson('malformed', [])).toBe('');
	});
});
