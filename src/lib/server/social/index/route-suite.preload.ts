/**
 * Runs the API's route tests on `PgServiceIndex` instead of the in-memory index:
 *
 *   bun run test:social-pg
 *
 * (every test file in `packages/api` that makes a harness; the others never touch the index). Each test
 * file gets its own database; each harness in it starts from empty social tables, with the
 * harnesses before it in that file closed first (so a write one of them left running cannot land
 * in the next test's world). Without `SOCIAL_TEST_INDEX=pg` this file does nothing.
 */

import { afterAll } from 'bun:test';
import type postgres from 'postgres';
import { HARNESS_INDEX_FACTORY, type HarnessIndexFactory } from '@dogpark/api/testing';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { routeSuiteIndex, type RouteSuiteIndex } from './route-suite.ts';

async function emptySocialTables(sql: postgres.Sql): Promise<void> {
	const tables = await sql<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'social\\_%'`;
	// Names from the catalog, never from input.
	await sql.unsafe(`TRUNCATE ${tables.map((t) => `"${t.name}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

if (process.env.SOCIAL_TEST_INDEX === 'pg') {
	let current: { file: string; db: TestDb; indexes: RouteSuiteIndex[] } | undefined;

	const closeAll = async () => {
		if (!current) return;
		await Promise.all(current.indexes.splice(0).map((index) => index.pg.close()));
	};
	const finishFile = async () => {
		await closeAll();
		await current?.db.drop();
		current = undefined;
	};

	const factory: HarnessIndexFactory = async ({ now }) => {
		// The test file running now; each gets a database of its own.
		const file = Bun.main;
		if (current?.file !== file) {
			await finishFile();
			current = { file, db: await createTestDb('route_suite'), indexes: [] };
		} else {
			await closeAll();
			await emptySocialTables(current.db.sql);
		}
		const index = await routeSuiteIndex(current.db.sql, now);
		current.indexes.push(index);
		return index;
	};
	(globalThis as Record<symbol, unknown>)[HARNESS_INDEX_FACTORY] = factory;
	afterAll(finishFile);
}
