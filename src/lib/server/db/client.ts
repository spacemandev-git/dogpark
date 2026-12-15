/**
 * Makes a Postgres.js client. The app, the scripts and the tests all build theirs here, so every
 * one of them sees the same column naming: snake_case in SQL, camelCase in TypeScript.
 */

import postgres from 'postgres';

/** A client or a transaction: everything in `core/` takes one of these as its first argument. */
export type Db = postgres.Sql | postgres.TransactionSql;

export interface CreateSqlOptions {
	/** Connections kept open. The app uses a handful; scripts and tests need one or two. */
	max?: number;
	/** Session-level read-only, for clients that must never write (the legacy importer's source). */
	readOnly?: boolean;
}

export function createSql(url: string, options: CreateSqlOptions = {}): postgres.Sql {
	if (!url) throw new Error('A Postgres connection string is required.');
	return postgres(url, {
		max: options.max ?? 10,
		idle_timeout: 30,
		connect_timeout: 15,
		transform: postgres.camel,
		onnotice: () => {},
		connection: options.readOnly ? { default_transaction_read_only: true } : {}
	});
}

/** Runs `fn` in a transaction, or straight on `db` when `db` already is one. */
export async function inTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
	const maybeRoot = db as postgres.Sql;
	if (typeof maybeRoot.begin === 'function') {
		return (await maybeRoot.begin((tx) => fn(tx))) as T;
	}
	return fn(db);
}
