/**
 * Applies the numbered SQL files in `/migrations`, each once and each in its own transaction.
 * `scripts/migrate.ts` runs this before a release starts; the tests run it on every fresh database.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type postgres from 'postgres';

const here = dirname(fileURLToPath(import.meta.url));

/** `/migrations` at the project root, wherever this module is loaded from. */
export const MIGRATIONS_DIR = resolve(here, '../../../../migrations');

/** Two releases starting at once must not both apply the same file. */
const LOCK_KEY = 7_316_001;

export async function runMigrations(
	sql: postgres.Sql,
	options: { dir?: string; log?: (line: string) => void } = {}
): Promise<string[]> {
	const dir = options.dir ?? MIGRATIONS_DIR;
	const log = options.log ?? (() => {});
	const files = (await readdir(dir)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();

	const reserved = await sql.reserve();
	const applied: string[] = [];
	try {
		await reserved`SELECT pg_advisory_lock(${LOCK_KEY})`;
		await reserved`
			CREATE TABLE IF NOT EXISTS schema_migrations (
				name        text PRIMARY KEY,
				applied_at  timestamptz NOT NULL DEFAULT now()
			)
		`;
		const done = new Set(
			(await reserved<{ name: string }[]>`SELECT name FROM schema_migrations`).map((row) => row.name)
		);

		for (const name of files) {
			if (done.has(name)) continue;
			const body = await readFile(join(dir, name), 'utf8');
			await reserved`BEGIN`;
			try {
				await reserved.unsafe(body);
				await reserved`INSERT INTO schema_migrations (name) VALUES (${name})`;
				await reserved`COMMIT`;
			} catch (err) {
				await reserved`ROLLBACK`;
				throw new Error(`Migration ${name} failed: ${err instanceof Error ? err.message : String(err)}`, {
					cause: err
				});
			}
			applied.push(name);
			log(`applied ${name}`);
		}
	} finally {
		await reserved`SELECT pg_advisory_unlock(${LOCK_KEY})`.catch(() => {});
		reserved.release();
	}
	return applied;
}
