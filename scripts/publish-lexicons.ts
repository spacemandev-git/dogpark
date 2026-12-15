/**
 * Publishes the site's social lexicons (`lexicons/space/dogpark/*.json`) as
 * `com.atproto.lexicon.schema` records in the lexicon account's repo, keyed by NSID, and prints the
 * DNS record that makes them resolvable: a TXT record at `_lexicon.dogpark.space` naming that
 * account's DID. A PDS resolves `include:space.dogpark.authFull` (the social permissions the site
 * asks for at sign-in) this way, and the group host learns which collections a `space.dogpark.*`
 * space type holds.
 *
 *   LEXICON_ACCOUNT_PASSWORD=… bun scripts/publish-lexicons.ts --pds http://localhost:2583 --identifier lexicons.test
 *   bun scripts/publish-lexicons.ts --dry-run          checks every file and lists what it would publish
 *
 * The password is read from the environment so it never lands in shell history. A PDS that is not
 * on this machine is refused unless `--yes-publish` is given: publishing is outward-facing, and the
 * owner runs it for production (`bun scripts/deploy.ts --execute lexicons`, docs/deploy.md).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LEXICON_DIR = join(import.meta.dir, '..', 'lexicons', 'space', 'dogpark');
const NSID_PREFIX = 'space.dogpark.';
const NSID_AUTHORITY = 'dogpark.space';

function arg(name: string): string | undefined {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(message: string): never {
	console.error(`✗ ${message}`);
	process.exit(1);
}

const pds = arg('pds') ?? process.env.LEXICON_PDS_URL ?? 'http://localhost:2583';
const identifier = arg('identifier') ?? process.env.LEXICON_ACCOUNT_HANDLE ?? '';
const password = process.env.LEXICON_ACCOUNT_PASSWORD ?? '';
const yes = process.argv.includes('--yes-publish');
const dryRun = process.argv.includes('--dry-run');

if (!URL.canParse(pds)) fail(`--pds must be a URL, got "${pds}".`);
const host = new URL(pds).hostname;
const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) || host.endsWith('.test') || host.endsWith('.internal');
if (!local && !yes && !dryRun) {
	fail(`${pds} is not a local PDS. Publishing there is visible to everyone; pass --yes-publish if that is what you mean.`);
}

// Read and check every lexicon before writing any, so a broken file publishes nothing.
const docs: { id: string; doc: Record<string, unknown> }[] = [];
for (const file of readdirSync(LEXICON_DIR)
	.filter((f) => f.endsWith('.json'))
	.sort()) {
	const doc = JSON.parse(readFileSync(join(LEXICON_DIR, file), 'utf8')) as Record<string, unknown>;
	const id = doc.id;
	if (doc.lexicon !== 1 || typeof id !== 'string' || !id.startsWith(NSID_PREFIX)) fail(`${file} is not a ${NSID_PREFIX}* lexicon.`);
	if (`${id.split('.').pop()}.json` !== file) fail(`${file} declares ${id}; the file name must match.`);
	docs.push({ id, doc });
}
if (!docs.some((d) => d.id === `${NSID_PREFIX}authFull`)) fail(`${NSID_PREFIX}authFull is missing: sign-in asks for it.`);

if (dryRun) {
	for (const { id } of docs) console.log(`would publish ${id}`);
	console.log(`\n${docs.length} lexicons, to ${identifier || '<the lexicon account>'} on ${pds}; then _lexicon.${NSID_AUTHORITY} TXT "did=<its DID>".`);
	process.exit(0);
}
if (!identifier || !password) fail('Set --identifier (or LEXICON_ACCOUNT_HANDLE) and LEXICON_ACCOUNT_PASSWORD.');

async function xrpc(path: string, init: RequestInit): Promise<Record<string, unknown>> {
	const res = await fetch(new URL(`/xrpc/${path}`, pds), init);
	const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) fail(`${path} failed (${res.status}): ${String(body.error ?? '')} ${String(body.message ?? '')}`);
	return body;
}

const session = await xrpc('com.atproto.server.createSession', {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify({ identifier, password })
});
const did = String(session.did);
const auth = { authorization: `Bearer ${String(session.accessJwt)}`, 'content-type': 'application/json' };

for (const { id, doc } of docs) {
	await xrpc('com.atproto.repo.putRecord', {
		method: 'POST',
		headers: auth,
		// The PDS has no schema for a lexicon document's contents beyond its own lexicon; it stores them as given.
		body: JSON.stringify({ repo: did, collection: 'com.atproto.lexicon.schema', rkey: id, validate: false, record: { ...doc, $type: 'com.atproto.lexicon.schema' } })
	});
	console.log(`published ${id}`);
}

console.log(`\n${docs.length} lexicons are in ${did}'s repo.`);
console.log('This DNS record lets PDSes and group hosts find them:\n');
console.log(`  _lexicon.${NSID_AUTHORITY}.  TXT  "did=${did}"`);
