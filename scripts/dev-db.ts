/**
 * Makes a local development database: creates it, migrates it, and fills it with two made-up
 * communities that work in the app.
 *
 *   bun scripts/dev-db.ts                 the database named in DATABASE_URL (.env)
 *   bun scripts/dev-db.ts dogpark_dev_x   another one beside it (prints its URL)
 *   bun scripts/dev-db.ts --reset         drop it first
 *   bun scripts/dev-db.ts --no-seed       schema only
 *
 * Local only: it refuses any host but localhost, because `--reset` drops the database.
 *
 * Everything in the seed is invented. With DEV_AUTH the memory gateway rebuilds any group it finds
 * in the index, so the seed writes the social tables through the Postgres index itself (the same
 * writes the API makes), and every account's DID is the one `/dev/login` gives its email: sign in
 * there as `avery@example.com` to run Bonfire, or `blair@example.com` to run Meadow.
 *
 *   Bonfire (bonfire.<host>)  home group of 25 people; Saturday hikes (a channel, an event),
 *                             Night market (asks to join), Bonfire organizers (private),
 *                             Book swap (invite only, run by someone else: Avery is not in it)
 *   Meadow (meadow.<host>)    home group of 9 people; Garden plots, Seed library
 *   Cass Okoro and Dara Venn are in both.
 */

import { createHash } from 'node:crypto';
import { BUILTIN_ROLES, NSID, POWERS, SELF, powersToPermissions, recordUri, BOT_ROLE_PERMISSIONS } from '@dogpark/shared';
import { createSql } from '../src/lib/server/db/client.ts';
import { runMigrations } from '../src/lib/server/db/migrate.ts';
import { createPgServiceIndex } from '../src/lib/server/social/index/index.ts';
import { memoryDidFor } from '../packages/api/src/atproto/memory/index.ts';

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
/** Development communities answer at `<slug>.<this host>`. */
const platformHost = (() => {
	try {
		return new URL(process.env.PUBLIC_URL ?? 'http://localhost:5173').hostname;
	} catch {
		return 'localhost';
	}
})();

// ── seed ─────────────────────────────────────────────────────────────────────────────────────

/** The DID `/dev/login` gives an email, so signing in there lands on the seeded account. */
const devDid = (email: string) => `did:plc:dev${createHash('sha256').update(email).digest('hex').slice(0, 21)}`;
/** A stable group DID from a name. */
const groupDid = (key: string) => `did:plc:${createHash('sha256').update(`dev-group-${key}`).digest('hex').replace(/[0189]/g, 'a').slice(0, 24)}`;

interface Person {
	key: string;
	name: string;
	bio: string;
}

/** Invented people. The key is the email's local part and the handle's first label. */
const PEOPLE: Person[] = [
	{ key: 'avery', name: 'Avery Quill', bio: 'Keeps the Bonfire calendar and the kettle going.' },
	{ key: 'blair', name: 'Blair Thornton', bio: 'Grows far too many squash.' },
	{ key: 'cass', name: 'Cass Okoro', bio: 'Hikes on Saturdays, gardens on Sundays.' },
	{ key: 'dara', name: 'Dara Venn', bio: 'Swaps seeds and paperbacks.' },
	{ key: 'elio', name: 'Elio Marsh', bio: 'Runs the night market stall with the dumplings.' },
	{ key: 'fern', name: 'Fern Adeyemi', bio: '' },
	{ key: 'gil', name: 'Gil Sorensen', bio: 'Book swap host. Bring one, take one.' },
	{ key: 'hana', name: 'Hana Kruger', bio: 'Trail maps and bad puns.' },
	{ key: 'ivo', name: 'Ivo Brennan', bio: '' },
	{ key: 'jules', name: 'Jules Amari', bio: 'New in town.' },
	{ key: 'kit', name: 'Kit Moreau', bio: 'Photographs every sunset.' },
	{ key: 'lark', name: 'Lark Pennington', bio: '' },
	{ key: 'milo', name: 'Milo Ostrander', bio: 'Brings the folding chairs.' },
	{ key: 'nell', name: 'Nell Varga', bio: 'Organiser. Ask me about volunteering.' },
	{ key: 'otto', name: 'Otto Rasmussen', bio: '' },
	{ key: 'pia', name: 'Pia Calloway', bio: 'Night owl, morning hiker, somehow.' },
	{ key: 'quinn', name: 'Quinn Delacroix', bio: '' },
	{ key: 'rhea', name: 'Rhea Whitlock', bio: 'Reads anything with a map in the front.' },
	{ key: 'sol', name: 'Sol Ibarra', bio: '' },
	{ key: 'tamsin', name: 'Tamsin Hale', bio: 'Two dogs, one bike.' },
	{ key: 'uma', name: 'Uma Fairbanks', bio: '' },
	{ key: 'vale', name: 'Vale Corrigan', bio: 'Plays guitar badly, loudly.' },
	{ key: 'wren', name: 'Wren Abernathy', bio: '' },
	{ key: 'xavi', name: 'Xavi Lindgren', bio: 'Compost enthusiast.' },
	{ key: 'yara', name: 'Yara Ellison', bio: 'Seed library volunteer.' },
	{ key: 'zeb', name: 'Zeb Harrow', bio: '' },
	{ key: 'arlo', name: 'Arlo Kestrel', bio: 'Waters plot 7.' },
	{ key: 'bea', name: 'Bea Thistlewood', bio: '' },
	{ key: 'cyrus', name: 'Cyrus Plum', bio: 'Suspended account, for testing.' }
];
const SUSPENDED = 'cyrus';

type Policy = 'open' | 'approval' | 'invite';

interface GroupSeed {
	key: string;
	community: 'bonfire' | 'meadow';
	home?: boolean;
	name: string;
	description: string;
	visibility: 'public' | 'private';
	joinPolicy: Policy;
	listed: boolean;
	admins: string[];
	members: string[];
}

const BONFIRE_HOME = [
	'avery', 'cass', 'dara', 'elio', 'fern', 'gil', 'hana', 'ivo', 'jules', 'kit', 'lark', 'milo', 'nell',
	'otto', 'pia', 'quinn', 'rhea', 'sol', 'tamsin', 'uma', 'vale', 'wren', 'xavi', 'zeb', 'bea'
];
const MEADOW_HOME = ['blair', 'cass', 'dara', 'yara', 'arlo', 'xavi', 'fern', 'bea', 'zeb'];

const GROUPS: GroupSeed[] = [
	{
		key: 'bonfire', community: 'bonfire', home: true, name: 'Bonfire',
		description: 'Neighbors who meet around the fire pit on Fridays, and plan everything else from here.',
		visibility: 'public', joinPolicy: 'open', listed: true, admins: ['avery'], members: BONFIRE_HOME
	},
	{
		key: 'hikes', community: 'bonfire', name: 'Saturday hikes',
		description: 'A walk every Saturday at 8. Routes are posted on Thursday.',
		visibility: 'public', joinPolicy: 'open', listed: true, admins: ['avery', 'hana'],
		members: ['avery', 'hana', 'cass', 'kit', 'pia', 'tamsin', 'milo', 'rhea', 'sol']
	},
	{
		key: 'market', community: 'bonfire', name: 'Night market',
		description: 'Stallholders and helpers for the first-Friday night market.',
		visibility: 'public', joinPolicy: 'approval', listed: true, admins: ['elio'],
		members: ['elio', 'avery', 'vale', 'uma', 'otto', 'jules']
	},
	{
		key: 'organizers', community: 'bonfire', name: 'Bonfire organizers',
		description: 'Planning, money and rotas.',
		visibility: 'private', joinPolicy: 'approval', listed: true, admins: ['nell'],
		members: ['nell', 'avery', 'milo', 'wren']
	},
	{
		key: 'books', community: 'bonfire', name: 'Book swap',
		description: 'One shelf, many readers. By invitation, so the shelf stays manageable.',
		visibility: 'public', joinPolicy: 'invite', listed: true, admins: ['gil'],
		members: ['gil', 'rhea', 'dara', 'lark', 'quinn']
	},
	{
		key: 'meadow', community: 'meadow', home: true, name: 'Meadow',
		description: 'The community garden on Alder Street: plots, tools and the seed library.',
		visibility: 'public', joinPolicy: 'open', listed: true, admins: ['blair'], members: MEADOW_HOME
	},
	{
		key: 'plots', community: 'meadow', name: 'Garden plots',
		description: 'Who has which plot, watering swaps, and what is ready to pick.',
		visibility: 'public', joinPolicy: 'open', listed: true, admins: ['blair'],
		members: ['blair', 'cass', 'arlo', 'xavi', 'fern']
	},
	{
		key: 'seeds', community: 'meadow', name: 'Seed library',
		description: 'Borrow seeds in spring, return some in autumn.',
		visibility: 'public', joinPolicy: 'approval', listed: true, admins: ['yara'],
		members: ['yara', 'dara', 'bea', 'zeb']
	}
];

const COMMUNITIES = [
	{ slug: 'bonfire', name: 'Bonfire', accent: '#e8875b', description: 'Neighbors who meet around the fire pit on Fridays.' },
	{ slug: 'meadow', name: 'Meadow', accent: '#6fae8c', description: 'The community garden on Alder Street.' }
];

async function seedDatabase(): Promise<{ people: number; groups: number }> {
	const DAY = 86_400_000;
	const now = Date.now();
	const ago = (days: number) => now - days * DAY;
	const email = (key: string) => `${key}@example.com`;
	const didOf = (key: string) => devDid(email(key));
	const handleOf = (key: string) => `${key}.pack.dogpark.test`;
	const service = memoryDidFor(process.env.SERVICE_ACCOUNT_HANDLE || 'app.dogpark.test');

	// Accounts: the site's own table, as a sign-in would have made them.
	await sql.begin(async (tx) => {
		for (const [i, p] of PEOPLE.entries()) {
			const suspended = p.key === SUSPENDED;
			await tx`
				INSERT INTO accounts (did, handle, pds_url, issuer, email, email_verified, name, bio,
					is_suspended, suspended_at, suspend_reason, created_at, last_login_at)
				VALUES (${didOf(p.key)}, ${handleOf(p.key)}, 'dev:local', 'dev:local', ${email(p.key)}, true, ${p.name},
					${p.bio || null}, ${suspended}, ${suspended ? new Date(ago(2)) : null}, ${suspended ? 'Invented: posted spam' : null},
					${new Date(ago(200 - i * 5))}, ${new Date(ago(i % 9))})
			`;
		}
		for (const [i, c] of COMMUNITIES.entries()) {
			const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
			const at = new Date(ago(180));
			const owner = c.slug === 'bonfire' ? 'avery' : 'blair';
			await tx`INSERT INTO community_slugs (slug, community_id, taken_at) VALUES (${c.slug}, ${id}, ${at})`;
			await tx`
				INSERT INTO communities (id, slug, name, description, accent, listed, status, provision_step, provision_key,
					home_group_did, created_by, created_at, updated_at)
				VALUES (${id}, ${c.slug}, ${c.name}, ${c.description}, ${c.accent}, true, 'active', 'active', ${`dev-${c.slug}`},
					${groupDid(c.slug)}, ${didOf(owner)}, ${at}, ${at})
			`;
			for (const g of GROUPS.filter((g) => g.community === c.slug)) {
				await tx`INSERT INTO community_groups (group_did, community_id, is_home, claimed_at)
					VALUES (${groupDid(g.key)}, ${id}, ${g.home === true}, ${at})`;
			}
		}
	});

	// The social tables, through the index so every counter and sequence is its own.
	const quiet = { info() {}, warn: console.warn, error: console.error };
	const index = await createPgServiceIndex({ db: sql, changes: { publish() {} }, now: () => Date.now(), log: quiet });
	try {
		await index.putUser({ did: service, handle: process.env.SERVICE_ACCOUNT_HANDLE || 'app.dogpark.test', displayName: 'App', avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: ago(200), updatedAt: ago(200) });
		for (const [i, p] of PEOPLE.entries()) {
			const did = didOf(p.key);
			await index.putUser({ did, handle: handleOf(p.key), displayName: p.name, avatarUrl: '', bio: p.bio, e2eePublicKey: '', createdAt: ago(200 - i * 5), updatedAt: ago(10) });
			await index.putUserPrivate({ did, onboarded: true, keyBackup: '', location: '' });
		}

		const adminPermissions = ['include:org.atgrp.authManageAdmin', 'space:*?collection=*', ...powersToPermissions(POWERS)];
		for (const g of GROUPS) {
			const did = groupDid(g.key);
			const handle = g.home ? `${g.community}.${platformHost}` : `${g.key}.groups.dogpark.test`;
			await index.putGroup({
				did, handle, name: g.name, description: g.description, avatarUrl: '', bannerUrl: '',
				visibility: g.visibility, joinPolicy: g.joinPolicy, listed: g.listed,
				createdAt: ago(170), updatedAt: ago(20), area: '', createGroups: g.home ? 'managers' : ''
			});
			const roles = [
				{ roleId: BUILTIN_ROLES.admin, name: 'Admin', description: 'Runs the group.', powers: JSON.stringify([...POWERS]), permissions: JSON.stringify(adminPermissions), canAssign: '["*"]', isDefault: false, isBot: false, position: 0 },
				{ roleId: BUILTIN_ROLES.member, name: 'Member', description: '', powers: '[]', permissions: '[]', canAssign: '[]', isDefault: true, isBot: false, position: 900 },
				{ roleId: BUILTIN_ROLES.app, name: 'App', description: 'Keeps the app in sync with this group.', powers: '[]', permissions: JSON.stringify(['space:*?read', ...BOT_ROLE_PERMISSIONS]), canAssign: '[]', isDefault: false, isBot: true, position: 1000 }
			];
			for (const role of roles) await index.putRole({ groupDid: did, color: '', emoji: '', ...role });
			const everyone = [...new Set([...g.admins, ...g.members])];
			for (const [i, key] of everyone.entries()) {
				const roleIds = g.admins.includes(key) ? [BUILTIN_ROLES.member, BUILTIN_ROLES.admin] : [BUILTIN_ROLES.member];
				await index.putMembership({ groupDid: did, memberDid: didOf(key), roles: JSON.stringify(roleIds), joinedAt: ago(160 - i * 4), confirmed: true });
			}
			await index.putMembership({ groupDid: did, memberDid: service, roles: JSON.stringify([BUILTIN_ROLES.app]), joinedAt: ago(170), confirmed: true });
		}

		// Someone waiting to join the night market, and an invitation to the book swap.
		await index.putJoinRequest({ groupDid: groupDid('market'), memberDid: didOf('kit'), message: 'I can help set up the lights.', createdAt: ago(1) });
		await index.putInvite({ groupDid: groupDid('books'), memberDid: didOf('avery'), invitedBy: didOf('gil'), message: '', createdAt: ago(2), expiresAt: now + 14 * DAY });

		const board = (group: string) => ({ authority: groupDid(group), type: NSID.boardSpace, skey: SELF });
		let rk = 0;
		const rkey = () => `3kdevseed${String(rk++).padStart(4, 'a').replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!)}`;
		const post = async (group: string, author: string, text: string, days: number, poll?: { options: string[]; endsAt: number }) => {
			const uri = recordUri({ ...board(group), repo: didOf(author), collection: NSID.post, rkey: rkey() });
			await index.putPost({ uri, groupDid: groupDid(group), authorDid: didOf(author), text, facets: '', media: '', embed: '', createdAt: ago(days), editedAt: 0, hidden: false, poll: poll ? JSON.stringify(poll) : '' });
			return uri;
		};
		const comment = async (group: string, postUri: string, author: string, text: string, days: number) => {
			const uri = recordUri({ ...board(group), repo: didOf(author), collection: NSID.comment, rkey: rkey() });
			await index.putComment({ uri, postUri, parentUri: '', groupDid: groupDid(group), authorDid: didOf(author), text, facets: '', media: '', embed: '', depth: 0, createdAt: ago(days), editedAt: 0, hidden: false });
		};

		const welcome = await post('bonfire', 'avery', 'Welcome to Bonfire. Say hello below, and join the groups that suit you: hikes, the night market and the book swap are all here.', 30);
		await comment('bonfire', welcome, 'jules', 'Hello! Moved here last month.', 29);
		await comment('bonfire', welcome, 'tamsin', 'Welcome Jules, come on Saturday.', 29);
		const pollUri = await post('bonfire', 'nell', 'Which Friday suits the winter potluck?', 3, { options: ['12 December', '19 December', '9 January'], endsAt: now + 5 * DAY });
		await index.setPollVote(pollUri, didOf('milo'), 0, ago(2));
		await index.setPollVote(pollUri, didOf('wren'), 1, ago(2));
		await index.setPollVote(pollUri, didOf('pia'), 1, ago(1));
		await post('bonfire', 'milo', 'Found a blue scarf by the fire pit last Friday. It is on the hook by the gate.', 1);
		const route = await post('hikes', 'hana', 'Saturday: the ridge loop, 9 km, back by noon. Meet at the north car park.', 2);
		await comment('hikes', route, 'cass', 'Count me in.', 2);
		await comment('hikes', route, 'kit', 'Bringing a flask of tea.', 1);
		await post('market', 'elio', 'Stall list for Friday is up. Two spaces left near the entrance.', 4);
		await post('organizers', 'nell', 'Budget for the winter potluck: 120 for food, 40 for the hall.', 6);
		await post('books', 'gil', 'This month: anything set by the sea.', 8);
		const plots = await post('plots', 'blair', 'Tomatoes in plots 3 to 7 are ready. Pick what you need.', 2);
		await comment('plots', plots, 'arlo', 'Plot 7 says thank you.', 1);
		await post('meadow', 'blair', 'Tool shed is open every weekend from 9. The code is on the board inside the gate.', 10);
		await post('seeds', 'yara', 'Bean seeds are back in stock. Sign them out in the book.', 5);

		// A channel in the hike group, with a few messages.
		const skey = 'trail-chat';
		const channelId = `at:space/${groupDid('hikes')}/${NSID.channelSpace}/${skey}`;
		await index.putChannel({ id: channelId, groupDid: groupDid('hikes'), name: 'trail-chat', description: 'Lifts, weather and who is running late.', readRoles: '[]', createdAt: ago(60) });
		const say = async (author: string, text: string, minutes: number) => {
			const uri = recordUri({ authority: groupDid('hikes'), type: NSID.channelSpace, skey, repo: didOf(author), collection: NSID.message, rkey: rkey() });
			await index.putChannelMessage({ uri, channelId, groupDid: groupDid('hikes'), authorDid: didOf(author), text, facets: '', media: '', embed: '', replyTo: '', createdAt: now - minutes * 60_000, editedAt: 0, hidden: false });
		};
		await say('hana', 'Forecast says dry until two.', 180);
		await say('pia', 'Can anyone give me a lift from the station?', 120);
		await say('sol', 'I can, I pass it at 7:40.', 100);

		// Two upcoming events.
		const events = [
			{ group: 'hikes', by: 'hana', name: 'Ridge loop walk', days: 4, hours: 8, place: 'North car park' },
			{ group: 'bonfire', by: 'avery', name: 'Friday fire and potluck', days: 9, hours: 18, place: 'The fire pit, Alder Street' }
		];
		for (const e of events) {
			const day = new Date(now + e.days * DAY);
			day.setHours(e.hours, 0, 0, 0);
			const uri = recordUri({ authority: groupDid(e.group), type: NSID.eventsSpace, skey: SELF, repo: groupDid(e.group), collection: NSID.event, rkey: rkey() });
			await index.putEvent({
				uri, groupDid: groupDid(e.group), name: e.name, description: 'Everyone welcome. Bring a friend.', bannerUrl: '',
				startsAt: day.getTime(), endsAt: day.getTime() + 3 * 3_600_000, timezone: 'Europe/London',
				location: JSON.stringify({ name: e.place }), showAttendees: true, shareable: false, requiresApproval: false, capacity: 0,
				hosts: JSON.stringify([didOf(e.by)]), shareToken: '', createdBy: didOf(e.by), createdAt: ago(5), updatedAt: ago(5), cancelled: false
			});
		}
	} finally {
		await index.close();
	}
	return { people: PEOPLE.length, groups: GROUPS.length };
}

// ── run ──────────────────────────────────────────────────────────────────────────────────────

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

const sql = createSql(targetUrl.toString(), { max: 4 });
try {
	const applied = await runMigrations(sql);
	console.log(`${name}: ${applied.length} migration(s) applied.`);

	if (seed) {
		const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM accounts`;
		if (count > 0) {
			console.log(`${name}: already has ${count} accounts, not seeding. Use --reset to start over.`);
		} else {
			const made = await seedDatabase();
			console.log(`${name}: seeded ${made.people} people, ${made.groups} groups in 2 communities (bonfire, meadow).`);
			console.log(`  Sign in at /dev/login as avery@example.com (runs Bonfire) or blair@example.com (runs Meadow).`);
		}
	}
	console.log(`DATABASE_URL=${targetUrl.toString()}`);
} finally {
	await sql.end({ timeout: 5 });
}
