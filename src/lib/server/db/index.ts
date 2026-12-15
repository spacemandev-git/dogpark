/**
 * The app's one Postgres client. Routes import `sql` from here and hand it to the functions in
 * `core/` (which take a `Db` so that scripts and tests can hand them their own).
 * Never import this file from `scripts/` or a test: it needs SvelteKit's environment.
 */

import { building } from '$app/env';
import { DATABASE_URL } from '$app/env/private';
import type postgres from 'postgres';
import { createSql } from './client.ts';

let client: postgres.Sql | undefined;

function connect(): postgres.Sql {
	if (building) throw new Error('The database is not available while the app is being built.');
	client ??= createSql(DATABASE_URL);
	return client;
}

/** Connects on first use, so importing this module never opens a connection by itself. */
export const sql: postgres.Sql = new Proxy((() => {}) as unknown as postgres.Sql, {
	apply: (_target, _this, args) => Reflect.apply(connect(), undefined, args),
	get: (_target, property) => {
		const real = connect();
		const value = Reflect.get(real, property, real);
		return typeof value === 'function' ? value.bind(real) : value;
	}
});

export type { Db } from './client.ts';
