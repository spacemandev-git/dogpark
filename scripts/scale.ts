/**
 * Measures the social server at a size nobody has reached: one group of 20,000 members and a
 * deployment of 2,000 groups, on a local Postgres. Not part of the test suite (it takes a minute
 * and needs its own database); `docs/scale.md` says how to read what it prints.
 *
 *   bun scripts/scale.ts                       makes `dogpark_scale` afresh, fills it, measures, drops it
 *   bun scripts/scale.ts --keep                leaves the database in place afterwards
 *
 * What it measures, all in this one process:
 * - loading the index (time, and the process's memory before and after);
 * - opening a member list (the live view and the first page through the API), paging it to the
 *   end, searching it, with the bytes each answer is;
 * - people search in the community whose home group is the large one;
 * - one idle reconciler sweep over every group: gateway calls, and the requests those calls make
 *   against a real group host and PDS, counted with the live gateway's rules (below), and time.
 *
 * Local only: it refuses any database host but localhost.
 */

import { createHash } from 'node:crypto';
import { BOT_ROLE_PERMISSIONS, BUILTIN_ROLES, NSID, POWERS, SELF, powersToPermissions, spaceUri, type SpaceRef } from '@dogpark/shared';
import type { ServiceIndex } from '@dogpark/index';
import { createSql } from '../src/lib/server/db/client.ts';
import { runMigrations } from '../src/lib/server/db/migrate.ts';
import { createPgServiceIndex } from '../src/lib/server/social/index/index.ts';
import { runView } from '../src/lib/server/social/hub/views.ts';
import { noopSink } from '../src/lib/server/social/db/index.ts';
import { createHarness } from '../packages/api/src/testing/harness.ts';
import { createReconciler } from '../packages/api/src/sync/reconciler.ts';
import type { Gateway } from '../packages/api/src/atproto/gateway.ts';
import type { MemoryIndex } from '../packages/api/src/testing/memory-index.ts';

const BIG_MEMBERS = 20_000;
const GROUPS = 2_000;
const SMALL_MEMBERS = 10;
const DB_NAME = 'dogpark_scale';
const keep = process.argv.includes('--keep');

const base = new URL(process.env.DATABASE_URL ?? 'postgres://dogpark:dogpark_dev@127.0.0.1:54339/dogpark_dev');
if (!['127.0.0.1', 'localhost', '::1'].includes(base.hostname)) throw new Error('Local databases only.');
const adminUrl = new URL(base);
adminUrl.pathname = '/postgres';
const url = new URL(base);
url.pathname = `/${DB_NAME}`;

const mib = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MiB`;
const kib = (n: number) => `${(n / 1024).toFixed(1)} KiB`;
const ms = (n: number) => `${n.toFixed(1)} ms`;
const memory = () => {
  Bun.gc(true);
  const m = process.memoryUsage();
  return { rss: m.rss, heap: m.heapUsed };
};
async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const at = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - at };
}
const results: [string, string][] = [];
const note = (what: string, value: string) => {
  results.push([what, value]);
  console.log(`${what.padEnd(58)} ${value}`);
};

const did = (kind: string, n: number) => `did:plc:${createHash('sha256').update(`${kind}-${n}`).digest('hex').replace(/[0189]/g, 'a').slice(0, 24)}`;

// ── the database ──────────────────────────────────────────────────────────────────────────────

const admin = createSql(adminUrl.toString(), { max: 1 });
await admin.unsafe(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
await admin.unsafe(`CREATE DATABASE ${DB_NAME}`);
const db = createSql(url.toString(), { max: 10 });
await runMigrations(db);

const service = 'did:plc:scaleservice00000000000';
const big = did('group', 0);
const people = Array.from({ length: BIG_MEMBERS + GROUPS * SMALL_MEMBERS }, (_, i) => did('person', i));
const first = ['Avery', 'Blair', 'Cass', 'Dara', 'Emery', 'Finley', 'Gray', 'Harper', 'Indy', 'Jules', 'Kai', 'Lane', 'Morgan', 'Noor', 'Oakley', 'Parker'];
const last = ['Okoro', 'Venn', 'Lindqvist', 'Moreau', 'Haddad', 'Kowalski', 'Nakamura', 'Osei', 'Petrov', 'Quinn', 'Rossi', 'Sato'];

console.log(`Filling ${DB_NAME}: ${people.length} people, ${GROUPS + 1} groups…`);
const seedStart = performance.now();
const at = Date.UTC(2026, 5, 1);
await db`INSERT INTO social_users (did, handle, display_name, created_at, updated_at)
         SELECT * FROM unnest(${people}::text[], ${people.map((_, i) => `p${i}.pack.test`)}::text[],
                              ${people.map((_, i) => `${first[i % first.length]} ${last[Math.floor(i / first.length) % last.length]} ${i}`)}::text[],
                              ${people.map(() => at)}::float8[], ${people.map(() => at)}::float8[])`;
await db`INSERT INTO social_users (did, handle, display_name) VALUES (${service}, 'app.dogpark.test', 'Dog Park')`;
await db`INSERT INTO social_user_private (did, onboarded) SELECT did, true FROM social_users`;

const groups = [big, ...Array.from({ length: GROUPS }, (_, i) => did('group', i + 1))];
await db`INSERT INTO social_groups (did, handle, name, visibility, join_policy, listed, created_at, updated_at)
         SELECT d, 'g' || n || '.groups.test', 'Group ' || n, CASE WHEN n % 3 = 0 THEN 'private' ELSE 'public' END, 'open', true, ${at}, ${at}
           FROM unnest(${groups}::text[]) WITH ORDINALITY AS t(d, n)`;
const roleRows = (g: string) => [
  [g, BUILTIN_ROLES.admin, 'Admin', JSON.stringify(POWERS), JSON.stringify(powersToPermissions(POWERS)), false, false, 0],
  [g, 'moderator', 'Moderator', JSON.stringify(['moderate', 'manageMembers']), JSON.stringify(powersToPermissions(['moderate', 'manageMembers'])), false, false, 1],
  [g, BUILTIN_ROLES.member, 'Member', '[]', '[]', true, false, 2],
  [g, BUILTIN_ROLES.app, 'Dog Park', '[]', JSON.stringify(BOT_ROLE_PERMISSIONS), false, true, 3],
] as const;
const roles = groups.flatMap(roleRows);
await db`INSERT INTO social_roles (group_did, role_id, name, powers, permissions, is_default, is_bot, position)
         SELECT * FROM unnest(${roles.map((r) => r[0])}::text[], ${roles.map((r) => r[1])}::text[], ${roles.map((r) => r[2])}::text[],
                              ${roles.map((r) => r[3])}::text[], ${roles.map((r) => r[4])}::text[], ${roles.map((r) => r[5])}::bool[],
                              ${roles.map((r) => r[6])}::bool[], ${roles.map((r) => r[7])}::int[])`;
// The large group: 3 admins, 12 moderators, everyone else a member. Each small group: its own ten.
const memberships: [string, string, string][] = [];
for (let i = 0; i < BIG_MEMBERS; i++) {
  const r = i < 3 ? [BUILTIN_ROLES.member, BUILTIN_ROLES.admin] : i < 15 ? [BUILTIN_ROLES.member, 'moderator'] : [BUILTIN_ROLES.member];
  memberships.push([big, people[i]!, JSON.stringify(r)]);
}
for (let g = 0; g < GROUPS; g++) {
  for (let k = 0; k < SMALL_MEMBERS; k++) {
    const r = k === 0 ? [BUILTIN_ROLES.member, BUILTIN_ROLES.admin] : [BUILTIN_ROLES.member];
    memberships.push([groups[g + 1]!, people[BIG_MEMBERS + g * SMALL_MEMBERS + k]!, JSON.stringify(r)]);
  }
}
for (const g of groups) memberships.push([g, service, JSON.stringify([BUILTIN_ROLES.app])]);
for (let i = 0; i < memberships.length; i += 50_000) {
  const chunk = memberships.slice(i, i + 50_000);
  await db`INSERT INTO social_memberships (group_did, member_did, roles, joined_at, confirmed)
           SELECT g, m, r, ${at} + n, true FROM unnest(${chunk.map((x) => x[0])}::text[], ${chunk.map((x) => x[1])}::text[], ${chunk.map((x) => x[2])}::text[])
             WITH ORDINALITY AS t(g, m, r, n)`;
}
// What the index maintains, set once here as its writes would have.
await db`UPDATE social_groups g SET member_count = (SELECT count(*) FROM social_memberships m WHERE m.group_did = g.did AND m.member_did <> ${service})`;
await db.unsafe(`DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'social_memberships' AND column_name = 'rank') THEN
    UPDATE social_memberships m SET rank = social_member_rank(m.group_did, m.role_ids);
    UPDATE social_memberships m SET sort_name = u.sort_name FROM (SELECT did, lower(coalesce(nullif(display_name, ''), handle)) AS sort_name FROM social_users) u WHERE u.did = m.member_did;
  END IF;
END $$`);
await db`ANALYZE`;
note('seed (people, groups, memberships)', `${people.length} / ${groups.length} / ${memberships.length} in ${ms(performance.now() - seedStart)}`);

// ── the index ─────────────────────────────────────────────────────────────────────────────────

const before = memory();
const loaded = await timed(() => createPgServiceIndex({ db, changes: noopSink, now: () => Date.now(), log: { info() {}, warn() {}, error() {} } }));
const index = loaded.value;
const after = memory();
note('index load', ms(loaded.ms));
note('process memory before the index (rss / heap)', `${mib(before.rss)} / ${mib(before.heap)}`);
note('process memory with the index loaded (rss / heap)', `${mib(after.rss)} / ${mib(after.heap)}`);

// ── member lists ──────────────────────────────────────────────────────────────────────────────

const viewer = people[42]!;
const newApi = typeof (index as { pageMembers?: unknown }).pageMembers === 'function';
{
  // The live view a member list opens with.
  const args = (newApi ? [big, 50] : [big]) as never;
  const open = await timed(() => runView(db, 'group_members', args, viewer));
  note(`live view group_members ${newApi ? '(first 50)' : '(everyone)'}`, `${open.value.rows.length} rows, ${kib(JSON.stringify(open.value.rows).length)}, ${ms(open.ms)}`);
  // Re-running it is what every join in the group costs each person looking at the list.
  const again = await timed(() => runView(db, 'group_members', args, viewer));
  note('  re-run after a change (each viewer)', ms(again.ms));
}

const h = await createHarness({ index: index as unknown as MemoryIndex });
h.communities.add({ id: 'big', name: 'Big', origin: 'http://big.localhost' });
h.communities.setHome('big', big);
const identity = { did: viewer, handle: 'p42.pack.test', sessionId: 'scale', access: 'granted' as const };
const get = async (path: string, query: Record<string, string>, community = 'big') => {
  const res = await timed(() => h.request('GET', path, { identity, query, community }));
  return { ...res, bytes: JSON.stringify(res.value.body).length, body: res.value.body as Record<string, unknown> };
};

if (newApi) {
  const firstPage = await get(`/api/groups/${big}/members`, { limit: '50' });
  note('GET members, first page of 50', `${kib(firstPage.bytes)}, ${ms(firstPage.ms)}`);
  let next = firstPage.body.next as string | null;
  let pages = 1;
  let seen = (firstPage.body.members as unknown[]).length;
  let total = firstPage.ms;
  let bytes = firstPage.bytes;
  let slowest = firstPage.ms;
  while (next) {
    const page = await get(`/api/groups/${big}/members`, { limit: '100', after: next });
    pages++;
    seen += (page.body.members as unknown[]).length;
    total += page.ms;
    bytes += page.bytes;
    slowest = Math.max(slowest, page.ms);
    next = page.body.next as string | null;
  }
  note('  paged to the end (pages of 100)', `${seen} members in ${pages} pages, ${mib(bytes)}, ${ms(total)} total, slowest ${ms(slowest)}`);
  const search = await get(`/api/groups/${big}/members`, { q: 'morgan', limit: '50' });
  note('GET members?q=morgan', `${(search.body.members as unknown[]).length} found, ${kib(search.bytes)}, ${ms(search.ms)}`);
  const rare = await get(`/api/groups/${big}/members`, { q: 'p19999', limit: '50' });
  note('GET members?q=p19999 (one match, by handle)', `${(rare.body.members as unknown[]).length} found, ${ms(rare.ms)}`);
} else {
  note('GET members (paged)', 'not in this version: the client loads everyone through the live view');
}
{
  const search = await get('/api/users/search', { q: 'morgan', limit: '20' });
  note('people search in the community (q=morgan)', `${(search.body.users as unknown[]).length} found, ${kib(search.bytes)}, ${ms(search.ms)}`);
  const inGroup = await get('/api/users/search', { q: 'morgan', limit: '20', groupDid: big });
  note('people search in the large group (q=morgan)', `${(inGroup.body.users as unknown[]).length} found, ${ms(inGroup.ms)}`);
}
{
  // Someone who runs the community lists its groups.
  const adminIdentity = { did: people[0]!, handle: 'p0.pack.test', sessionId: 'scale-admin', access: 'granted' as const };
  for (const g of groups.slice(1, 201)) await h.communities.claimGroup('big', g);
  const res = await timed(() => h.request('GET', '/api/community/groups', { identity: adminIdentity, query: { limit: '100' }, community: 'big' }));
  note('GET /api/community/groups (100 of 201)', `${kib(JSON.stringify(res.value.body).length)}, ${ms(res.ms)}`);
}

// ── one idle sweep ────────────────────────────────────────────────────────────────────────────

/**
 * Requests one gateway call makes against real servers, by the live gateway's rules
 * (`packages/api/src/atproto/live/`): reading a space lists its writers (1000 a page) and fetches
 * each writer's repo; a credential (getDelegationToken at our PDS, authorizeSpaceSync at the group
 * host) is renewed when its ten minutes are up, which a sweep every five minutes meets every other
 * time; watching asks for a fresh one, resolving the authority's DID again; `readGroup` is
 * `getGroup` plus a read of the members space, whose writers are the group and each member who
 * confirmed; `spaceRevision` is one `listWriters` from the last revision seen.
 */
const counts = { readGroup: 0, readSpace: 0, watchSpace: 0, spaceRevision: 0, listServiceGroups: 0, requests: 0, recordsRead: 0 };
const writersOf = (space: SpaceRef, records: number) => {
  if (space.type === NSID.atgrpMembers) return 1 + (index.getGroup(space.authority)?.memberCount ?? 0);
  return Math.max(1, Math.min(records, 1));
};
// Two requests per renewal. The earlier sweep (every 5 minutes) renewed every other time; the
// current one (every 30) outlives the ten-minute credential, so every revision asked renews.
let credentialAmortised = 1;
const counted: Gateway = Object.create(h.gateway) as Gateway;
counted.readGroup = async (groupDid) => {
  counts.readGroup++;
  const state = await h.gateway.readGroup(groupDid);
  const writers = writersOf({ authority: groupDid, type: NSID.atgrpMembers, skey: SELF }, 0);
  counts.requests += 1 + Math.ceil(writers / 1000) + writers + credentialAmortised;
  counts.recordsRead += (state?.members.length ?? 0) * 2 + (state?.roles.length ?? 0);
  return state;
};
counted.readSpace = async function* (space) {
  counts.readSpace++;
  let n = 0;
  for await (const record of h.gateway.readSpace(space)) {
    n++;
    yield record;
  }
  counts.recordsRead += n;
  const writers = writersOf(space, n);
  counts.requests += Math.ceil(Math.max(writers, 1) / 1000) + writers + credentialAmortised;
};
counted.watchSpace = async (space) => {
  counts.watchSpace++;
  counts.requests += 3;
  return h.gateway.watchSpace(space);
};
counted.listServiceGroups = async () => {
  counts.listServiceGroups++;
  const out = await h.gateway.listServiceGroups();
  counts.requests += Math.max(1, Math.ceil(out.length / 100));
  return out;
};
const revisionOf = (h.gateway as { spaceRevision?: (space: SpaceRef, since?: string | null) => Promise<string | null> }).spaceRevision;
if (revisionOf) {
  (counted as { spaceRevision?: unknown }).spaceRevision = async (space: SpaceRef, since?: string | null) => {
    counts.spaceRevision++;
    counts.requests += 1 + credentialAmortised;
    return revisionOf.call(h.gateway, space, since);
  };
}
const reconciler = createReconciler({ ...h.deps, gateway: counted, index: index as unknown as ServiceIndex }, { concurrency: 4 });
const sweepOnce = (reconciler as { sweepOnce?: (opts?: { all?: boolean }) => Promise<unknown> }).sweepOnce;
if (sweepOnce) credentialAmortised = 2;
// The first sweep brings the index in line and (where there is one) notes what it saw.
const runSweep = async () => {
  if (sweepOnce) return sweepOnce.call(reconciler, { all: true });
  // The earlier reconciler sweeps from its timer only: start it, and wait for it to go quiet.
  reconciler.start();
  await new Promise((resolve) => setTimeout(resolve, 5_500));
  for (let quiet = 0; quiet < 3; ) {
    const n = counts.readGroup + counts.readSpace + counts.watchSpace + counts.spaceRevision;
    await new Promise((resolve) => setTimeout(resolve, 500));
    quiet = n === counts.readGroup + counts.readSpace + counts.watchSpace + counts.spaceRevision ? quiet + 1 : 0;
  }
  reconciler.stop();
};
const firstSweep = await timed(runSweep);
note('first sweep (reads everything: what a full read of every group costs)', `${ms(firstSweep.ms)}, ${counts.requests} requests, ${counts.recordsRead} records`);
Object.assign(counts, { readGroup: 0, readSpace: 0, watchSpace: 0, spaceRevision: 0, listServiceGroups: 0, requests: 0, recordsRead: 0 });
const idle = await timed(runSweep);
note('idle sweep over every group (nothing changed)', ms(idle.ms - (sweepOnce ? 0 : 6_500)));
note('  gateway calls: readGroup / readSpace / watch / revision', `${counts.readGroup} / ${counts.readSpace} / ${counts.watchSpace} / ${counts.spaceRevision}`);
note('  requests to the group host and PDSes (by the live rules)', `${counts.requests}`);
note('  records read', `${counts.recordsRead}`);

const afterAll = memory();
note('process memory at the end (rss / heap)', `${mib(afterAll.rss)} / ${mib(afterAll.heap)}`);

await index.close();
await db.end();
if (!keep) await admin.unsafe(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
await admin.end();
console.log('\n' + results.map(([a, b]) => `| ${a} | ${b} |`).join('\n'));
process.exit(0);
