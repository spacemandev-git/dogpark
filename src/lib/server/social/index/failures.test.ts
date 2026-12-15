/**
 * `PgServiceIndex` when the connection fails around a write that did commit: the answer to its
 * COMMIT lost, or its read-back refused. The database is the truth either way, so the copy must
 * come back to it without waiting for an unrelated write, and the hub must hear of the change.
 * The failures are made by a client that passes everything to the real one except the one call
 * a test arms it to break, as a dropped connection breaks it.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type postgres from 'postgres';
import type { GroupInput } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { recordingSink, type RecordingSink } from '../db/index.ts';
import { createPgServiceIndex, type PgServiceIndex } from './index.ts';
import { expectCopyMatches, keptLog } from './testing.ts';

let t: TestDb;
let index: PgServiceIndex;
let sink: RecordingSink;
/** What the next matching `begin` does wrong; cleared once it has. */
let breakNext: 'commit-answer' | 'read-back' | null = null;

const dropped = () => Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' });

/**
 * The real client, except: `commit-answer` lets the next write transaction (a `begin` with a
 * function) run and commit, then reports a dropped connection, as when the COMMIT's answer is
 * lost; `read-back` refuses the next read-only transaction (the index's read-back) the same way.
 */
function breakable(db: postgres.Sql): postgres.Sql {
	return new Proxy(db, {
		get(target, prop, receiver) {
			if (prop !== 'begin') return Reflect.get(target, prop, receiver);
			return async (...args: unknown[]) => {
				const begin = target.begin as (...a: unknown[]) => Promise<unknown>;
				if (breakNext === 'read-back' && args[0] === 'isolation level repeatable read read only') {
					breakNext = null;
					throw dropped();
				}
				const result = await begin(...args);
				if (breakNext === 'commit-answer' && typeof args[0] === 'function') {
					breakNext = null;
					throw dropped();
				}
				return result;
			};
		}
	}) as postgres.Sql;
}

const now = () => Date.UTC(2026, 5, 1, 12);
const group = (did: string): GroupInput => ({
	did,
	handle: '',
	name: did,
	description: '',
	avatarUrl: '',
	bannerUrl: '',
	visibility: 'private',
	joinPolicy: 'open',
	listed: false,
	createdAt: 0,
	updatedAt: 0,
	area: '',
	createGroups: ''
});
const membership = (groupDid: string, memberDid: string) => ({ groupDid, memberDid, roles: '[]', joinedAt: 0, confirmed: true });

/** Waits until `ok` holds, or fails after `ms`. */
async function eventually(ok: () => boolean, what: string, ms = 3000): Promise<void> {
	const start = Date.now();
	while (!ok()) {
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}.`);
		await Bun.sleep(10);
	}
}

beforeAll(async () => {
	t = await createTestDb('social_index_failures');
	sink = recordingSink();
	// The ping is far off: nothing here may depend on it.
	index = await createPgServiceIndex({ db: breakable(t.sql), changes: sink, now, log: keptLog(), pingMs: 600_000 });
});
afterEach(async () => {
	breakNext = null;
	sink.clear();
	await expectCopyMatches(index, t.sql);
});
afterAll(async () => {
	await index?.close();
	await t?.drop();
});

describe('a write whose COMMIT answer was lost', () => {
	test('is read back and published anyway, and still rejects', async () => {
		const g = 'did:plc:lost-answer';
		await index.putGroup(group(g));
		await index.putMembership(membership(g, 'did:plc:ann'));
		sink.clear();

		breakNext = 'commit-answer';
		await expect(index.deleteMembership(g, 'did:plc:ann')).rejects.toThrow('may or may not have been saved');
		// It was saved: the copy (what the API asks "is this person a member?") says so at once.
		const [inDb] = await t.sql`SELECT 1 AS x FROM social_memberships WHERE group_did = ${g} AND member_did = 'did:plc:ann'`;
		expect(inDb).toBeUndefined();
		expect(index.getMembership(g, 'did:plc:ann')).toBeUndefined();
		expect(index.getGroup(g)?.memberCount).toBe(0);
		// And the hub heard of it.
		expect(sink.all()).toContainEqual({ table: 'membership', groupDid: g, did: 'did:plc:ann' });
	});
});

describe('a write whose read-back failed', () => {
	test('is published anyway, and the copy catches up on its own', async () => {
		const g = 'did:plc:lost-read';
		await index.putGroup(group(g));
		sink.clear();

		breakNext = 'read-back';
		await expect(index.putMembership(membership(g, 'did:plc:ben'))).rejects.toThrow('The change was saved, but the index could not read it back.');
		expect(sink.all()).toContainEqual({ table: 'membership', groupDid: g, did: 'did:plc:ben' });
		// No other write and no ping: the read-back is tried again by itself.
		await eventually(() => index.getMembership(g, 'did:plc:ben') !== undefined && index.getGroup(g)?.memberCount === 1, 'the copy to show the membership');
	});

	test('a refresh for the hub whose read-back failed catches up on its own too', async () => {
		const chat = 'chat-refresh-fails';
		await t.sql`INSERT INTO social_chats (id, kind) VALUES (${chat}, 'group')`;
		await t.sql`INSERT INTO social_chat_members (chat_id, member_did, role, joined_at) VALUES (${chat}, 'did:plc:ann', 'owner', 1)`;
		breakNext = 'read-back';
		await expect(index.refresh([{ table: 'chat_member', chatId: chat, did: 'did:plc:ann' }])).rejects.toThrow('could not read it back');
		await eventually(() => index.getChatMember(chat, 'did:plc:ann') !== undefined, 'the copy to show the chat member');
	});
});
