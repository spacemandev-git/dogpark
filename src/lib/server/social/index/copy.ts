/**
 * The index's in-memory copy of the small social tables, which its synchronous reads answer from.
 *
 * The copy never works out for itself what a write did. After a write commits, the rows it touched
 * (the `Change`s it recorded, cascades included, plus the two tables no view watches) are read back
 * from Postgres and replace what the copy held for those keys: a `Slice` is "every row of this
 * table whose columns have these values", and applying one deletes the copy's rows that match and
 * puts in the database's. So whatever the SQL did, the copy ends up holding exactly what the
 * database holds for those keys, and a rule that changes in SQL needs no twin here.
 *
 * Each table is a map by its primary key with secondary indexes for the lookups the reads make by
 * other columns (a person's memberships, a group's members, an event by share token, one scope's
 * uploads), so no read on a request path walks a whole table.
 */

import type postgres from 'postgres';
import type { Db } from '../../db/client.ts';
import { SOCIAL_TABLES, select, tableRef, type Change, type SocialRows } from '../db/index.ts';

/** The tables held in memory: everything the synchronous reads of `ServiceIndex` answer from. */
export const CACHED_TABLES = [
	'user',
	'user_private',
	'push_device',
	'group',
	'role',
	'membership',
	'group_invite',
	'join_request',
	'channel',
	'event',
	'rsvp',
	'ticket',
	'media',
	'chat_member',
	'notify_setting'
] as const;

export type CachedName = (typeof CACHED_TABLES)[number];
export type CachedRow<K extends CachedName> = SocialRows[K];
type Column<K extends CachedName> = keyof SocialRows[K] & string;

interface Shape<K extends CachedName> {
	/** The columns that identify a row: the table's primary key. */
	key: readonly Column<K>[];
	/** Lookups by other columns that the reads (and applying slices) need. */
	indexes: readonly (readonly Column<K>[])[];
}

/** Keys and indexes per table. The keys are rows.ts's primary keys (a test holds them equal). */
export const SHAPES: { readonly [K in CachedName]: Shape<K> } = {
	user: { key: ['did'], indexes: [['handle']] },
	user_private: { key: ['did'], indexes: [] },
	push_device: { key: ['id'], indexes: [['did']] },
	group: { key: ['did'], indexes: [] },
	role: { key: ['groupDid', 'roleId'], indexes: [['groupDid']] },
	membership: { key: ['groupDid', 'memberDid'], indexes: [['groupDid'], ['memberDid']] },
	group_invite: { key: ['groupDid', 'memberDid'], indexes: [['groupDid'], ['memberDid']] },
	join_request: { key: ['groupDid', 'memberDid'], indexes: [['groupDid'], ['memberDid']] },
	channel: { key: ['id'], indexes: [['groupDid']] },
	event: { key: ['uri'], indexes: [['groupDid'], ['shareToken']] },
	rsvp: { key: ['eventUri', 'attendeeDid'], indexes: [['eventUri'], ['attendeeDid']] },
	ticket: { key: ['eventUri', 'attendeeDid'], indexes: [['eventUri'], ['attendeeDid']] },
	media: { key: ['id'], indexes: [['scopeKind', 'scopeId'], ['ownerDid']] },
	chat_member: { key: ['chatId', 'memberDid'], indexes: [['chatId'], ['memberDid']] },
	notify_setting: { key: ['did', 'scope', 'target'], indexes: [['did'], ['scope', 'target']] }
};

/** Joins key parts. No DID, URI or ID contains it. */
const SEP = '\u0000';

type AnyRow = Record<string, unknown>;

/** One table's rows by primary key, with its secondary indexes kept beside them. */
export class Table<R extends object> {
	readonly #rows = new Map<string, R>();
	readonly #indexes: { cols: readonly string[]; map: Map<string, Map<string, R>> }[];

	constructor(
		readonly key: readonly string[],
		indexes: readonly (readonly string[])[]
	) {
		this.#indexes = indexes.map((cols) => ({ cols, map: new Map() }));
	}

	static keyOf(cols: readonly string[], row: object): string {
		return cols.map((c) => String((row as AnyRow)[c])).join(SEP);
	}

	get size(): number {
		return this.#rows.size;
	}

	/** The row with this primary key, its parts in `key` order. */
	get(...parts: string[]): R | undefined {
		return this.#rows.get(parts.join(SEP));
	}

	/** Rows whose indexed columns `cols` (one of the table's indexes) have `values`. */
	find(cols: readonly string[], ...values: string[]): Iterable<R> {
		const index = this.#indexOn(cols);
		if (!index) throw new Error(`No index on ${cols.join(', ')}.`);
		return index.map.get(values.join(SEP))?.values() ?? [];
	}

	values(): Iterable<R> {
		return this.#rows.values();
	}

	put(row: R): void {
		const k = Table.keyOf(this.key, row);
		this.delete(k);
		this.#rows.set(k, row);
		for (const index of this.#indexes) {
			const ik = Table.keyOf(index.cols, row);
			let bucket = index.map.get(ik);
			if (!bucket) index.map.set(ik, (bucket = new Map()));
			bucket.set(k, row);
		}
	}

	/** Removes the row with this joined primary key. */
	delete(k: string): void {
		const old = this.#rows.get(k);
		if (!old) return;
		this.#rows.delete(k);
		for (const index of this.#indexes) {
			const ik = Table.keyOf(index.cols, old);
			const bucket = index.map.get(ik);
			bucket?.delete(k);
			if (bucket?.size === 0) index.map.delete(ik);
		}
	}

	/** Joined primary keys of every row matching `where` (column = value for each entry; empty: all). */
	matching(where: Readonly<Record<string, string>>): string[] {
		const cols = Object.keys(where);
		const matches = (row: R) => cols.every((c) => (row as AnyRow)[c] === where[c]);
		if (this.key.every((c) => c in where)) {
			const k = this.key.map((c) => where[c]!).join(SEP);
			const row = this.#rows.get(k);
			return row && matches(row) ? [k] : [];
		}
		const index = this.#indexes.find((i) => i.cols.every((c) => c in where));
		const candidates = index ? (index.map.get(index.cols.map((c) => where[c]!).join(SEP)) ?? new Map<string, R>()) : this.#rows;
		const out: string[] = [];
		for (const [k, row] of candidates) if (matches(row)) out.push(k);
		return out;
	}

	#indexOn(cols: readonly string[]) {
		return this.#indexes.find((i) => i.cols.length === cols.length && i.cols.every((c, n) => c === cols[n]));
	}

	/** For tests: whether every index holds exactly the rows the table does, under the right keys. */
	indexesAgree(): boolean {
		for (const index of this.#indexes) {
			let n = 0;
			for (const [ik, bucket] of index.map) {
				for (const [k, row] of bucket) {
					n++;
					if (this.#rows.get(k) !== row || Table.keyOf(index.cols, row) !== ik) return false;
				}
			}
			if (n !== this.#rows.size) return false;
		}
		return true;
	}
}

export type Tables = { readonly [K in CachedName]: Table<CachedRow<K>> };

export function emptyTables(): Tables {
	const out = {} as Record<CachedName, Table<object>>;
	for (const name of CACHED_TABLES) out[name] = new Table(SHAPES[name].key, SHAPES[name].indexes);
	return out as unknown as Tables;
}

// ---- Slices -----------------------------------------------------------------------------------

/** Every row of `table` whose columns equal `where`'s values. An empty `where` is the whole table. */
export interface Slice {
	table: CachedName;
	where: Readonly<Record<string, string>>;
}

const slice = (table: CachedName, where: Record<string, string | undefined>): Slice => {
	const clean: Record<string, string> = {};
	for (const [k, v] of Object.entries(where)) if (v !== undefined) clean[k] = v;
	return { table, where: clean };
};

/**
 * The rows of held tables that a change can have touched. A change to a table the copy does not
 * hold (posts, notifications, chat messages ...) touches none of them.
 */
export function slicesOf(change: Change): Slice[] {
	switch (change.table) {
		case 'user':
		case 'user_private':
			return [slice(change.table, { did: change.did })];
		case 'group':
			return [slice('group', { did: change.groupDid })];
		case 'role':
			return [slice('role', { groupDid: change.groupDid })];
		case 'membership':
		case 'group_invite':
		case 'join_request':
			return [slice(change.table, { groupDid: change.groupDid, memberDid: change.did })];
		case 'channel':
			return [change.channelId !== undefined ? slice('channel', { id: change.channelId }) : slice('channel', { groupDid: change.groupDid })];
		case 'event':
			return [change.eventUri !== undefined ? slice('event', { uri: change.eventUri }) : slice('event', { groupDid: change.groupDid })];
		case 'rsvp':
		case 'ticket':
			return [slice(change.table, { eventUri: change.eventUri, attendeeDid: change.did })];
		case 'notify_setting':
			return [slice('notify_setting', { did: change.did })];
		case 'chat_member':
			return [slice('chat_member', { chatId: change.chatId, memberDid: change.did })];
		default:
			return [];
	}
}

/**
 * Adds, for a slice that names a column outside the table's key (a group's channels or events: a
 * channel can be moved to another group), each row the copy now holds under it by its key. Without
 * that, a row the database moved out of the slice would leave the copy instead of being updated.
 */
export function withHeldKeys(tables: Tables, slices: readonly Slice[]): Slice[] {
	const out = [...slices];
	for (const s of slices) {
		const key = SHAPES[s.table].key as readonly string[];
		if (Object.keys(s.where).every((c) => key.includes(c))) continue;
		const table = tables[s.table] as Table<object>;
		for (const k of table.matching(s.where)) {
			const parts = k.split(SEP);
			out.push({ table: s.table, where: Object.fromEntries(key.map((c, n) => [c, parts[n]!])) });
		}
	}
	return out;
}

/** Above this many slices of one table in one read-back, narrow ones are widened to the first key column. */
const WIDEN_OVER = 64;

/**
 * The slices of each table, with repeats and slices inside a wider one dropped. A great many
 * (every membership of a removed group) are widened to their first key column (the whole group),
 * which reads back a superset: never wrong, and one condition instead of thousands.
 */
export function coalesce(slices: readonly Slice[]): Map<CachedName, Record<string, string>[]> {
	const byTable = new Map<CachedName, Record<string, string>[]>();
	for (const s of slices) {
		const list = byTable.get(s.table) ?? [];
		list.push({ ...s.where });
		byTable.set(s.table, list);
	}
	for (const [table, list] of byTable) {
		let wheres = list;
		if (wheres.length > WIDEN_OVER) {
			const first = SHAPES[table].key[0]!;
			wheres = wheres.map((w) => (Object.keys(w).length > 1 && first in w ? { [first]: w[first]! } : w));
		}
		byTable.set(table, minimal(wheres));
	}
	return byTable;
}

const whereKey = (w: Record<string, string>) =>
	Object.keys(w)
		.sort()
		.map((c) => `${c}=${w[c]}`)
		.join(SEP);

/** Drops repeats and any condition set that a smaller one already covers. */
function minimal(wheres: Record<string, string>[]): Record<string, string>[] {
	const sorted = [...wheres].sort((a, b) => Object.keys(a).length - Object.keys(b).length);
	const kept = new Map<string, Record<string, string>>();
	for (const w of sorted) {
		const cols = Object.keys(w);
		let covered = false;
		// Every subset of its columns (a key has at most three) that is already kept covers it.
		for (let mask = 0; mask < 1 << cols.length && !covered; mask++) {
			const sub: Record<string, string> = {};
			cols.forEach((c, n) => {
				if (mask & (1 << n)) sub[c] = w[c]!;
			});
			if (kept.has(whereKey(sub))) covered = true;
		}
		if (!covered) kept.set(whereKey(w), w);
	}
	return [...kept.values()];
}

// ---- Reading back -------------------------------------------------------------------------------

/** The database's rows for each table's conditions, all read in one snapshot. */
export async function readSlices(
	db: Db,
	wanted: Map<CachedName, Record<string, string>[]>
): Promise<Map<CachedName, { wheres: Record<string, string>[]; rows: object[] }>> {
	const entries = [...wanted.entries()].filter(([, wheres]) => wheres.length > 0);
	const out = new Map<CachedName, { wheres: Record<string, string>[]; rows: object[] }>();
	if (entries.length === 0) return out;
	const readAll = (tx: Db) =>
		Promise.all(
			entries.map(async ([table, wheres]) => {
				const whole = wheres.some((w) => Object.keys(w).length === 0);
				const condition = whole ? tx`true` : wheres.map((w) => andOf(tx, w)).reduce((a, b) => tx`${a} OR ${b}`);
				const raw = await tx`SELECT ${select(tx, table)} FROM ${tableRef(tx, table)} WHERE ${condition}`;
				const toRow = SOCIAL_TABLES[table].toRow as (r: postgres.Row) => object;
				out.set(table, { wheres: whole ? [{}] : wheres, rows: raw.map(toRow) });
			})
		);
	// One snapshot, so rows read from two tables agree with each other.
	await (db as postgres.Sql).begin('isolation level repeatable read read only', (tx) => readAll(tx));
	return out;
}

function andOf(db: Db, where: Record<string, string>): postgres.Fragment {
	const parts = Object.entries(where).map(([c, v]) => db`${db(c)} = ${v}`);
	return db`(${parts.reduce((a, b) => db`${a} AND ${b}`)})`;
}

/** Replaces what `tables` holds under each condition with what the database answered. */
export function applySlices(tables: Tables, read: Map<CachedName, { wheres: Record<string, string>[]; rows: object[] }>): void {
	for (const [name, { wheres, rows }] of read) {
		const table = tables[name] as Table<object>;
		for (const where of wheres) for (const k of table.matching(where)) table.delete(k);
		for (const row of rows) table.put(row);
	}
}
