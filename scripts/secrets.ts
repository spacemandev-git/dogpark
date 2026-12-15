/**
 * Makes the secrets file the deploy reads: fresh values for everything that can be generated,
 * blanks for what only the owner can fill in. Prints names only, never a value.
 *
 *   bun scripts/secrets.ts                       writes infra/.secrets.env (git-ignored)
 *   bun scripts/secrets.ts --out <path>          writes somewhere else
 *   bun scripts/secrets.ts --add                 appends the names the file does not have yet
 *   bun scripts/secrets.ts --dry-run [--add]     says what it would write, writes nothing
 *
 * Without --add it refuses to overwrite a file that exists: several of these can never be
 * regenerated without breaking things (docs/deploy.md, "Secrets"). The file is created with mode
 * 600. With --add it reads only the names already in the file, appends a section with fresh
 * values or blanks for the names that are missing, and leaves every existing line as it is, so a
 * file made before the social space gains its secrets without touching the old ones.
 *
 * Generated: APP_SECRET, OAUTH_PRIVATE_JWK (one ES256 private JWK with a `kid`), PDS_JWT_SECRET,
 * PDS_ADMIN_PASSWORD, PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX, SERVICE_ACCOUNT_PASSWORD,
 * LEXICON_ACCOUNT_PASSWORD, VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY, SITE_DID_PRIVATE_JWK.
 * Left for the owner: PDS_EMAIL_SMTP_URL (Resend), FLY_ORG, POSTGRES_SUPERUSER_PASSWORD (saved by
 * the deploy's postgres step), GROUP_HOST_ADMINS, the Turnstile keys (required: without them
 * nobody can sign up), the Coinflow values (optional: billing stays off), FLY_CERTS_TOKEN
 * (optional: custom domains get no certificates without it), the off-Fly backup bucket, and the
 * media bucket's credentials if they ever have to be pasted by hand. SERVICE_ACCOUNT_DID and
 * LEXICON_ACCOUNT_DID are filled in by the deploy's accounts step. The group host has no secrets
 * here: it makes its own keys (host-secrets.json) on its volume the first time it starts
 * (infra/groups/README.md).
 *
 * The changeover from the old Dog Park (docs/deploy.md) starts from a NEW file: move the old one
 * to infra/.secrets.old.env first (the deploy's retire step checks it is there), then run this.
 * The old file keeps the old PDS's rotation key, which can still end old DIDs later.
 */

import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from 'jose';

const ROOT = resolve(import.meta.dir, '..');

function parseArgs(argv: string[]): { out: string; add: boolean; dryRun: boolean } {
	let out = resolve(ROOT, 'infra/.secrets.env');
	let add = false;
	let dryRun = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--add') add = true;
		else if (arg === '--dry-run') dryRun = true;
		else if (arg === '--out') {
			const value = argv[++i];
			if (!value) fail('--out takes a path.');
			out = resolve(process.cwd(), value);
		} else if (arg === '--help' || arg === '-h') {
			console.log('usage: bun scripts/secrets.ts [--add] [--dry-run] [--out <path>]   (default infra/.secrets.env)');
			process.exit(0);
		} else fail(`Unknown argument ${arg}.`);
	}
	return { out, add, dryRun };
}

function fail(message: string): never {
	console.error(`✗ ${message}`);
	process.exit(1);
}

/** One ES256 (P-256) private JWK on one line, `kid` = its RFC 7638 thumbprint. */
async function es256PrivateJwk(): Promise<string> {
	const { privateKey } = await generateKeyPair('ES256', { extractable: true });
	const jwk = await exportJWK(privateKey);
	const kid = await calculateJwkThumbprint(jwk, 'sha256');
	return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d, kid, alg: 'ES256', use: 'sig' });
}

/** A password for an account the site owns on its PDS: 24 random bytes, base64url. */
function password(): string {
	return randomBytes(24).toString('base64url');
}

/**
 * A Web Push (VAPID) key pair as web-push wants it: the public key is the uncompressed P-256
 * point, the private key the scalar, both base64url. WebCrypto makes it; no package needed.
 */
async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
	const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
	const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
	const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
	if (!jwk.d) throw new Error('the VAPID private key did not export');
	return { publicKey: Buffer.from(raw).toString('base64url'), privateKey: jwk.d };
}

// secp256k1 group order: a private key is an integer in [1, n-1].
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** A secp256k1 private key as 64 hex digits, as the PDS installer makes with openssl. */
function k256PrivateKeyHex(): string {
	for (;;) {
		const hex = randomBytes(32).toString('hex');
		const value = BigInt(`0x${hex}`);
		if (value > 0n && value < SECP256K1_N) return hex;
	}
}

interface Entry {
	name: string;
	value: string;
	comment: string;
	/** A plain default the owner may change, not a generated secret. */
	preset?: boolean;
}

const label = (entry: Entry) => (entry.preset ? 'default  ' : entry.value ? 'generated' : 'fill in  ');

async function sections(): Promise<Array<{ title: string; entries: Entry[] }>> {
	const vapid = await vapidKeys();
	return [
		{
			title: 'dogpark-web (fly secrets on the web app)',
			entries: [
				{
					name: 'APP_SECRET',
					value: randomBytes(32).toString('base64url'),
					comment: 'Seals stored OAuth sessions. Changing it signs everyone out.'
				},
				{
					name: 'OAUTH_PRIVATE_JWK',
					value: await es256PrivateJwk(),
					comment: "The OAuth client's ES256 key. Rotate by listing the new key first: see src/lib/server/atproto/keys.ts."
				},
				{
					name: 'TURNSTILE_SITE_KEY',
					value: '',
					comment:
						'REQUIRED, fill in: the Cloudflare Turnstile widget (managed mode, hostname dogpark.space only) that guards dogpark.space/signup. Without both keys the deploy stops: nobody could sign up.'
				},
				{ name: 'TURNSTILE_SECRET_KEY', value: '', comment: 'REQUIRED, fill in: that widget\'s secret key.' },
				{
					name: 'SITE_ADMIN_DIDS',
					value: '',
					comment:
						"Fill in once the operators' new accounts exist on the new PDS: their DIDs, comma separated. They become site admins when they sign in. Then run the web step again."
				},
				{
					name: 'FLY_CERTS_TOKEN',
					value: '',
					comment:
						"Optional, fill in: `fly tokens create deploy -a dogpark-web --name custom-domains --expiry 8760h`. The app adds paid communities' own domains as certificates on itself (docs/custom-domains.md). Empty: custom domains stay pending."
				}
			]
		},
		{
			title: 'dogpark-web, billing through Coinflow (fly secrets on the web app; all optional)',
			entries: [
				{
					name: 'COINFLOW_ENV',
					value: '',
					comment: 'sandbox or prod. With any of these six empty, billing is off and everything else works (docs/communities.md has the Coinflow set-up list).'
				},
				{ name: 'COINFLOW_MERCHANT_ID', value: '', comment: 'Optional: the merchant id from the Coinflow dashboard.' },
				{ name: 'COINFLOW_API_KEY', value: '', comment: 'Optional: the API key from the Coinflow dashboard.' },
				{ name: 'COINFLOW_WEBHOOK_KEYS', value: '', comment: 'Optional: webhook validation keys, comma separated (more than one while rotating).' },
				{ name: 'COINFLOW_PLAN_MONTH', value: '', comment: 'Optional: the Coinflow subscription plan for Plus, monthly.' },
				{ name: 'COINFLOW_PLAN_YEAR', value: '', comment: 'Optional: the Coinflow subscription plan for Plus, yearly.' }
			]
		},
		{
			title: 'dogpark-web, the social space (fly secrets on the web app)',
			entries: [
				{
					name: 'SERVICE_ACCOUNT_PASSWORD',
					value: password(),
					comment: 'Password of app.pack.dogpark.space, the account that reads every group for the index. The accounts step sets it on the PDS.'
				},
				{
					name: 'SITE_DID_PRIVATE_JWK',
					value: await es256PrivateJwk(),
					comment:
						"The site's own did:web key: it signs the notes that let a member start groups on the closed group host (infra/groups/README.md). Not the OAuth key."
				},
				{ name: 'VAPID_PUBLIC_KEY', value: vapid.publicKey, comment: 'Web Push. Changing the pair drops every phone that subscribed.' },
				{ name: 'VAPID_PRIVATE_KEY', value: vapid.privateKey, comment: 'Web Push, the private half.' },
				{
					name: 'BUCKET_NAME',
					value: '',
					comment:
						'Leave empty: the bucket step (`fly storage create`) sets these four on the app itself. Paste them here only to set them again by hand.'
				},
				{ name: 'AWS_ENDPOINT_URL_S3', value: '', comment: 'Leave empty (see BUCKET_NAME).' },
				{ name: 'AWS_ACCESS_KEY_ID', value: '', comment: 'Leave empty (see BUCKET_NAME).' },
				{ name: 'AWS_SECRET_ACCESS_KEY', value: '', comment: 'Leave empty (see BUCKET_NAME).' }
			]
		},
		{
			title: 'dogpark-groups (fly secrets on the group host)',
			entries: [
				{
					name: 'GROUP_HOST_ADMINS',
					value: '',
					comment:
						"REQUIRED, fill in: the operators' DIDs, comma-separated (set on the app as HOST_ADMINS). They may always start groups and admit founders by hand."
				}
			]
		},
		{
			title: 'dogpark-pds (fly secrets on the PDS; PDS_ADMIN_PASSWORD also on dogpark-web)',
			entries: [
				{ name: 'PDS_JWT_SECRET', value: randomBytes(16).toString('hex'), comment: 'Signs PDS sessions.' },
				{
					name: 'PDS_ADMIN_PASSWORD',
					value: randomBytes(16).toString('hex'),
					comment: 'Basic auth for com.atproto.admin.*. dogpark-web has it too: it mints the single-use invite code for each sign-up.'
				},
				{
					name: 'PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX',
					value: k256PrivateKeyHex(),
					comment: "Signs every account's PLC operations. NEVER lose or casually change it; keep a second copy apart."
				},
				{
					name: 'PDS_EMAIL_SMTP_URL',
					value: '',
					comment: 'REQUIRED, fill in: smtps://resend:<Resend API key>@smtp.resend.com:465/'
				},
			]
		},
		{
			title: 'Kept here for safekeeping and for the deploy script; not set on any app',
			entries: [
				{ name: 'FLY_ORG', value: '', comment: 'Fill in: the Fly organization slug that owns the apps (fly orgs list).' },
				{
					name: 'POSTGRES_SUPERUSER_PASSWORD',
					value: '',
					comment: 'Fill in after `fly postgres create`, which prints it once. Nothing deploys it.'
				},
				{
					name: 'LEXICON_ACCOUNT_PASSWORD',
					value: password(),
					comment: 'Password of lexicons.pack.dogpark.space, the account the published lexicons live in.'
				},
				{ name: 'LEXICON_ACCOUNT_DID', value: '', comment: 'Filled in by the accounts step. The _lexicon.dogpark.space TXT record names it.' },
				{ name: 'SERVICE_ACCOUNT_DID', value: '', comment: 'Filled in by the accounts step: the DID of app.pack.dogpark.space.' },
				{
					name: 'MEDIA_BUCKET',
					value: 'dogpark-web-media',
					preset: true,
					comment: "The name the bucket step creates the media bucket under. Not the old site's dogpark-media, which the cleanup step deletes."
				}
			]
		},
		{
			title: 'Off-Fly backups (scripts/backup.ts; not set on any app)',
			entries: [
				{ name: 'BACKUP_S3_ENDPOINT', value: '', comment: 'Fill in: the S3 endpoint of a bucket outside Fly (Backblaze B2, Cloudflare R2, Wasabi...).' },
				{ name: 'BACKUP_S3_REGION', value: 'auto', preset: true, comment: "The bucket's region, where the provider needs one." },
				{ name: 'BACKUP_S3_BUCKET', value: '', comment: 'Fill in: the bucket name. Give it object lock or versioning if the provider has it.' },
				{ name: 'BACKUP_S3_ACCESS_KEY_ID', value: '', comment: 'Fill in: a key that may write (and, for restores, read) that bucket only.' },
				{ name: 'BACKUP_S3_SECRET_ACCESS_KEY', value: '', comment: 'Fill in.' },
				{
					name: 'BACKUP_RECIPIENT_FILE',
					value: 'infra/backup-recipient.asc',
					preset: true,
					comment: 'The PUBLIC gpg key archives are encrypted to. The private key never sits on a machine that runs backups (docs/deploy.md, "Backups").'
				}
			]
		}
	];
}

function render(all: Array<{ title: string; entries: Entry[] }>, appended?: string): string {
	const lines = appended
		? [`# ${appended}.`, '']
		: [
				'# Dog Park deployment secrets. Made by scripts/secrets.ts, read by scripts/deploy.ts.',
				'# Never commit this file (infra/.secrets.env is git-ignored). Keep a copy in a password',
				'# manager: the PLC rotation key and APP_SECRET cannot be regenerated without breaking things.',
				''
			];
	for (const section of all) {
		lines.push(`# --- ${section.title} ---`);
		for (const entry of section.entries) {
			lines.push(`# ${entry.comment}`);
			// Values are base64url, hex or JSON: nothing a `#` or a quote could cut.
			lines.push(`${entry.name}=${entry.value}`);
		}
		lines.push('');
	}
	return lines.join('\n');
}

/** The names an existing file already has. Values are not kept: only the names are needed. */
function namesIn(path: string): Set<string> {
	const names = new Set<string>();
	for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
		const match = /^([A-Z][A-Z0-9_]*)=/.exec(line);
		if (match) names.add(match[1]!);
	}
	return names;
}

const { out, add, dryRun } = parseArgs(process.argv.slice(2));
const fromHere = relative(process.cwd(), out);
const shown = fromHere && !fromHere.startsWith('..') ? fromHere : out;

if (!add) {
	if (existsSync(out)) {
		fail(`${out} exists. Not overwriting it; --add appends only the names it lacks, or move it away first if you really mean to start over.`);
	}
	const all = await sections();
	if (dryRun) {
		console.log(`Would write ${shown} (mode 600); nothing written:`);
	} else {
		mkdirSync(dirname(out), { recursive: true });
		// 'wx': fails if the file appeared in the meantime; 0o600 from the moment it exists.
		const fd = openSync(out, 'wx', 0o600);
		try {
			writeSync(fd, render(all));
		} finally {
			closeSync(fd);
		}
		console.log(`Wrote ${shown} (mode 600):`);
	}
	for (const section of all) {
		for (const entry of section.entries) console.log(`  ${label(entry)}  ${entry.name}`);
	}
} else {
	if (!existsSync(out)) fail(`${out} does not exist; run without --add to make it.`);
	const have = namesIn(out);
	const missing = (await sections())
		.map((section) => ({ title: section.title, entries: section.entries.filter((e) => !have.has(e.name)) }))
		.filter((section) => section.entries.length);
	if (!missing.length) {
		console.log(`${shown} already has every name; nothing to add.`);
		process.exit(0);
	}
	const mode = statSync(out).mode & 0o777;
	if (mode & 0o077) console.log(`! ${shown} is mode ${mode.toString(8)}; chmod 600 it.`);
	if (!dryRun) {
		const existing = readFileSync(out, 'utf8');
		const text = render(missing, `Added by scripts/secrets.ts --add on ${new Date().toISOString().slice(0, 10)}`);
		// 'a': appends; nothing already in the file is rewritten.
		const fd = openSync(out, 'a');
		try {
			writeSync(fd, `${existing.endsWith('\n') ? '' : '\n'}\n${text}`);
		} finally {
			closeSync(fd);
		}
	}
	console.log(`${dryRun ? 'Would append to' : 'Appended to'} ${shown} (${have.size} names already there, left as they are)${dryRun ? '; nothing written' : ''}:`);
	for (const section of missing) {
		for (const entry of section.entries) console.log(`  ${label(entry)}  ${entry.name}`);
	}
}
