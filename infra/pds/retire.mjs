// Ends accounts on this PDS properly, for when a PDS is shut down or wiped: the network is told
// each account is gone before its data is, and, if asked, its DID is retired in the PLC directory.
//
//   node retire.mjs list                              every account here, by DID and handle
//   node retire.mjs delete <did>... | --all [--tombstone] [--yes]
//   node retire.mjs tombstone --key-file <file> --endpoint <url> <did>... [--yes]
//
// Runs inside the PDS's own machine (or container), where the admin password, the PLC rotation
// key and the PDS's own libraries are: `fly ssh console -a dogpark-pds`, then
// `node /usr/local/lib/dogpark/retire.mjs …`. On a PDS built before this file existed, copy it in
// first (`fly ssh sftp put`); it finds the libraries under /app itself.
//
// For each account, in this order:
//   1. It reads the DID's current state from the PLC directory. An account whose DID no longer
//      names this PDS has moved away: it is left alone (its data here is a stale copy, and its
//      owner may still need nothing from us). One whose DID is already a tombstone is skipped.
//   2. com.atproto.admin.deleteAccount: the PDS removes the account, sequences an #account event
//      with status `deleted` on its firehose (so relays and app views drop the repo), and deletes
//      the repo and blobs from disk. The PLC entry is untouched by this.
//   3. With --tombstone, after the deletion: a `plc_tombstone` operation signed with this PDS's
//      rotation key (PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX), so the DID stops resolving
//      everywhere, for good. Only possible while that key is one of the DID's rotation keys; if the
//      owner added a key of their own, or rotated ours out, the step says so and leaves it.
//
// `tombstone` alone is for DIDs some other server signed for, such as the old group host's groups
// whose managers did not delete them: it needs no PDS, only the PLC directory and a JSON file
// with that server's `rotationKey` (64 hex, secp256k1; the group host's host-secrets.json). It
// tombstones a DID only while its PLC entry still names `--endpoint` and lists that key. It can
// run in any container of this image (docs/deploy.md, "Changeover", shows how).
//
// Nothing is changed without --yes; without it the script prints what it would do. Never prints
// a secret. infra/pds/README.md, "Retiring accounts", and docs/deploy.md, "Changeover", say when
// to run it.

import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PDS = `http://127.0.0.1:${process.env.PDS_PORT || 3000}`;
const PLC_URL = (process.env.PDS_DID_PLC_URL || 'https://plc.directory').replace(/\/+$/, '');
const HOSTNAME = process.env.PDS_HOSTNAME || '';
const ADMIN = process.env.PDS_ADMIN_PASSWORD || '';
const ROTATION_KEY = process.env.PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX || '';
// What the PDS writes as its endpoint in each DID: https://<hostname>, or on a local dev PDS
// (hostname localhost) http://localhost:<port>, as @atproto/pds's config derives it.
const PUBLIC_URL = (
  process.env.PDS_PUBLIC_URL || (HOSTNAME === 'localhost' ? `http://localhost:${process.env.PDS_PORT || 3000}` : `https://${HOSTNAME}`)
).replace(/\/+$/, '');

const [command, ...rest] = process.argv.slice(2);
const yes = rest.includes('--yes');
const tombstone = rest.includes('--tombstone');
const all = rest.includes('--all');
const dids = rest.filter((a) => a.startsWith('did:'));

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

if (command === 'tombstone') await tombstoneOnly();
if (!ADMIN) fail('PDS_ADMIN_PASSWORD is not set: run this inside the PDS machine.');
if (!HOSTNAME) fail('PDS_HOSTNAME is not set: run this inside the PDS machine.');
const adminAuth = `Basic ${Buffer.from(`admin:${ADMIN}`).toString('base64')}`;

function argAfter(flag) {
  const i = rest.indexOf(flag);
  return i >= 0 ? rest[i + 1] : undefined;
}

/** `tombstone`: PLC tombstones signed with a key from a file, for DIDs no PDS here holds. */
async function tombstoneOnly() {
  const keyFile = argAfter('--key-file');
  const endpoint = (argAfter('--endpoint') || '').replace(/\/+$/, '');
  const targets = rest.filter((a, i) => a.startsWith('did:') && rest[i - 1] !== '--key-file' && rest[i - 1] !== '--endpoint');
  if (!keyFile || !endpoint || !targets.length) fail('usage: node retire.mjs tombstone --key-file <file> --endpoint <url> <did>... [--yes]');
  const key = JSON.parse(readFileSync(keyFile, 'utf8')).rotationKey;
  if (!/^[0-9a-f]{64}$/.test(key ?? '')) fail(`${keyFile} has no rotationKey of 64 hex digits.`);
  const { plc, crypto } = await plcLibrary();
  const signer = await crypto.Secp256k1Keypair.import(key);
  const client = new plc.Client(PLC_URL);
  console.log(`${yes ? 'Tombstoning' : 'Would tombstone (dry run, add --yes)'} ${targets.length} DID(s) that name ${endpoint}, with the key in ${keyFile}.`);
  let done = 0;
  for (const did of targets) {
    const state = await plcState(did, endpoint);
    if (state.kind !== 'live') {
      console.log(`  ${did}: skipped (${state.kind})`);
      continue;
    }
    if (!state.here) {
      console.log(`  ${did}: skipped, its DID names ${state.endpoint} (it moved away)`);
      continue;
    }
    if (!state.rotationKeys.includes(signer.did())) {
      console.log(`  ${did}: skipped, that key is not one of its rotation keys`);
      continue;
    }
    if (!yes) {
      console.log(`  ${did}: would tombstone`);
      continue;
    }
    await client.tombstone(did, signer);
    done++;
    console.log(`  ${did}: tombstoned in ${PLC_URL}`);
  }
  console.log(yes ? `Done: ${done} tombstoned.` : 'Nothing changed.');
  process.exit(0);
}

async function xrpc(nsid, { params, body, auth } = {}) {
  const url = new URL(`/xrpc/${nsid}`, PDS);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: adminAuth } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${nsid}: ${res.status} ${json.error ?? ''} ${json.message ?? ''}`.trim());
  return json;
}

async function accounts() {
  const repos = [];
  let cursor;
  do {
    const page = await xrpc('com.atproto.sync.listRepos', { params: { limit: '500', ...(cursor ? { cursor } : {}) } });
    repos.push(...page.repos);
    cursor = page.cursor;
  } while (cursor);
  const out = [];
  for (let i = 0; i < repos.length; i += 100) {
    const batch = repos.slice(i, i + 100);
    const url = new URL('/xrpc/com.atproto.admin.getAccountInfos', PDS);
    for (const r of batch) url.searchParams.append('dids', r.did);
    const res = await fetch(url, { headers: { authorization: adminAuth } });
    if (!res.ok) throw new Error(`getAccountInfos: ${res.status}`);
    const { infos } = await res.json();
    const handles = new Map(infos.map((a) => [a.did, a.handle]));
    for (const r of batch) out.push({ did: r.did, handle: handles.get(r.did) ?? '?', active: r.active, status: r.status });
  }
  return out;
}

/** The DID's state in the PLC directory: its last operation and whether it names this PDS. */
async function plcState(did, publicUrl = PUBLIC_URL) {
  if (!did.startsWith('did:plc:')) return { kind: 'not-plc' };
  const res = await fetch(`${PLC_URL}/${did}/log/last`);
  if (res.status === 404 || res.status === 410) return { kind: 'gone' };
  if (!res.ok) throw new Error(`PLC ${did}: ${res.status}`);
  const op = await res.json();
  if (op.type === 'plc_tombstone') return { kind: 'tombstoned' };
  const endpoint = op.services?.atproto_pds?.endpoint ?? op.service ?? '';
  return { kind: 'live', here: endpoint.replace(/\/+$/, '') === publicUrl, endpoint, rotationKeys: op.rotationKeys ?? [op.recoveryKey, op.signingKey] };
}

/** @did-plc/lib and @atproto/crypto, from the PDS image's own install (pnpm, under /app). */
async function plcLibrary() {
  const store = '/app/node_modules/.pnpm';
  const dir = readdirSync(store).find((d) => d.startsWith('@did-plc+lib@'));
  if (!dir) fail(`@did-plc/lib is not in ${store}; this is not the PDS image.`);
  const pkg = join(store, dir, 'node_modules/@did-plc/lib');
  const require = createRequire(join(pkg, 'package.json'));
  const plc = await import(pathToFileURL(join(pkg, 'dist/index.js')).href);
  const crypto = await import(pathToFileURL(require.resolve('@atproto/crypto')).href);
  return { plc, crypto };
}

if (command === 'list') {
  for (const a of await accounts()) {
    const state = await plcState(a.did);
    const where = state.kind === 'live' ? (state.here ? 'here' : `moved to ${state.endpoint}`) : state.kind;
    console.log(`${a.did}  ${a.handle}  ${a.active ? 'active' : a.status ?? 'inactive'}  plc: ${where}`);
  }
  process.exit(0);
}

if (command !== 'delete' || (!all && !dids.length)) {
  fail('usage: node retire.mjs list | delete <did>... | delete --all [--tombstone] [--yes]');
}

const targets = all ? (await accounts()).map((a) => a.did) : dids;
let signer = null;
let client = null;
if (tombstone) {
  if (!/^[0-9a-f]{64}$/.test(ROTATION_KEY)) fail('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX is not set here: --tombstone needs it.');
  const { plc, crypto } = await plcLibrary();
  signer = await crypto.Secp256k1Keypair.import(ROTATION_KEY);
  client = new plc.Client(PLC_URL);
}

console.log(`${yes ? 'Retiring' : 'Would retire (dry run, add --yes)'} ${targets.length} account(s) on ${HOSTNAME}${tombstone ? ', tombstoning each DID' : ''}.`);
let deleted = 0;
let tombstoned = 0;
for (const did of targets) {
  const state = await plcState(did);
  if (state.kind === 'live' && !state.here) {
    console.log(`  ${did}: skipped, its DID names ${state.endpoint} (it moved away)`);
    continue;
  }
  const canTombstone = tombstone && state.kind === 'live' && state.rotationKeys.includes(signer.did());
  if (!yes) {
    console.log(`  ${did}: would delete${tombstone ? (canTombstone ? ', then tombstone' : `; tombstone not possible (${state.kind === 'live' ? 'our key is not one of its rotation keys' : state.kind})`) : ''}`);
    continue;
  }
  try {
    await xrpc('com.atproto.admin.deleteAccount', { body: { did }, auth: true });
    deleted++;
    console.log(`  ${did}: deleted`);
  } catch (e) {
    // Already gone from this PDS (a second run): still tombstone below if asked.
    console.log(`  ${did}: ${e.message}`);
  }
  if (tombstone) {
    if (!canTombstone) {
      console.log(`  ${did}: not tombstoned (${state.kind === 'live' ? 'our rotation key is not one of its rotation keys' : state.kind})`);
      continue;
    }
    // Relays act on the #account event while the DID still names this PDS; give them a moment.
    await new Promise((r) => setTimeout(r, 2000));
    await client.tombstone(did, signer);
    tombstoned++;
    console.log(`  ${did}: tombstoned in ${PLC_URL}`);
  }
}
console.log(yes ? `Done: ${deleted} deleted, ${tombstoned} tombstoned.` : 'Nothing changed.');
