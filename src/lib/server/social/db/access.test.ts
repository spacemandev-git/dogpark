/**
 * The access predicates, as SQL composed into a query and as one-fact checks: membership, a public
 * and a private group, powers through roles, role-limited channels, hidden rows, event admins.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import {
	canReadChannel,
	canReadChannelSql,
	canReadGroup,
	canReadGroupSql,
	hasPower,
	isEventAdminSql,
	isMember,
	isMemberSql,
	powersOf,
	rolesOf,
	visibleToSql
} from './access.ts';
import { select, toPostRow } from './rows.ts';

let t: TestDb;

const MEMBER = 'did:plc:member';
const MOD = 'did:plc:mod';
const EVENTS = 'did:plc:events';
const HOST = 'did:plc:host';
const OUTSIDER = 'did:plc:outsider';

beforeAll(async () => {
	t = await createTestDb('social_access');
	await t.sql`INSERT INTO social_groups (did, visibility) VALUES ('pub', 'public'), ('priv', 'private')`;
	await t.sql`
		INSERT INTO social_roles (group_did, role_id, powers) VALUES
			('priv', 'member', '[]'),
			('priv', 'mods', '["moderate","manageChannels"]'),
			('priv', 'ev', '["manageEvents"]'),
			('pub', 'mods', '["moderate"]')
	`;
	await t.sql`
		INSERT INTO social_memberships (group_did, member_did, roles) VALUES
			('priv', ${MEMBER}, '["member"]'),
			('priv', ${MOD}, '["member","mods"]'),
			('priv', ${EVENTS}, '["ev"]'),
			('priv', ${HOST}, '["member"]'),
			('pub', ${MEMBER}, '["member"]')
	`;
	await t.sql`
		INSERT INTO social_channels (id, group_did, read_roles) VALUES
			('open', 'priv', '[]'), ('blank', 'priv', ''), ('mods-only', 'priv', '["mods"]'), ('pub-mods', 'pub', '["mods"]')
	`;
	await t.sql`
		INSERT INTO social_posts (uri, group_did, seq, author_did, hidden) VALUES
			('shown', 'priv', 1, ${MOD}, false), ('hidden', 'priv', 2, ${MEMBER}, true), ('pub-hidden', 'pub', 1, ${OUTSIDER}, true)
	`;
	await t.sql`INSERT INTO social_events (uri, group_did, hosts) VALUES ('ev1', 'priv', ${JSON.stringify([HOST])})`;
});
afterAll(() => t?.drop());

describe('groups', () => {
	test('membership and readability', async () => {
		expect(await isMember(t.sql, 'priv', MEMBER)).toBe(true);
		expect(await isMember(t.sql, 'priv', OUTSIDER)).toBe(false);
		expect(await canReadGroup(t.sql, 'priv', MEMBER)).toBe(true);
		expect(await canReadGroup(t.sql, 'priv', OUTSIDER)).toBe(false);
		expect(await canReadGroup(t.sql, 'pub', OUTSIDER)).toBe(true);
		expect(await isMember(t.sql, 'pub', OUTSIDER)).toBe(false);
		expect(await canReadGroup(t.sql, 'missing', MEMBER)).toBe(false);
	});

	test('as SQL over a column: the groups each person can read', async () => {
		const readable = async (me: string) =>
			(await t.sql<{ did: string }[]>`SELECT g.did FROM social_groups g WHERE ${canReadGroupSql(t.sql, t.sql`g.did`, me)} ORDER BY g.did`).map((r) => r.did);
		expect(await readable(MEMBER)).toEqual(['priv', 'pub']);
		expect(await readable(OUTSIDER)).toEqual(['pub']);
		const mine = await t.sql`SELECT g.did FROM social_groups g WHERE ${isMemberSql(t.sql, t.sql`g.did`, EVENTS)}`;
		expect(mine.map((r) => r.did)).toEqual(['priv']);
	});

	test('powers come from the roles a membership lists, in that group only', async () => {
		expect(await hasPower(t.sql, 'priv', MOD, 'moderate')).toBe(true);
		expect(await hasPower(t.sql, 'priv', MEMBER, 'moderate')).toBe(false);
		expect(await hasPower(t.sql, 'priv', EVENTS, 'manageEvents')).toBe(true);
		// A member of `pub` without its mods role, and a non-member: nothing.
		expect(await hasPower(t.sql, 'pub', MEMBER, 'moderate')).toBe(false);
		expect(await hasPower(t.sql, 'pub', OUTSIDER, 'moderate')).toBe(false);
		expect(await powersOf(t.sql, 'priv', MOD)).toEqual(new Set(['moderate', 'manageChannels']));
		expect(await powersOf(t.sql, 'priv', OUTSIDER)).toEqual(new Set());
		expect(await rolesOf(t.sql, 'priv', MOD)).toEqual(['member', 'mods']);
		expect(await rolesOf(t.sql, 'priv', OUTSIDER)).toEqual([]);
	});
});

describe('channels', () => {
	test('a channel listing no role is for every member; a role-limited one for holders of a listed role', async () => {
		expect(await canReadChannel(t.sql, 'open', MEMBER)).toBe(true);
		expect(await canReadChannel(t.sql, 'blank', MEMBER)).toBe(true);
		expect(await canReadChannel(t.sql, 'open', OUTSIDER)).toBe(false);
		expect(await canReadChannel(t.sql, 'mods-only', MEMBER)).toBe(false);
		expect(await canReadChannel(t.sql, 'mods-only', MOD)).toBe(true);
		// A public group's channels are still for its members.
		expect(await canReadChannel(t.sql, 'pub-mods', OUTSIDER)).toBe(false);
		expect(await canReadChannel(t.sql, 'missing', MOD)).toBe(false);
	});

	test('as SQL: my channels', async () => {
		const mine = async (me: string) =>
			(await t.sql<{ id: string }[]>`SELECT c.id FROM social_channels c WHERE ${canReadChannelSql(t.sql, 'c', me)} ORDER BY c.id`).map((r) => r.id);
		expect(await mine(MEMBER)).toEqual(['blank', 'open']);
		expect(await mine(MOD)).toEqual(['blank', 'mods-only', 'open']);
		expect(await mine(OUTSIDER)).toEqual([]);
	});
});

describe('hidden rows', () => {
	const visible = async (me: string) =>
		(
			await t.sql`
				SELECT ${select(t.sql, 'post', 'p')} FROM social_posts p
				 WHERE ${canReadGroupSql(t.sql, t.sql`p.group_did`, me)} AND ${visibleToSql(t.sql, 'p', me)}
				 ORDER BY p.uri
			`
		)
			.map(toPostRow)
			.map((p) => p.uri);

	test('reach only their author and holders of moderate', async () => {
		expect(await visible(MEMBER)).toEqual(['hidden', 'shown']);
		expect(await visible(MOD)).toEqual(['hidden', 'shown']);
		expect(await visible(EVENTS)).toEqual(['shown']);
		// A public group's hidden post: its author sees it even as a non-member; others do not.
		expect(await visible(OUTSIDER)).toEqual(['pub-hidden']);
		expect(await visible(HOST)).toEqual(['shown']);
	});
});

describe('event admins', () => {
	test('are its hosts and holders of manageEvents', async () => {
		const admin = async (me: string) => (await t.sql`SELECT ${isEventAdminSql(t.sql, 'e', me)} AS ok FROM social_events e WHERE e.uri = 'ev1'`)[0]!.ok;
		expect(await admin(HOST)).toBe(true);
		expect(await admin(EVENTS)).toBe(true);
		expect(await admin(MEMBER)).toBe(false);
		expect(await admin(OUTSIDER)).toBe(false);
	});
});
