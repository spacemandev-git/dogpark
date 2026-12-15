/**
 * Makes a local development database: creates it, migrates it, and fills it with made-up people.
 *
 *   bun scripts/dev-db.ts                 the database named in DATABASE_URL (.env)
 *   bun scripts/dev-db.ts dogpark_dev_x  another one beside it (prints its URL)
 *   bun scripts/dev-db.ts --reset         drop it first
 *   bun scripts/dev-db.ts --no-seed       schema only
 *
 * Local only: it refuses any host but localhost, because `--reset` drops the database.
 * The seed is invented: thirty people with handles under `.pack.dogpark.test` (one suspended), and
 * two communities, `bonfire` and `meadow`.
 */

import { createHash } from 'node:crypto';
import { createSql } from '../src/lib/server/db/client.ts';
import { runMigrations } from '../src/lib/server/db/migrate.ts';

const DEV_COMMUNITIES = [
	{ slug: 'bonfire', name: 'Bonfire', homeGroupDid: 'did:plc:bonfirehomegroup0000000a', accent: '#f4a259' },
	{ slug: 'meadow', name: 'Meadow', homeGroupDid: 'did:plc:meadowhomegroup00000000a', accent: '#8fc1e3' }
];

const args = process.argv.slice(2);
const reset = args.includes('--reset');
const seed = !args.includes('--no-seed');
const named = args.find((arg) => !arg.startsWith('--'));

const base = new URL(process.env.DATABASE_URL ?? 'postgres://dogpark:dogpark_dev@127.0.0.1:54339/dogpark_dev');
if (!['127.0.0.1', 'localhost', '::1'].includes(base.hostname)) {
	console.error(`Refusing to touch ${base.hostname}: this script is for a local database only.`);
	process.exit(1);
}
const name = named ?? base.pathname.slice(1);
if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) {
	console.error(`"${name}" is not a usable database name (lowercase letters, digits, underscores).`);
	process.exit(1);
}

const adminUrl = new URL(base);
adminUrl.pathname = '/postgres';
const targetUrl = new URL(base);
targetUrl.pathname = `/${name}`;

const admin = createSql(adminUrl.toString(), { max: 1 });
try {
	if (reset) await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	const [exists] = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`;
	if (!exists) await admin.unsafe(`CREATE DATABASE "${name}"`);
} catch (err) {
	console.error(`Could not reach Postgres at ${base.host}. Start it with: docker compose up -d --wait`);
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
} finally {
	await admin.end();
}

const sql = createSql(targetUrl.toString(), { max: 2 });
try {
	const applied = await runMigrations(sql);
	console.log(`${name}: ${applied.length} migration(s) applied.`);

	if (seed) {
		const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM accounts`;
		if (count > 0) {
			console.log(`${name}: already has ${count} accounts, not seeding. Use --reset to start over.`);
		} else {
			console.log(`${name}: seeded ${await seedDatabase()} accounts and ${DEV_COMMUNITIES.length} communities.`);
		}
	}
	console.log(`DATABASE_URL=${targetUrl.toString()}`);
} finally {
	await sql.end({ timeout: 5 });
}

// ── seed ─────────────────────────────────────────────────────────────────────────────────────

/** A repeatable stream of numbers, so every seeded database is the same. */
function rng(seedText: string) {
	let state = createHash('sha256').update(seedText).digest().readUInt32LE(0);
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 0x1_0000_0000;
	};
}

async function seedDatabase(): Promise<number> {
	const random = rng('dogpark-dev-seed');
	const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
	const first = ['Ada', 'Grace', 'Linus', 'Margaret', 'Dennis', 'Barbara', 'Ken', 'Radia', 'Alan', 'Hedy', 'Tim', 'Katherine', 'Joan', 'Edsger', 'Frances', 'Annie', 'Donald', 'Mary', 'Niklaus', 'Jean', 'Evelyn', 'Sophie', 'Shafi', 'Lynn'];
	const last = ['Okafor', 'Nakamura', 'Lindqvist', 'Abara', 'Petrov', 'Castillo', 'Mbeki', 'Haddad', 'Novak', 'Reyes', 'Tanaka', 'Oduya', 'Ferrand', 'Kowalski', 'Mehta', 'Sato', 'Larsen', 'Dubois'];
	const bios = ['Walks two greyhounds before work.', 'Here for the Saturday runs.', 'Bakes for every meetup.', 'Learning to fix bikes.', '', ''];
	const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
	/** A did:plc of the right shape, from a number. */
	const did = (i: number) => `did:plc:${createHash('sha256').update(`dev-account-${i}`).digest('hex').replace(/[0189]/g, 'a').slice(0, 24)}`;

	let made = 0;
	await sql.begin(async (tx) => {
		for (let i = 0; i < 30; i++) {
			const fullName = `${pick(first)} ${pick(last)}`;
			const local = `${fullName.toLowerCase().replace(/[^a-z]+/g, '')}${i}`;
			const suspended = i === 29;
			await tx`
				INSERT INTO accounts (did, handle, pds_url, issuer, email, email_verified, name, bio,
					is_suspended, suspended_at, suspend_reason, created_at, last_login_at)
				VALUES (${did(i)}, ${`${local}.pack.dogpark.test`}, 'https://pds.dogpark.test', 'https://pds.dogpark.test',
					${`${local}@example.com`}, ${random() < 0.8}, ${fullName}, ${pick(bios) || null},
					${suspended}, ${suspended ? daysAgo(2) : null}, ${suspended ? 'Invented: posted spam' : null},
					${daysAgo(120 - i * 3)}, ${random() < 0.7 ? daysAgo(Math.floor(random() * 20)) : null})
			`;
			made++;
		}

		for (const [i, c] of DEV_COMMUNITIES.entries()) {
			const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
			const now = new Date();
			await tx`INSERT INTO community_slugs (slug, community_id, taken_at) VALUES (${c.slug}, ${id}, ${now})`;
			await tx`
				INSERT INTO communities (id, slug, name, accent, listed, status, provision_step, provision_key,
					home_group_did, created_by, created_at, updated_at)
				VALUES (${id}, ${c.slug}, ${c.name}, ${c.accent}, true, 'active', 'active', ${`dev-${c.slug}`},
					${c.homeGroupDid}, ${did(0)}, ${now}, ${now})
			`;
			await tx`INSERT INTO community_groups (group_did, community_id, is_home, claimed_at) VALUES (${c.homeGroupDid}, ${id}, true, ${now})`;
		}
	});
	return made;
}
