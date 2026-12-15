/**
 * Every social table round-trips its rows.ts shape exactly: a fully populated row and a row of
 * defaults come back field for field, with `number`, `bigint` and `boolean` where rows.ts says, and
 * JSON and empty-string columns byte for byte. Also: the migrations apply, and none of them points
 * a foreign key at `members`.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { runMigrations } from '../../db/migrate.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { insertInto, select, SOCIAL_TABLES, tableRef, upsertRow, type SocialRows, type SocialTableName } from './rows.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb('social_rows');
});
afterAll(() => t?.drop());

// A time with a fraction, to show `double precision` keeps every JS number as it was.
const T1 = 1_733_900_000_123.5;
const T2 = 1_733_999_999_999;

/** A fully populated row of each table, in an order that satisfies the foreign keys. */
const FULL: { [K in SocialTableName]: SocialRows[K] } = {
	user: { did: 'did:plc:alice', handle: 'alice.dogpark.space', displayName: 'Alice Ö', avatarUrl: '/avatars/1?v=2', bio: 'Line one\nline two', e2eePublicKey: 'pk_base64url', createdAt: T1, updatedAt: T2 },
	user_private: { did: 'did:plc:alice', onboarded: true, keyBackup: '{"v":2,"salt":"abc"}', location: '{"lat":51.5,"lng":-0.12,"at":1733900000000}' },
	group: {
		did: 'did:plc:group', handle: 'dogs.groups.dogpark.space', name: 'Dogs', description: 'All dogs', avatarUrl: '/media/a', bannerUrl: '/media/b', visibility: 'public',
		joinPolicy: 'approval', listed: true, memberCount: 7, postSeq: 41, createdAt: T1, updatedAt: T2, area: '{"lat":1,"lng":2,"radius":5,"unit":"km"}', createGroups: 'managers'
	},
	role: {
		id: 'did:plc:group#mods', groupDid: 'did:plc:group', roleId: 'mods', name: 'Mods', description: 'Keep it kind', color: 'mint', emoji: '🐕',
		powers: '["moderate","manageEvents"]', permissions: '["a","b"]', canAssign: '["*"]', isDefault: true, isBot: true, position: 3
	},
	membership: { id: 'did:plc:group#did:plc:alice', groupDid: 'did:plc:group', memberDid: 'did:plc:alice', roles: '["mods"]', joinedAt: T1, confirmed: true },
	group_invite: { id: 'did:plc:group#did:plc:bob', groupDid: 'did:plc:group', memberDid: 'did:plc:bob', invitedBy: 'did:plc:alice', message: 'Come', createdAt: T1, expiresAt: T2 },
	join_request: { id: 'did:plc:group#did:plc:carol', groupDid: 'did:plc:group', memberDid: 'did:plc:carol', message: 'Hi', createdAt: T1 },
	post: {
		uri: 'at://did:plc:alice/space.dogpark.post/1', groupDid: 'did:plc:group', seq: 41, authorDid: 'did:plc:alice', text: 'Hello', facets: '[{"index":{"byteStart":0,"byteEnd":5}}]',
		media: '[{"id":"m1"}]', embed: '{"url":"https://example.com"}', createdAt: T1, editedAt: T2, commentCount: 2, hidden: true, poll: '{"options":["a","b"],"endsAt":1733990000000}',
		pollTally: '[1,0]'
	},
	comment: {
		uri: 'at://did:plc:bob/space.dogpark.comment/1', postUri: 'at://did:plc:alice/space.dogpark.post/1', parentUri: 'at://did:plc:bob/space.dogpark.comment/0', groupDid: 'did:plc:group',
		authorDid: 'did:plc:bob', text: 'Reply', facets: '[]', media: '[]', embed: '', depth: 1, createdAt: T1, editedAt: T2, hidden: true
	},
	poll_vote: {
		id: 'at://did:plc:alice/space.dogpark.post/1#did:plc:bob', postUri: 'at://did:plc:alice/space.dogpark.post/1', groupDid: 'did:plc:group', voterDid: 'did:plc:bob', option: 1, votedAt: T1
	},
	channel: {
		id: 'at:space/did:plc:group/space.dogpark.channel/3k', groupDid: 'did:plc:group', name: 'general', description: 'Talk', readRoles: '["mods"]', messageSeq: 9,
		lastMessageAt: T2, createdAt: T1
	},
	channel_message: {
		uri: 'at://did:plc:alice/space.dogpark.message/1', channelId: 'at:space/did:plc:group/space.dogpark.channel/3k', seq: 9, groupDid: 'did:plc:group', authorDid: 'did:plc:alice',
		text: 'Hi all', facets: '[]', media: '[]', embed: '', replyTo: 'at://did:plc:bob/space.dogpark.message/0', createdAt: T1, editedAt: T2, hidden: true
	},
	channel_read: { id: 'at:space/did:plc:group/space.dogpark.channel/3k#did:plc:alice', memberDid: 'did:plc:alice', channelId: 'at:space/did:plc:group/space.dogpark.channel/3k', lastReadSeq: 8 },
	event: {
		uri: 'at://did:plc:group/space.dogpark.event/1', groupDid: 'did:plc:group', name: 'Walk', description: 'In the park', bannerUrl: '/media/c', startsAt: T1, endsAt: T2,
		timezone: 'Europe/London', location: '{"name":"Park","lat":"51.5","lng":"-0.1"}', showAttendees: true, shareable: true, requiresApproval: true, capacity: 20,
		hosts: '["did:plc:alice"]', shareToken: 'tok123', createdBy: 'did:plc:alice', goingCount: 1, createdAt: T1, updatedAt: T2, cancelled: true
	},
	rsvp: {
		id: 'at://did:plc:group/space.dogpark.event/1#did:plc:bob', eventUri: 'at://did:plc:group/space.dogpark.event/1', attendeeDid: 'did:plc:bob', status: 'going', isGuest: true,
		updatedAt: T1, checkedInAt: T2, checkedInBy: 'did:plc:alice'
	},
	ticket: { id: 'at://did:plc:group/space.dogpark.event/1#did:plc:bob', eventUri: 'at://did:plc:group/space.dogpark.event/1', attendeeDid: 'did:plc:bob', code: 'QR:signed', issuedAt: T1 },
	chat: { id: 'chat-0001-abcd', kind: 'group', title: 'nonce+ciphertext', createdBy: 'did:plc:alice', createdAt: T1, keyEpoch: 3, messageSeq: 12, lastMessageAt: T2, keyedEpoch: 2 },
	dm_index: { pairKey: 'did:plc:alice#did:plc:bob', chatId: 'chat-0001-abcd' },
	chat_member: {
		id: 'chat-0001-abcd#did:plc:alice', chatId: 'chat-0001-abcd', memberDid: 'did:plc:alice', role: 'owner', addedBy: 'did:plc:alice', joinedAt: T1, joinedSeq: 4, lastReadSeq: 11, muted: true
	},
	chat_key: { id: 'chat-0001-abcd#3#did:plc:alice', chatId: 'chat-0001-abcd', recipientDid: 'did:plc:alice', epoch: 3, wrappedKey: 'sealed', wrappedBy: 'did:plc:bob' },
	chat_message: {
		id: 'chat-0001-abcd#12', chatId: 'chat-0001-abcd', seq: 12, senderDid: 'did:plc:alice', epoch: 3, nonce: 'n0nce', ciphertext: 'c1pher', createdAt: T1, deleted: true
	},
	notification: {
		id: 0n, recipientDid: 'did:plc:alice', kind: 'comment', actorDid: 'did:plc:bob', groupDid: 'did:plc:group', subjectUri: 'at://did:plc:bob/space.dogpark.comment/1', preview: 'Reply',
		createdAt: T1, readAt: T2, postUri: 'at://did:plc:alice/space.dogpark.post/1'
	},
	notify_setting: {
		id: 'did:plc:alice#group#did:plc:group', did: 'did:plc:alice', scope: 'group', target: 'did:plc:group', settings: '{"posts":"push","comments":"app"}', updatedAt: T1
	},
	push_device: { id: 'sha256hex', did: 'did:plc:alice', platform: 'web', token: '{"endpoint":"https://push.example/1"}', communityId: 'c1', createdAt: T1, lastSeenAt: T2 },
	media: {
		id: 'media-1', ownerDid: 'did:plc:alice', scopeKind: 'group', scopeId: 'did:plc:group', kind: 'video', mime: 'video/mp4', size: 26_214_400_123, width: 1920, height: 1080,
		durationMs: 12_345.5, name: 'walk.mp4', status: 'ready', error: 'none', encrypted: true, storageKey: 'k/1', thumbKey: 'k/1t', sha256: 'abc', compressed: true, createdAt: T1, alt: 'Two dogs'
	}
};

/** What rows.ts says each field's JS type is: checked on what comes back, not just its value. */
function typesOf(row: object): Record<string, string> {
	return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v]));
}

const ORDER = Object.keys(FULL) as SocialTableName[];

describe('the migrations', () => {
	test('create every social table, and none points a foreign key outside the social tables', async () => {
		const tables = await t.sql<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE tablename LIKE 'social\\_%' ORDER BY tablename`;
		const names = tables.map((r) => r.tablename);
		for (const name of ORDER) expect(names).toContain(SOCIAL_TABLES[name].table);
		// The private bookkeeping tables of chats exist too.
		expect(names).toContain('social_chat_sends');
		expect(names).toContain('social_chat_quota');
		const fks = await t.sql`
			SELECT conrelid::regclass::text AS tbl FROM pg_constraint
			 WHERE contype = 'f' AND conrelid::regclass::text LIKE 'social\\_%' AND confrelid::regclass::text NOT LIKE 'social\\_%'
		`;
		expect([...fks]).toEqual([]);
	});

	test('social_json_strings reads only a JSON array of strings', async () => {
		const [r] = await t.sql`
			SELECT social_json_strings('["a",1,"b",null]') AS mixed, social_json_strings('not json') AS bad,
			       social_json_strings('{"a":"b"}') AS obj, social_json_strings('') AS empty, social_json_strings('"x"') AS scalar
		`;
		expect(r).toEqual({ mixed: ['a', 'b'], bad: [], obj: [], empty: [], scalar: [] });
	});

	test('social_json_strings keeps the good strings when one element is one text cannot hold', async () => {
		// Valid JSON that jsonb refuses: the earlier implementation (JSON.parse, keep the strings)
		// kept every other string, and so must the generated columns.
		const docs = {
			nul: '["moderate","x\\u0000y","pin"]',
			surrogate: '["moderate","\\ud800"]',
			huge: '["moderate", 1e999999, "pin"]',
			pair: '["\\ud83d\\ude00", "a"]'
		};
		const got: Record<string, string[]> = {};
		for (const [name, doc] of Object.entries(docs)) got[name] = (await t.sql<{ a: string[] }[]>`SELECT social_json_strings(${doc}) AS a`)[0]!.a;
		expect(got).toEqual({ nul: ['moderate', 'pin'], surrogate: ['moderate'], huge: ['moderate', 'pin'], pair: ['\u{1F600}', 'a'] });
		// Through a generated column, as the access rules read it.
		await t.sql`INSERT INTO social_memberships (group_did, member_did, roles) VALUES ('did:plc:json-g', 'did:plc:json-m', ${docs.nul})`;
		const [m] = await t.sql<{ roleIds: string[] }[]>`SELECT role_ids FROM social_memberships WHERE group_did = 'did:plc:json-g'`;
		await t.sql`DELETE FROM social_memberships WHERE group_did = 'did:plc:json-g'`;
		expect(m!.roleIds).toEqual(['moderate', 'pin']);
	});

	test('0170 recomputes the stored arrays that were computed by the function it replaces', async () => {
		// A database of its own: this one has its function swapped out for a while.
		const own = await createTestDb('social_json_recompute');
		try {
			const db = own.sql;
			// Stand in for any earlier body: one that lists nothing. Rows written under it store '{}'.
			await db`CREATE OR REPLACE FUNCTION social_json_strings(doc text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT '{}'::text[] $$`;
			await db`INSERT INTO social_roles (group_did, role_id, powers) VALUES ('did:plc:g', 'r', '["moderate"]')`;
			await db`INSERT INTO social_memberships (group_did, member_did, roles) VALUES ('did:plc:g', 'did:plc:m', '["r"]')`;
			await db`INSERT INTO social_channels (id, group_did, read_roles) VALUES ('ch', 'did:plc:g', '["r"]')`;
			await db`INSERT INTO social_events (uri, group_did, hosts) VALUES ('at://e', 'did:plc:g', '["did:plc:m"]')`;
			const stored = async () => ({
				powers: (await db`SELECT power_names AS a FROM social_roles`)[0]!.a,
				roles: (await db`SELECT role_ids AS a FROM social_memberships`)[0]!.a,
				readRoles: (await db`SELECT read_role_ids AS a FROM social_channels`)[0]!.a,
				hosts: (await db`SELECT host_dids AS a FROM social_events`)[0]!.a
			});
			expect(await stored()).toEqual({ powers: [], roles: [], readRoles: [], hosts: [] });
			// Apply 0170 again, as a database that had the old function meets it.
			await db`DELETE FROM schema_migrations WHERE name = '0170_social_json_strings.sql'`;
			expect(await runMigrations(db)).toEqual(['0170_social_json_strings.sql']);
			expect(await stored()).toEqual({ powers: ['moderate'], roles: ['r'], readRoles: ['r'], hosts: ['did:plc:m'] });
		} finally {
			await own.drop();
		}
	});
});

describe('row mappers', () => {
	test('a fully populated row of every table comes back exactly, with the right JS types', async () => {
		for (const name of ORDER) {
			const info = SOCIAL_TABLES[name];
			const row = FULL[name];
			const [raw] = await t.sql`${insertInto(t.sql, name, row)} RETURNING ${select(t.sql, name)}`;
			const back = info.toRow(raw!) as unknown as Record<string, unknown>;
			const want = { ...row } as Record<string, unknown>;
			if (name === 'notification') {
				expect(typeof back.id).toBe('bigint');
				want.id = back.id;
			}
			expect({ name, row: back }).toStrictEqual({ name, row: want });
			expect(typesOf(back)).toEqual(typesOf(want));
			// And again through a select with an alias, as views read.
			const [aliased] = await t.sql`SELECT ${select(t.sql, name, 'x')} FROM ${tableRef(t.sql, name)} x LIMIT 1`;
			expect(info.toRow(aliased!)).toStrictEqual(back as never);
		}
	});

	test('a row of defaults comes back as empty strings, zeros and false, never null', async () => {
		// Keys of their own, beside the full rows already in this database.
		const keyOnly: { [K in SocialTableName]?: Record<string, unknown> } = {
			user: { did: 'd' },
			user_private: { did: 'd' },
			group: { did: 'g' },
			role: { groupDid: 'g', roleId: 'r' },
			membership: { groupDid: 'g', memberDid: 'd' },
			group_invite: { groupDid: 'g', memberDid: 'd' },
			join_request: { groupDid: 'g', memberDid: 'd' },
			post: { uri: 'p', groupDid: 'g', seq: 1 },
			comment: { uri: 'c', postUri: 'p', groupDid: 'g' },
			poll_vote: { postUri: 'p', voterDid: 'd', groupDid: 'g', option: 0 },
			channel: { id: 'ch', groupDid: 'g' },
			channel_message: { uri: 'm', channelId: 'ch', seq: 1, groupDid: 'g' },
			channel_read: { channelId: 'ch', memberDid: 'd' },
			event: { uri: 'e', groupDid: 'g' },
			rsvp: { eventUri: 'e', attendeeDid: 'd' },
			ticket: { eventUri: 'e', attendeeDid: 'd' },
			chat: { id: 'chat-0001' },
			dm_index: { pairKey: 'a#b', chatId: 'chat-0001' },
			chat_member: { chatId: 'chat-0001', memberDid: 'd' },
			chat_key: { chatId: 'chat-0001', epoch: 1, recipientDid: 'd' },
			chat_message: { chatId: 'chat-0001', seq: 1 },
			notification: { recipientDid: 'd' },
			notify_setting: { did: 'd', scope: 'chat', target: 'chat-0001' },
			push_device: { id: 'dev', did: 'd' },
			media: { id: 'm' }
		};
		for (const name of ORDER) {
			const info = SOCIAL_TABLES[name];
			const [raw] = await t.sql`${insertInto(t.sql, name, keyOnly[name] as never)} RETURNING ${select(t.sql, name)}`;
			const back = info.toRow(raw!) as unknown as Record<string, unknown>;
			// Every field is present, none is null, and each has the type FULL's has.
			expect(Object.keys(back).sort()).toEqual(Object.keys(FULL[name]).sort());
			expect({ name, types: typesOf(back) }).toEqual({ name, types: typesOf(FULL[name]) });
			for (const [k, v] of Object.entries(back)) {
				if (k in (keyOnly[name] ?? {}) || k === 'id') continue;
				const def = typeof v === 'string' ? '' : typeof v === 'boolean' ? false : 0;
				// A chat starts at epoch 1.
				expect({ name, k, v }).toEqual({ name, k, v: name === 'chat' && k === 'keyEpoch' ? 1 : def });
			}
		}
	});

	test('upsertRow updates in place and keeps the columns it is told to keep', async () => {
		const first = await upsertRow(t.sql, 'group', { ...FULL.group, did: 'did:plc:g2', postSeq: 5, memberCount: 3 });
		expect(first.postSeq).toBe(5);
		const second = await upsertRow(t.sql, 'group', { ...FULL.group, did: 'did:plc:g2', name: 'Renamed', postSeq: 0, memberCount: 0 }, { keep: ['postSeq', 'memberCount'] });
		expect(second).toStrictEqual({ ...FULL.group, did: 'did:plc:g2', name: 'Renamed', postSeq: 5, memberCount: 3 });
		// A table whose every column is its key: a repeat is a no-op that still returns the row.
		await upsertRow(t.sql, 'chat', { ...FULL.chat, id: 'chat-0002-abcd' });
		const dm = { pairKey: 'did:plc:x#did:plc:y', chatId: 'chat-0002-abcd' };
		expect(await upsertRow(t.sql, 'dm_index', dm)).toStrictEqual(dm);
		expect(await upsertRow(t.sql, 'dm_index', dm)).toStrictEqual(dm);
	});

	test('a bigint notification id is accepted as a query value as it is', async () => {
		const [row] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM social_notifications WHERE recipient_did = 'did:plc:alice' AND id <= ${2n ** 62n}`;
		expect(row!.n).toBe(1);
	});
});
