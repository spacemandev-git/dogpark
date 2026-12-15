/**
 * Applies pending migrations to the database in DATABASE_URL.
 *
 *   bun scripts/migrate.ts
 *
 * Fly runs this as the release command, before a new version takes traffic. It is safe to run
 * any number of times and from two places at once (an advisory lock makes the second wait).
 */

import { createSql } from '../src/lib/server/db/client.ts';
import { runMigrations } from '../src/lib/server/db/migrate.ts';

const url = process.env.DATABASE_URL;
if (!url) {
	console.error('DATABASE_URL is not set.');
	process.exit(1);
}

const sql = createSql(url, { max: 1 });
try {
	const applied = await runMigrations(sql, { log: (line) => console.log(line) });
	console.log(applied.length ? `${applied.length} migration(s) applied.` : 'Nothing to migrate.');
} catch (err) {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
} finally {
	await sql.end({ timeout: 5 });
}
