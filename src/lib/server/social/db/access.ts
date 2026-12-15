/**
 * Who may read what in a group, written once as SQL the views and the routes compose into their
 * queries, with an awaitable form of each for code that checks one fact. These are the access
 * rules of `@dogpark/index` contract.ts:
 *
 * - A **member** of a group has a `social_memberships` row for (group, person).
 * - A group is **readable** by a person who is a member, or by anyone when its `visibility` is
 *   `public`.
 * - A person **holds a power** in a group when one of the role IDs their membership lists names a
 *   role of that group whose `powers` lists the power. Not a member: no powers.
 * - A **channel** may be read by a member of its group when its `readRoles` lists no role, or
 *   lists one their membership lists.
 * - A **hidden** post, comment or channel message is shown only to its author and to holders of
 *   `moderate` in its group.
 * - An **event admin** is one of the event's `hosts`, or a holder of `manageEvents` in its group.
 *
 * Each `...Sql` function returns a boolean SQL expression. A group DID argument is either a value
 * (a string, bound as a parameter) or an SQL expression (a fragment such as db`p.group_did`);
 * functions that read a row's own columns take that row's table alias. Inner aliases start with
 * `sx_`; do not name a table that in the surrounding query.
 *
 *   db`SELECT ${select(db, 'post', 'p')} FROM social_posts p
 *       WHERE p.group_did = ${groupDid} AND ${canReadGroupSql(db, groupDid, me)} AND ${visibleToSql(db, 'p', me)}`
 */

import type postgres from 'postgres';
import type { Power } from '@dogpark/shared';
import type { Db } from '../../db/client.ts';

/** A value to bind, or an SQL expression (db`p.group_did`). */
export type SqlValue = string | postgres.Fragment;

function expr(db: Db, x: SqlValue): postgres.Fragment {
	return typeof x === 'string' ? db`${x}` : x;
}

/** A table alias's column: `"p".group_did`. */
function col(db: Db, alias: string, column: string): postgres.Fragment {
	return db`${db(alias)}.${db(column)}`;
}

/** `me` is a member of the group. */
export function isMemberSql(db: Db, groupDid: SqlValue, me: string): postgres.Fragment {
	return db`EXISTS (SELECT 1 FROM social_memberships sx_m WHERE sx_m.group_did = ${expr(db, groupDid)} AND sx_m.member_did = ${me})`;
}

/** `me` is a member of the group, or the group is public. */
export function canReadGroupSql(db: Db, groupDid: SqlValue, me: string): postgres.Fragment {
	const g = expr(db, groupDid);
	return db`(${isMemberSql(db, g, me)} OR EXISTS (SELECT 1 FROM social_groups sx_g WHERE sx_g.did = ${g} AND sx_g.visibility = 'public'))`;
}

/** `me` holds `power` in the group through one of their roles. */
export function hasPowerSql(db: Db, groupDid: SqlValue, me: string, power: Power): postgres.Fragment {
	return db`EXISTS (
		SELECT 1 FROM social_memberships sx_pm
		  JOIN social_roles sx_pr ON sx_pr.group_did = sx_pm.group_did AND sx_pr.role_id = ANY (sx_pm.role_ids)
		 WHERE sx_pm.group_did = ${expr(db, groupDid)} AND sx_pm.member_did = ${me} AND ${power}::text = ANY (sx_pr.power_names))`;
}

/** `me` may read the channel row aliased `channel` (it needs `group_did` and `read_role_ids`). */
export function canReadChannelSql(db: Db, channel: string, me: string): postgres.Fragment {
	const roles = col(db, channel, 'read_role_ids');
	return db`EXISTS (
		SELECT 1 FROM social_memberships sx_cm
		 WHERE sx_cm.group_did = ${col(db, channel, 'group_did')} AND sx_cm.member_did = ${me}
		   AND (cardinality(${roles}) = 0 OR sx_cm.role_ids && ${roles}))`;
}

/**
 * The row aliased `row` (a post, comment or channel message: it needs `hidden`, `author_did` and
 * `group_did`) is shown to `me`: not hidden, or theirs, or they hold `moderate` in its group.
 */
export function visibleToSql(db: Db, row: string, me: string): postgres.Fragment {
	return db`(NOT ${col(db, row, 'hidden')} OR ${col(db, row, 'author_did')} = ${me} OR ${hasPowerSql(db, col(db, row, 'group_did'), me, 'moderate')})`;
}

/** `me` is an admin of the event aliased `event`: one of its hosts, or holds `manageEvents` in its group. */
export function isEventAdminSql(db: Db, event: string, me: string): postgres.Fragment {
	return db`(${me}::text = ANY (${col(db, event, 'host_dids')}) OR ${hasPowerSql(db, col(db, event, 'group_did'), me, 'manageEvents')})`;
}

// ---- One fact at a time ------------------------------------------------------------------------

async function holds(db: Db, predicate: postgres.Fragment): Promise<boolean> {
	const [row] = await db<{ ok: boolean }[]>`SELECT ${predicate} AS ok`;
	return row?.ok === true;
}

export function isMember(db: Db, groupDid: string, me: string): Promise<boolean> {
	return holds(db, isMemberSql(db, groupDid, me));
}

export function canReadGroup(db: Db, groupDid: string, me: string): Promise<boolean> {
	return holds(db, canReadGroupSql(db, groupDid, me));
}

export function hasPower(db: Db, groupDid: string, me: string, power: Power): Promise<boolean> {
	return holds(db, hasPowerSql(db, groupDid, me, power));
}

/** Whether `me` may read (and write in) a channel. False for a channel the index does not hold. */
export async function canReadChannel(db: Db, channelId: string, me: string): Promise<boolean> {
	const [row] = await db<{ ok: boolean }[]>`SELECT ${canReadChannelSql(db, 'c', me)} AS ok FROM social_channels c WHERE c.id = ${channelId}`;
	return row?.ok === true;
}

/** The role IDs `me` holds in a group, as their membership lists them. Empty for a non-member. */
export async function rolesOf(db: Db, groupDid: string, me: string): Promise<string[]> {
	const [row] = await db<{ roleIds: string[] }[]>`
		SELECT role_ids FROM social_memberships WHERE group_did = ${groupDid} AND member_did = ${me}
	`;
	return row?.roleIds ?? [];
}

/**
 * Every power `me` holds in a group, from all their roles. Names not in `POWERS` are kept as they
 * are listed; check with `.has(power)`.
 */
export async function powersOf(db: Db, groupDid: string, me: string): Promise<Set<string>> {
	const rows = await db<{ power: string }[]>`
		SELECT DISTINCT unnest(r.power_names) AS power
		  FROM social_memberships m
		  JOIN social_roles r ON r.group_did = m.group_did AND r.role_id = ANY (m.role_ids)
		 WHERE m.group_did = ${groupDid} AND m.member_did = ${me}
	`;
	return new Set(rows.map((r) => r.power));
}
