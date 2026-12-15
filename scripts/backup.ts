/**
 * Backups off the servers: takes a consistent copy of everything that cannot be made again,
 * encrypts each piece to a public gpg key, and sends it to an S3-compatible bucket somewhere else
 * (Backblaze B2, Cloudflare R2, Wasabi...). The private key that decrypts them never sits on a
 * machine that runs this. docs/deploy.md, "Backups off Fly", says how it is scheduled and how a
 * restore goes; docs/self-hosting.md says the same for one server.
 *
 *   bun scripts/backup.ts                          back up Dog Park on Fly
 *   bun scripts/backup.ts --target compose         back up a self-hosted install (infra/selfhost)
 *   bun scripts/backup.ts --only db,groups-keys    some pieces only
 *   bun scripts/backup.ts --keep <dir>             also keep the encrypted files in <dir>
 *   bun scripts/backup.ts --no-upload --keep <dir> make them, send nothing (a rehearsal)
 *   bun scripts/backup.ts list                     what the bucket holds
 *   bun scripts/backup.ts fetch <stamp> --to <dir> download one backup and decrypt it (needs the
 *                                                  private key in your gpg keyring)
 *
 * Pieces (each one file, `<piece>.<ext>.gpg`, under `<prefix>/<stamp>/` in the bucket):
 *   db           pg_dump -Fc of the database `dogpark` (Fly: through `fly proxy` to dogpark-db)
 *   pds          the PDS's /pds, by infra/pds/backup.mjs in the running server (every account's
 *                repo, blobs and signing keys; the DID cache and temp files left out)
 *   groups       the group host's /data, by infra/groups/backup.mjs (logs, stats and
 *                host-secrets.json left out)
 *   groups-keys  /data/host-secrets.json: the rotation key of every group's identity. Kept under
 *                `keys/<prefix>/<stamp>/` so a bucket rule can keep it longer than the rest.
 *   media        compose only: uploaded files (on Fly they live in the Tigris bucket)
 *
 * Settings, from the environment first, then from infra/.secrets.env (fly) or infra/selfhost/.env
 * (compose), or the file --secrets names: BACKUP_S3_ENDPOINT, BACKUP_S3_REGION, BACKUP_S3_BUCKET,
 * BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_RECIPIENT_FILE (the public key,
 * armored or binary), and for fly POSTGRES_SUPERUSER_PASSWORD. Nothing is deleted from the bucket:
 * give it a lifecycle rule (docs/deploy.md), and the key here no right to delete.
 *
 * Needs: gpg; pg_dump (fly; of the server's major version or newer); flyctl (fly) or docker (compose).
 * Prints names and sizes, never a secret.
 */

import { S3Client } from 'bun';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const PIECES = ['db', 'pds', 'groups', 'groups-keys', 'media'] as const;
type Piece = (typeof PIECES)[number];
type Target = 'fly' | 'compose';

const PDS_EXCLUDES = ['did_cache.sqlite', 'temp', '.maintenance'];
const GROUPS_EXCLUDES = ['logs.sqlite', 'stats.sqlite', 'host-secrets.json', '.maintenance'];

// ---------------------------------------------------------------------------------------------
// Arguments

interface Args {
	command: 'backup' | 'list' | 'fetch';
	target: Target;
	only: Piece[] | null;
	keep: string | null;
	upload: boolean;
	secrets: string | null;
	stamp: string | null;
	to: string | null;
}

function fail(message: string): never {
	console.error(`✗ ${message}`);
	cleanup();
	process.exit(1);
}

function parseArgs(argv: string[]): Args {
	const args: Args = { command: 'backup', target: 'fly', only: null, keep: null, upload: true, secrets: null, stamp: null, to: null };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		const value = () => argv[++i] ?? fail(`${arg} takes a value.`);
		if (arg === 'list' || arg === 'fetch') args.command = arg;
		else if (arg === '--target') {
			const t = value();
			if (t !== 'fly' && t !== 'compose') fail('--target is fly or compose.');
			args.target = t;
		} else if (arg === '--only') {
			const list = value().split(',').map((p) => p.trim());
			for (const p of list) if (!(PIECES as readonly string[]).includes(p)) fail(`Unknown piece ${p}: ${PIECES.join(', ')}.`);
			args.only = list as Piece[];
		} else if (arg === '--keep') args.keep = resolve(process.cwd(), value());
		else if (arg === '--no-upload') args.upload = false;
		else if (arg === '--secrets') args.secrets = resolve(process.cwd(), value());
		else if (arg === '--to') args.to = resolve(process.cwd(), value());
		else if (arg === '--help' || arg === '-h') {
			console.log(readFileSync(import.meta.path, 'utf8').split('*/')[0]);
			process.exit(0);
		} else if (args.command === 'fetch' && !args.stamp && !arg.startsWith('-')) args.stamp = arg;
		else fail(`Unknown argument ${arg}. See --help.`);
	}
	if (!args.upload && !args.keep && args.command === 'backup') fail('--no-upload needs --keep <dir>, or the backup goes nowhere.');
	if (args.command === 'fetch' && (!args.stamp || !args.to)) fail('usage: bun scripts/backup.ts fetch <stamp> --to <dir>');
	return args;
}

// ---------------------------------------------------------------------------------------------
// Settings

function readEnvFile(path: string): Map<string, string> {
	const values = new Map<string, string>();
	if (!existsSync(path)) return values;
	for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
		const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
		if (match) values.set(match[1]!, match[2]!.trim());
	}
	return values;
}

const COMPOSE_DIR = join(ROOT, 'infra/selfhost');

function settings(args: Args) {
	const file = args.secrets ?? (args.target === 'fly' ? join(ROOT, 'infra/.secrets.env') : join(COMPOSE_DIR, '.env'));
	const fromFile = readEnvFile(file);
	const get = (name: string) => process.env[name] || fromFile.get(name) || '';
	return { file, get };
}

// ---------------------------------------------------------------------------------------------
// Running things

async function run(cmd: string[], opts: { env?: Record<string, string>; stdoutTo?: string; cwd?: string; quiet?: boolean } = {}): Promise<void> {
	const proc = Bun.spawn(cmd, {
		cwd: opts.cwd ?? ROOT,
		env: { ...process.env, ...opts.env },
		stdin: 'ignore',
		stdout: opts.stdoutTo ? Bun.file(opts.stdoutTo) : 'pipe',
		stderr: 'pipe'
	});
	const [out, err, code] = await Promise.all([
		opts.stdoutTo ? Promise.resolve('') : new Response(proc.stdout as ReadableStream).text(),
		new Response(proc.stderr).text(),
		proc.exited
	]);
	if (code !== 0) fail(`${cmd.slice(0, 3).join(' ')}… failed (exit ${code}):\n${(err || out).trim().slice(-800)}`);
	if (!opts.quiet && out.trim()) console.log(out.trim().replace(/^/gm, '     '));
}

const children: Array<ReturnType<typeof Bun.spawn>> = [];
let workDir: string | null = null;
function cleanup() {
	for (const c of children.splice(0)) c.kill('SIGTERM');
	if (workDir) rmSync(workDir, { recursive: true, force: true });
	workDir = null;
}
process.on('SIGINT', () => {
	cleanup();
	process.exit(130);
});

function portOpen(port: number): Promise<boolean> {
	return new Promise((done) => {
		const socket = connect({ host: '127.0.0.1', port });
		socket.once('connect', () => {
			socket.destroy();
			done(true);
		});
		socket.once('error', () => done(false));
	});
}

const size = (path: string) => {
	const n = statSync(path).size;
	return n > 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`;
};
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

// ---------------------------------------------------------------------------------------------
// Taking each piece

function compose(_get: (n: string) => string, file: string): string[] {
	// The same --env-file the install runs with, so interpolation in compose.yaml succeeds.
	return ['docker', 'compose', '--project-directory', COMPOSE_DIR, '-f', join(COMPOSE_DIR, 'compose.yaml'), '--env-file', file];
}

async function takeDb(target: Target, dir: string, get: (n: string) => string, file: string): Promise<string> {
	const out = join(dir, 'db.dump');
	if (target === 'compose') {
		await run([...compose(get, file), 'exec', '-T', 'postgres', 'pg_dump', '-U', 'dogpark', '-Fc', 'dogpark'], { stdoutTo: out });
		return out;
	}
	const password = get('POSTGRES_SUPERUSER_PASSWORD');
	if (!password) fail('POSTGRES_SUPERUSER_PASSWORD is empty: pg_dump signs in to dogpark-db as postgres.');
	const port = 15432;
	if (await portOpen(port)) fail(`Port ${port} is in use; free it for fly proxy.`);
	children.push(Bun.spawn(['fly', 'proxy', `${port}:5432`, '-a', 'dogpark-db', '--quiet'], { stdout: 'ignore', stderr: 'inherit' }));
	for (let i = 0; i < 60 && !(await portOpen(port)); i++) await Bun.sleep(1000);
	// The password goes through the environment, never the command line.
	await run(['pg_dump', '-Fc', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'dogpark', '-f', out], { env: { PGPASSWORD: password, PGCONNECT_TIMEOUT: '15' } });
	children.splice(0).forEach((c) => c.kill('SIGTERM'));
	return out;
}

/** backup.mjs inside the running server, then the archive copied out and removed there. */
async function takeArchive(target: Target, piece: 'pds' | 'groups', dir: string, get: (n: string) => string, file: string): Promise<string> {
	const data = piece === 'pds' ? '/pds' : '/data';
	const excludes = (piece === 'pds' ? PDS_EXCLUDES : GROUPS_EXCLUDES).flatMap((e) => ['--exclude', e]);
	const remote = `/tmp/${piece}-backup.tar.gz`;
	const out = join(dir, `${piece}.tar.gz`);
	const script = ['node', '/usr/local/lib/dogpark/backup.mjs', data, remote, ...excludes];
	if (target === 'compose') {
		const c = compose(get, file);
		await run([...c, 'exec', '-T', piece, ...script]);
		await run([...c, 'cp', `${piece}:${remote}`, out], { quiet: true });
		await run([...c, 'exec', '-T', piece, 'rm', '-f', remote]);
	} else {
		const app = piece === 'pds' ? 'dogpark-pds' : 'dogpark-groups';
		await run(['fly', 'ssh', 'console', '-a', app, '-C', script.join(' ')]);
		await run(['fly', 'ssh', 'sftp', 'get', remote, out, '-a', app], { quiet: true });
		await run(['fly', 'ssh', 'console', '-a', app, '-C', `rm -f ${remote}`]);
	}
	return out;
}

async function takeGroupKeys(target: Target, dir: string, get: (n: string) => string, file: string): Promise<string> {
	const out = join(dir, 'host-secrets.json');
	if (target === 'compose') await run([...compose(get, file), 'cp', 'groups:/data/host-secrets.json', out], { quiet: true });
	else await run(['fly', 'ssh', 'sftp', 'get', '/data/host-secrets.json', out, '-a', 'dogpark-groups'], { quiet: true });
	chmodSync(out, 0o600);
	const parsed = JSON.parse(readFileSync(out, 'utf8')) as Record<string, unknown>;
	if (typeof parsed.rotationKey !== 'string') fail('host-secrets.json has no rotationKey: not the file expected.');
	return out;
}

async function takeMedia(dir: string, get: (n: string) => string, file: string): Promise<string> {
	const out = join(dir, 'media.tar.gz');
	await run([...compose(get, file), 'exec', '-T', 'web', 'tar', '-czf', '-', '-C', '/data/media', '.'], { stdoutTo: out });
	return out;
}

// ---------------------------------------------------------------------------------------------
// Encryption

/** gpg in a throwaway home: encrypting needs only the public key file, never the user's keyring. */
async function encrypt(path: string, recipientFile: string, gnupgHome: string): Promise<string> {
	const out = `${path}.gpg`;
	await run(['gpg', '--batch', '--yes', '--quiet', '--trust-model', 'always', '--recipient-file', recipientFile, '--output', out, '--encrypt', path], { env: { GNUPGHOME: gnupgHome } });
	return out;
}

// ---------------------------------------------------------------------------------------------
// The bucket

function bucket(get: (n: string) => string): S3Client {
	const missing = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY'].filter((n) => !get(n));
	if (missing.length) fail(`Not set: ${missing.join(', ')}.`);
	return new S3Client({
		endpoint: get('BACKUP_S3_ENDPOINT'),
		region: get('BACKUP_S3_REGION') || 'auto',
		bucket: get('BACKUP_S3_BUCKET'),
		accessKeyId: get('BACKUP_S3_ACCESS_KEY_ID'),
		secretAccessKey: get('BACKUP_S3_SECRET_ACCESS_KEY')
	});
}

function prefixFor(target: Target, get: (n: string) => string): string {
	if (target === 'fly') return 'dogpark-fly';
	const domain = get('DOMAIN');
	if (!domain) fail('DOMAIN is not set in the compose .env.');
	return `selfhost-${domain}`;
}

async function listAll(s3: S3Client, prefix: string): Promise<string[]> {
	const keys: string[] = [];
	let token: string | undefined;
	do {
		const page = await s3.list({ prefix, continuationToken: token, maxKeys: 1000 });
		for (const item of page.contents ?? []) keys.push(item.key);
		token = page.isTruncated ? page.nextContinuationToken : undefined;
	} while (token);
	return keys;
}

// ---------------------------------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2));
const { file, get } = settings(args);

if (args.command === 'list') {
	const s3 = bucket(get);
	const prefix = prefixFor(args.target, get);
	const keys = [...(await listAll(s3, `${prefix}/`)), ...(await listAll(s3, `keys/${prefix}/`))];
	const stamps = new Map<string, string[]>();
	for (const key of keys) {
		const parts = key.split('/');
		const stamp = parts[parts.length - 2]!;
		stamps.set(stamp, [...(stamps.get(stamp) ?? []), basename(key)]);
	}
	for (const [stamp, names] of [...stamps].sort()) console.log(`${stamp}  ${names.sort().join(', ')}`);
	if (!stamps.size) console.log(`Nothing under ${prefix}/ yet.`);
	process.exit(0);
}

if (args.command === 'fetch') {
	const s3 = bucket(get);
	const prefix = prefixFor(args.target, get);
	const keys = [...(await listAll(s3, `${prefix}/${args.stamp}/`)), ...(await listAll(s3, `keys/${prefix}/${args.stamp}/`))];
	if (!keys.length) fail(`No backup ${args.stamp} under ${prefix}/.`);
	mkdirSync(args.to!, { recursive: true, mode: 0o700 });
	for (const key of keys) {
		const name = basename(key);
		const encrypted = join(args.to!, name);
		await Bun.write(encrypted, s3.file(key));
		if (name.endsWith('.gpg')) {
			// Your own keyring (or GNUPGHOME) holds the private key; gpg asks for its passphrase.
			const plain = encrypted.slice(0, -4);
			await run(['gpg', '--batch', '--yes', '--quiet', '--output', plain, '--decrypt', encrypted]);
			rmSync(encrypted);
			if (name.startsWith('host-secrets')) chmodSync(plain, 0o600);
			console.log(`  ${basename(plain)}  ${size(plain)}`);
		} else console.log(`  ${name}  ${size(encrypted)}`);
	}
	const manifestPath = join(args.to!, 'manifest.json');
	if (existsSync(manifestPath)) {
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { pieces: Array<{ file: string; sha256: string }> };
		for (const piece of manifest.pieces) {
			const path = join(args.to!, piece.file);
			if (!existsSync(path)) fail(`${piece.file} is in the manifest but was not fetched.`);
			if (sha256(path) !== piece.sha256) fail(`${piece.file} does not match its checksum in the manifest.`);
		}
		console.log(`All ${manifest.pieces.length} piece(s) match the manifest. Restore: docs/deploy.md, "Restore from an archive".`);
	}
	process.exit(0);
}

// --- backup ---

const recipient = get('BACKUP_RECIPIENT_FILE');
const recipientPath = recipient ? resolve(ROOT, recipient) : '';
if (!recipientPath || !existsSync(recipientPath)) fail(`BACKUP_RECIPIENT_FILE (${recipient || 'not set'}) is not a file: the public key backups are encrypted to.`);
const s3 = args.upload ? bucket(get) : null;
const prefix = prefixFor(args.target, get);
const pieces = (args.only ?? PIECES.filter((p) => p !== 'media' || args.target === 'compose')).filter((p) => p !== 'media' || args.target === 'compose');
const stamp = new Date().toISOString().replace(/[:]/g, '').replace(/\.\d+Z$/, 'Z');

workDir = mkdtempSync(join(tmpdir(), 'dogpark-backup-'));
chmodSync(workDir, 0o700);
const gnupgHome = join(workDir, '.gnupg');
mkdirSync(gnupgHome, { mode: 0o700 });

console.log(`Backup ${stamp} of ${args.target === 'fly' ? 'Dog Park on Fly' : `the install in infra/selfhost (${prefix})`}: ${pieces.join(', ')}`);
const manifest: { stamp: string; target: Target; pieces: Array<{ piece: Piece; file: string; bytes: number; sha256: string }> } = { stamp, target: args.target, pieces: [] };
const encrypted: Array<{ piece: Piece; path: string }> = [];
for (const piece of pieces) {
	console.log(`  ${piece}…`);
	const plain =
		piece === 'db'
			? await takeDb(args.target, workDir, get, file)
			: piece === 'pds' || piece === 'groups'
				? await takeArchive(args.target, piece, workDir, get, file)
				: piece === 'groups-keys'
					? await takeGroupKeys(args.target, workDir, get, file)
					: await takeMedia(workDir, get, file);
	manifest.pieces.push({ piece, file: basename(plain), bytes: statSync(plain).size, sha256: sha256(plain) });
	const gpg = await encrypt(plain, recipientPath, gnupgHome);
	rmSync(plain);
	encrypted.push({ piece, path: gpg });
	console.log(`  ${piece}: ${basename(gpg)} ${size(gpg)}`);
}
const manifestPath = join(workDir, 'manifest.json');
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

if (args.keep) {
	const keepDir = join(args.keep, stamp);
	mkdirSync(keepDir, { recursive: true, mode: 0o700 });
	for (const { path } of encrypted) writeFileSync(join(keepDir, basename(path)), readFileSync(path));
	writeFileSync(join(keepDir, 'manifest.json'), readFileSync(manifestPath));
	console.log(`Kept in ${keepDir}`);
}
if (s3) {
	for (const { piece, path } of encrypted) {
		const key = piece === 'groups-keys' ? `keys/${prefix}/${stamp}/${basename(path)}` : `${prefix}/${stamp}/${basename(path)}`;
		await s3.write(key, Bun.file(path));
	}
	await s3.write(`${prefix}/${stamp}/manifest.json`, Bun.file(manifestPath), { type: 'application/json' });
	console.log(`Sent to ${get('BACKUP_S3_BUCKET')}: ${prefix}/${stamp}/ (${encrypted.length} piece(s) and the manifest).`);
}
cleanup();
console.log('Done.');
