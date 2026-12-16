/**
 * A fresh, migrated Postgres database per test file, on the local server from docker-compose.yml.
 * Tests never share a database, so several can run at once (and several people's at once).
 *
 *   const t = await createTestDb();
 *   afterAll(() => t.drop());
 *   ... use t.sql ...
 */

import { randomBytes } from 'node:crypto';
import type postgres from 'postgres';
import { createSql } from './client.ts';
import { runMigrations } from './migrate.ts';

/** The server tests create their databases on. Override with TEST_DATABASE_URL. */
export const LOCAL_ADMIN_URL =
	process.env.TEST_DATABASE_URL ?? 'postgres://dogpark:dogpark_dev@127.0.0.1:54339/dogpark';

export interface TestDb {
	sql: postgres.Sql;
	url: string;
	name: string;
	drop(): Promise<void>;
}

export async function createTestDb(label = 'test'): Promise<TestDb> {
	const name = `dogpark_${label.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}_${randomBytes(5).toString('hex')}`;
	const admin = createSql(LOCAL_ADMIN_URL, { max: 1 });
	try {
		await admin.unsafe(`CREATE DATABASE "${name}"`);
		// Two tests wait for Postgres to break a deadlock, which it looks for after a second by default.
		await admin.unsafe(`ALTER DATABASE "${name}" SET deadlock_timeout = '500ms'`);
	} catch (err) {
		throw new Error(
			`Could not create a test database on ${new URL(LOCAL_ADMIN_URL).host}. Is Postgres running? (docker compose up -d)`,
			{ cause: err }
		);
	} finally {
		await admin.end();
	}

	const target = new URL(LOCAL_ADMIN_URL);
	target.pathname = `/${name}`;
	const url = target.toString();
	const sql = createSql(url, { max: 4 });
	await runMigrations(sql);

	return {
		sql,
		url,
		name,
		async drop() {
			await sql.end({ timeout: 2 });
			const again = createSql(LOCAL_ADMIN_URL, { max: 1 });
			try {
				await again.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
			} finally {
				await again.end();
			}
		}
	};
}
