/** Who may run a community from the platform: the rule in `access.ts`, against the in-memory index. */

import { describe, expect, test } from 'bun:test';
import { createMemoryIndex } from '@dogpark/api/testing';
import { mayRun } from './access.ts';

const HOME = 'did:plc:homegroup';
const OTHER_HOME = 'did:plc:otherhome';
const MAKER = 'did:plc:maker';
const ADMIN = 'did:plc:admin';
const MEMBER = 'did:plc:member';
const STRANGER = 'did:plc:stranger';
const OTHER_ADMIN = 'did:plc:otheradmin';
const BOT = 'did:plc:serviceaccount';

function role(groupDid: string, roleId: string, powers: string[], extra: { isBot?: boolean; permissions?: string[] } = {}) {
	return {
		groupDid,
		roleId,
		name: roleId,
		description: '',
		color: '',
		emoji: '',
		powers: JSON.stringify(powers),
		permissions: JSON.stringify(extra.permissions ?? []),
		canAssign: '[]',
		isDefault: roleId === 'member',
		isBot: extra.isBot ?? false,
		position: 0
	};
}

async function indexWithTwoCommunities() {
	const index = createMemoryIndex();
	for (const home of [HOME, OTHER_HOME]) {
		await index.putRole(role(home, 'admin', ['manageGroup', 'manageMembers']));
		await index.putRole(role(home, 'member', []));
		await index.putRole(role(home, 'mods', ['moderate']));
		// The bot role carries every permission on the group host, and still is nobody's power.
		await index.putRole(role(home, 'dogpark-app', ['manageGroup'], { isBot: true }));
	}
	const join = (groupDid: string, memberDid: string, roles: string[]) =>
		index.putMembership({ groupDid, memberDid, roles: JSON.stringify(roles), joinedAt: 0, confirmed: true });
	await join(HOME, ADMIN, ['admin']);
	await join(HOME, MEMBER, ['member', 'mods']);
	await join(HOME, BOT, ['dogpark-app']);
	await join(OTHER_HOME, OTHER_ADMIN, ['admin']);
	return index;
}

const active = { status: 'active' as const, createdBy: MAKER, homeGroupDid: HOME };

describe('who may run a community', () => {
	test('an admin of its home group may', async () => {
		expect(mayRun(active, ADMIN, await indexWithTwoCommunities())).toBe(true);
	});

	test('a member, even a moderator, may not', async () => {
		expect(mayRun(active, MEMBER, await indexWithTwoCommunities())).toBe(false);
	});

	test('a stranger may not', async () => {
		expect(mayRun(active, STRANGER, await indexWithTwoCommunities())).toBe(false);
	});

	test('an admin of another community may not', async () => {
		expect(mayRun(active, OTHER_ADMIN, await indexWithTwoCommunities())).toBe(false);
	});

	test('the service account, through its bot role, may not', async () => {
		expect(mayRun(active, BOT, await indexWithTwoCommunities())).toBe(false);
	});

	test('the maker may while it is being made, and nobody else', async () => {
		const making = { status: 'provisioning' as const, createdBy: MAKER, homeGroupDid: null };
		expect(mayRun(making, MAKER, null)).toBe(true);
		expect(mayRun(making, ADMIN, await indexWithTwoCommunities())).toBe(false);
		expect(mayRun(making, STRANGER, null)).toBe(false);
	});

	test('once made, the maker counts only by their role in the home group', async () => {
		const index = await indexWithTwoCommunities();
		expect(mayRun(active, MAKER, index)).toBe(false);
		await index.putMembership({ groupDid: HOME, memberDid: MAKER, roles: JSON.stringify(['admin']), joinedAt: 0, confirmed: true });
		expect(mayRun(active, MAKER, index)).toBe(true);
	});

	test('a role written by another app counts by its atproto permissions', async () => {
		const index = await indexWithTwoCommunities();
		await index.putRole(role(HOME, 'stewards', [], { permissions: ['include:org.atgrp.authManageAdmin', 'include:org.atgrp.authManageGroup'] }));
		await index.putMembership({ groupDid: HOME, memberDid: STRANGER, roles: JSON.stringify(['stewards']), joinedAt: 0, confirmed: true });
		// Whatever the permission set, it must agree with the shared mapping the API uses.
		const { permissionsToPowers } = await import('@dogpark/shared');
		const expected = permissionsToPowers(['include:org.atgrp.authManageAdmin', 'include:org.atgrp.authManageGroup']).includes('manageGroup');
		expect(mayRun(active, STRANGER, index)).toBe(expected);
	});

	test('with no index to ask, nobody runs an active community', () => {
		expect(mayRun(active, ADMIN, null)).toBe(false);
	});
});
