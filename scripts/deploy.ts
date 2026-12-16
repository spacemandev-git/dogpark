/**
 * Sets up and deploys Dog Park on Fly.io, and carries out the one-time changeover from the old
 * Dog Park (docs/deploy.md, "Changeover"). Run by the owner only (CLAUDE.md). By default it changes
 * nothing: it runs read-only checks and prints, in order, every command each step would run and
 * what that command does.
 *
 *   bun scripts/deploy.ts                          dry run of every step, in order
 *   bun scripts/deploy.ts pds web                  dry run of some steps
 *   bun scripts/deploy.ts --execute web            run that step for real (one step per run)
 *   bun scripts/deploy.ts --execute --wipe retire  a step that destroys something: needs --wipe
 *                                                  as well, and asks you to type a confirmation
 *   --secrets <path>                               read that file instead of infra/.secrets.env
 *                                                  (its .secrets.old.env is looked for beside it)
 *
 * Steps, in changeover order. After the changeover, a deploy is just `--execute web` (or pds,
 * groups), and every step is safe to run again: what exists is skipped.
 *
 *   postgres    dogpark-db, one node; creates dogpark-web and attaches it (DATABASE_URL)
 *   bucket      the private media bucket, attached to dogpark-web
 *   web         dogpark-web: app, IPs, secrets, deploy (migrations as the release command), health.
 *               Answers at dogpark-web.fly.dev until the hostnames step.
 *   retire      WIPE. The old site: stop it, snapshot its volumes, keep the old group host's keys,
 *               then end every old account on the old PDS (delete + PLC tombstone) and tombstone
 *               old groups nobody deleted. After this there is no going back.
 *   changeover  WIPE. Take dogpark.space, www, *.dogpark.space and db.dogpark.space off the old
 *               apps, and destroy the old PDS and group host machines (their volumes stay,
 *               detached). dogpark.space is down from here until the hostnames step.
 *   pds         dogpark-pds on a new volume: secrets, certificates for pds. and *.pack., deploy,
 *               firehose floor (seq-floor.mjs), health
 *   accounts    lexicons.pack.dogpark.space and app.pack.dogpark.space on the PDS (fly proxy)
 *   lexicons    publish lexicons/space/dogpark into the lexicon account
 *   groups      dogpark-groups on a new volume: HOST_ADMINS, certificates, deploy, floor, health
 *   hostnames   certificates for dogpark.space, www and *.dogpark.space on dogpark-web, and the
 *               DNS records to change at Namecheap
 *   cleanup     WIPE, days later: destroy dogpark-app, dogpark-stdb, the old bucket and the old,
 *               detached volumes
 *
 * Read-only checks first: flyctl and login; infra/.secrets.env has every value the steps need
 * (names only are ever printed); each fly.toml names the right app and region; image pins; what
 * Fly has now (apps, machines, volumes, certificates); what DNS answers. Nothing is sent to the
 * apps themselves in a dry run except public, read-only GETs (the old group host's list of groups,
 * relays' host status).
 *
 * Secret values reach flyctl on stdin (`fly secrets import --stage`) and child scripts through
 * their environment, never on a command line. Commands that print a password or key have their
 * output masked or swallowed.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Resolver } from 'node:dns/promises';
import { connect } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { loadCountries } from '../src/lib/server/signup/country.ts';
import { ensureAccount, type SiteAccount } from './lib/pds-accounts.ts';

const ROOT = resolve(import.meta.dir, '..');
/** `--secrets <path>` reads another file (a rehearsal); the default is the real one. */
const secretsArg = process.argv.indexOf('--secrets');
const SECRETS_FILE = secretsArg > 0 && process.argv[secretsArg + 1] ? resolve(process.cwd(), process.argv[secretsArg + 1]!) : join(ROOT, 'infra/.secrets.env');
/** The old Dog Park's secrets file, moved aside before the new one is made (docs/deploy.md). */
const OLD_SECRETS_FILE = join(SECRETS_FILE, '..', '.secrets.old.env');
/** Where the retire step keeps the old group host's keys (git-ignored by `.secrets*`). */
const OLD_GROUP_KEYS_FILE = 'infra/.secrets.old-groups-host.json';

const DOMAIN = 'dogpark.space';
const HANDLES = `pack.${DOMAIN}`;
const REGION = 'iad';
const CONFIRM_TEXT = `wipe ${DOMAIN}`;
/** Firehose numbers start above this on the new PDS and group host (relays' old cursors are lower). */
const SEQ_FLOOR = 10000;

const STEPS = ['postgres', 'bucket', 'web', 'retire', 'changeover', 'pds', 'accounts', 'lexicons', 'groups', 'hostnames', 'cleanup'] as const;
type Step = (typeof STEPS)[number];
const WIPE_STEPS = new Set<Step>(['retire', 'changeover', 'cleanup']);

interface WebToml {
	env?: Record<string, string>;
}
const webToml = Bun.TOML.parse(readFileSync(join(ROOT, 'fly.toml'), 'utf8')) as WebToml;
const SOCIAL_ON = ['1', 'true'].includes(webToml.env?.SOCIAL_ENABLED ?? '');

const APPS = {
	db: { name: 'dogpark-db' },
	pds: {
		name: 'dogpark-pds',
		config: 'infra/pds/fly.toml',
		context: 'infra/pds',
		volume: { name: 'pds_data_v2', sizeGb: 5 },
		oldVolume: 'pds_data',
		hostnames: [`pds.${DOMAIN}`, `*.${HANDLES}`],
		health: 'https://dogpark-pds.fly.dev/xrpc/_health'
	},
	groups: {
		name: 'dogpark-groups',
		config: 'infra/groups/fly.toml',
		context: 'infra/groups',
		volume: { name: 'groups_data_v2', sizeGb: 5 },
		oldVolume: 'groups_data',
		hostnames: [`groups.${DOMAIN}`, `*.groups.${DOMAIN}`],
		health: 'https://dogpark-groups.fly.dev/xrpc/_health'
	},
	web: {
		name: 'dogpark-web',
		config: 'fly.toml',
		context: '.',
		hostnames: [DOMAIN, `www.${DOMAIN}`, `*.${DOMAIN}`],
		health: 'https://dogpark-web.fly.dev/healthz'
	}
};

/** The old Dog Park, as it was on 2026-12-15 (fly apps list, certs list, storage list). */
const OLD = {
	web: 'dogpark-app',
	stdb: 'dogpark-stdb',
	bucket: 'dogpark-media',
	/** Hostnames that move to dogpark-web or go away, by the app holding them now. */
	certs: {
		'dogpark-app': [DOMAIN, `www.${DOMAIN}`],
		'dogpark-pds': [`*.${DOMAIN}`],
		'dogpark-stdb': [`db.${DOMAIN}`]
	} as Record<string, string[]>,
	/** Secrets on the reused apps that the new configuration replaces with [env] or drops. */
	staleSecrets: { 'dogpark-groups': ['INVITE_REQUIRED'] } as Record<string, string[]>
};

/** The accounts the site owns on its PDS. `createAs` differs where the handle is reserved. */
const ACCOUNTS = {
	lexicons: { handle: `lexicons.${HANDLES}`, createAs: `lexicons.${HANDLES}`, email: `lexicons@${DOMAIN}`, password: 'LEXICON_ACCOUNT_PASSWORD', did: 'LEXICON_ACCOUNT_DID' },
	service: { handle: `app.${HANDLES}`, createAs: `dogpark-svc.${HANDLES}`, email: `app@${DOMAIN}`, password: 'SERVICE_ACCOUNT_PASSWORD', did: 'SERVICE_ACCOUNT_DID' }
} as const;

const PDS_TUNNEL_PORT = 13000;

const BUCKET_SECRETS = ['BUCKET_NAME', 'AWS_ENDPOINT_URL_S3', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];
const VAPID_SECRETS = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'];
const TURNSTILE_SECRETS = ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'];

const SECRETS: Record<Step, { required: string[]; optional: string[] }> = {
	postgres: { required: ['FLY_ORG'], optional: [] },
	bucket: { required: ['FLY_ORG', 'MEDIA_BUCKET'], optional: [] },
	web: {
		// Turnstile and the PDS admin password are required: without them nobody can sign up.
		required: ['FLY_ORG', 'APP_SECRET', 'OAUTH_PRIVATE_JWK', 'PDS_ADMIN_PASSWORD', ...TURNSTILE_SECRETS, ...(SOCIAL_ON ? ['SERVICE_ACCOUNT_PASSWORD'] : [])],
		optional: [
			...(SOCIAL_ON ? [] : ['SERVICE_ACCOUNT_PASSWORD']),
			'SITE_DID_PRIVATE_JWK',
			'SITE_ADMIN_DIDS',
			'FLY_CERTS_TOKEN',
			'RESEND_API_KEY',
			...VAPID_SECRETS,
			...BUCKET_SECRETS
		]
	},
	retire: { required: [], optional: [] },
	changeover: { required: [], optional: [] },
	pds: { required: ['FLY_ORG', 'PDS_JWT_SECRET', 'PDS_ADMIN_PASSWORD', 'PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX', 'PDS_EMAIL_SMTP_URL'], optional: [] },
	accounts: { required: ['PDS_ADMIN_PASSWORD', 'SERVICE_ACCOUNT_PASSWORD', 'LEXICON_ACCOUNT_PASSWORD'], optional: ['SERVICE_ACCOUNT_DID', 'LEXICON_ACCOUNT_DID'] },
	lexicons: { required: ['LEXICON_ACCOUNT_PASSWORD'], optional: ['LEXICON_ACCOUNT_DID'] },
	groups: { required: ['FLY_ORG', 'GROUP_HOST_ADMINS'], optional: [] },
	hostnames: { required: [], optional: [] },
	cleanup: { required: ['FLY_ORG'], optional: [] }
};
/** Values in the file that are for safekeeping or for this script, never set on an app as they are. */
const NOT_FOR_APPS = new Set(['FLY_ORG', 'POSTGRES_SUPERUSER_PASSWORD', 'LEXICON_ACCOUNT_PASSWORD', 'SERVICE_ACCOUNT_DID', 'LEXICON_ACCOUNT_DID', 'MEDIA_BUCKET', 'GROUP_HOST_ADMINS']);

// ---------------------------------------------------------------------------------------------
// Arguments and output

function fail(message: string): never {
	closeTunnels();
	console.error(`\n✗ ${message}`);
	process.exit(1);
}

function parseArgs(argv: string[]): { execute: boolean; wipe: boolean; steps: Step[] } {
	let execute = false;
	let wipe = false;
	const steps: Step[] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (arg === '--secrets') i++;
		else if (arg === '--execute') execute = true;
		else if (arg === '--wipe') wipe = true;
		else if (arg === '--help' || arg === '-h') {
			console.log(readFileSync(import.meta.path, 'utf8').split('*/')[0]);
			process.exit(0);
		} else if ((STEPS as readonly string[]).includes(arg)) steps.push(arg as Step);
		else fail(`Unknown argument ${arg}. Steps: ${STEPS.join(', ')}. See --help.`);
	}
	if (execute && steps.length !== 1) fail(`--execute runs exactly one step: --execute ${STEPS.join(' | ')}.`);
	if (execute && WIPE_STEPS.has(steps[0]!) && !wipe) fail(`The ${steps[0]} step destroys things: run it with --execute --wipe ${steps[0]}.`);
	if (wipe && !(execute && WIPE_STEPS.has(steps[0]!))) fail(`--wipe goes only with --execute and one of: ${[...WIPE_STEPS].join(', ')}.`);
	return { execute, wipe, steps: steps.length ? steps : [...STEPS] };
}

const heading = (text: string) => console.log(`\n━━ ${text}`);
const note = (text: string) => console.log(`   ${text}`);
const ok = (text: string) => console.log(`   ✓ ${text}`);
const warn = (text: string) => console.log(`   ! ${text}`);

function shellQuote(arg: string): string {
	return /^[A-Za-z0-9_./:=@,+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

// ---------------------------------------------------------------------------------------------
// Running flyctl

async function run(cmd: string[], options: { stdin?: string; capture?: boolean; env?: Record<string, string> } = {}) {
	const proc = Bun.spawn(cmd, {
		cwd: ROOT,
		env: { ...process.env, ...options.env },
		stdin: options.stdin !== undefined ? new Blob([options.stdin]) : 'inherit',
		stdout: options.capture ? 'pipe' : 'inherit',
		stderr: options.capture ? 'pipe' : 'inherit'
	});
	const stdout = options.capture ? await new Response(proc.stdout).text() : '';
	if (options.capture) await new Response(proc.stderr).text();
	return { code: await proc.exited, stdout };
}

/** Passwords as flyctl prints them: a `Password:` line and the userinfo of a connection string. */
function maskPasswords(text: string): string {
	return text.replace(/(Password:\s*)\S+/g, '$1[hidden]').replace(/(postgres(?:ql)?:\/\/[^:/@\s]+:)[^@\s]+@/g, '$1[hidden]@');
}

async function runMasked(cmd: string[]): Promise<{ code: number; output: string }> {
	const proc = Bun.spawn(cmd, { cwd: ROOT, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
	const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	const output = `${stdout}${stderr}`;
	console.log(maskPasswords(output).replace(/^/gm, '      '));
	return { code, output };
}

/** Write a value into infra/.secrets.env (the file stays mode 600), replacing an empty line for it. */
function saveSecret(name: string, value: string) {
	const lines = readFileSync(SECRETS_FILE, 'utf8').split('\n');
	const at = lines.findIndex((line) => line.startsWith(`${name}=`));
	if (at >= 0) lines[at] = `${name}=${value}`;
	else lines.push(`${name}=${value}`);
	writeFileSync(SECRETS_FILE, lines.join('\n'), { mode: 0o600 });
}

/** A read-only query, run in dry runs too. Null when it fails (an app that does not exist yet). */
async function query<T>(cmd: string[]): Promise<T | null> {
	const { code, stdout } = await run(cmd, { capture: true });
	if (code !== 0) return null;
	try {
		return JSON.parse(stdout) as T;
	} catch {
		return null;
	}
}

interface Plan {
	execute: boolean;
	n: number;
}

/**
 * One command of a step: printed with what it does; run only with --execute. `skip` explains why
 * it is not needed (something already exists), and then it is not run either way.
 */
async function command(
	plan: Plan,
	what: string,
	cmd: string[],
	opts: {
		stdin?: string;
		stdinLabel?: string;
		env?: Record<string, string>;
		skip?: string | false | null;
		masked?: (output: string) => void;
		silent?: boolean;
		/** A failure is reported and the step goes on (for checks whose answer is for you to read). */
		mayFail?: boolean;
		/** Printed in capitals before the command: it destroys something. */
		destroys?: string;
	} = {}
) {
	plan.n += 1;
	console.log(`\n   ${plan.n}. ${what}`);
	if (opts.destroys) console.log(`      DESTROYS: ${opts.destroys}`);
	const envLabel = opts.env ? `${Object.keys(opts.env).map((k) => `${k}=…`).join(' ')} ` : '';
	console.log(`      $ ${envLabel}${cmd.map(shellQuote).join(' ')}${opts.stdinLabel ? `  < ${opts.stdinLabel}` : ''}`);
	if (opts.skip) {
		console.log(`      (skipped: ${opts.skip})`);
		return;
	}
	if (!plan.execute) return;
	// The plan shows `<a name>` for what is not known yet; a real command never runs with one.
	const unknown = cmd.find((arg) => /^<.+>$/.test(arg));
	if (unknown) fail(`${unknown} is not known yet, so nothing was run. Run the same step again.`);
	let code: number;
	if (opts.masked) {
		const result = await runMasked(cmd);
		code = result.code;
		opts.masked(result.output);
	} else if (opts.silent) {
		code = (await run(cmd, { capture: true })).code;
		console.log(`      (its output holds credentials and is not shown; exit ${code})`);
	} else code = (await run(cmd, { stdin: opts.stdin, env: opts.env })).code;
	if (code !== 0) {
		if (opts.mayFail) warn(`exit ${code}; read the output above and decide before going on.`);
		else fail(`That command failed (exit ${code}). Fix it, then run the same step again: it skips what is done.`);
	}
}

/** A pause for something only you can do (DNS, waiting for relays); printed, never run. */
function manual(plan: Plan, what: string, lines: string[] = []) {
	plan.n += 1;
	console.log(`\n   ${plan.n}. YOU: ${what}`);
	for (const line of lines) console.log(`      ${line}`);
}

/**
 * Stops a running step until you have looked and typed `word`. Anything else (Enter, no terminal)
 * ends the run with nothing further changed. A dry run only prints that it would stop here.
 */
function pauseUntil(plan: Plan, word: string, what: string, lines: string[] = [], wayBack = '') {
	manual(plan, what, lines);
	if (!plan.execute) {
		console.log(`      (a real run stops here until you type "${word}")`);
		return;
	}
	const typed = prompt(`      Type "${word}" to go on, or press Enter to stop:`);
	if (typed?.trim() !== word) fail(`Stopped before the next command.${wayBack ? ` ${wayBack}` : ''} Run the same step again to continue from here.`);
}

// ---------------------------------------------------------------------------------------------
// Background tunnel to the PDS (`fly proxy`), for the two steps that talk to it as its admin

const tunnels: Array<ReturnType<typeof Bun.spawn>> = [];

function closeTunnels() {
	for (const t of tunnels.splice(0)) t.kill('SIGTERM');
}
process.on('SIGINT', () => {
	closeTunnels();
	process.exit(130);
});
process.on('exit', closeTunnels);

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

async function pdsTunnel(plan: Plan): Promise<string> {
	const base = `http://127.0.0.1:${PDS_TUNNEL_PORT}`;
	const cmd = ['fly', 'proxy', `${PDS_TUNNEL_PORT}:3000`, '-a', APPS.pds.name, '--quiet'];
	plan.n += 1;
	console.log(`\n   ${plan.n}. Open a tunnel to the PDS over Fly's private network, in the background, closed when this step ends.`);
	console.log(`      $ ${cmd.map(shellQuote).join(' ')} &`);
	if (!plan.execute) return base;
	if (await portOpen(PDS_TUNNEL_PORT)) fail(`Port ${PDS_TUNNEL_PORT} is already in use on this machine; free it and run the step again.`);
	tunnels.push(Bun.spawn(cmd, { cwd: ROOT, stdout: 'ignore', stderr: 'inherit' }));
	for (let i = 0; i < 60; i++) {
		const up = await fetch(`${base}/xrpc/_health`, { signal: AbortSignal.timeout(3000) }).then(
			(r) => r.ok,
			() => false
		);
		if (up) return base;
		await Bun.sleep(1000);
	}
	fail(`No answer from ${APPS.pds.name} through fly proxy on ${base} after a minute.`);
}

// ---------------------------------------------------------------------------------------------
// The secrets files

function readSecrets(path = SECRETS_FILE): Map<string, string> {
	const values = new Map<string, string>();
	if (!existsSync(path)) return values;
	readFileSync(path, 'utf8')
		.split(/\r?\n/)
		.forEach((line, i) => {
			if (!line.trim() || line.trimStart().startsWith('#')) return;
			const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
			if (!match) fail(`${relative(ROOT, path)}:${i + 1} is not NAME=value.`);
			values.set(match[1]!, match[2]!.trim());
		});
	return values;
}

function checkEs256Jwk(name: string, value: string | undefined, problems: string[]) {
	if (!value) return;
	try {
		const parsed = JSON.parse(value) as Record<string, unknown>;
		if (parsed.kty !== 'EC' || parsed.crv !== 'P-256' || typeof parsed.d !== 'string' || typeof parsed.kid !== 'string') {
			problems.push(`${name} is not an ES256 private JWK with a kid`);
		}
	} catch {
		problems.push(`${name} is not JSON`);
	}
}

/** Problems with the values a step needs, by name only. */
function checkSecrets(step: Step, values: Map<string, string>): string[] {
	const problems: string[] = [];
	for (const name of SECRETS[step].required) if (!values.get(name)) problems.push(`${name} is empty or missing`);
	if (step === 'web') {
		checkEs256Jwk('OAUTH_PRIVATE_JWK', values.get('OAUTH_PRIVATE_JWK'), problems);
		checkEs256Jwk('SITE_DID_PRIVATE_JWK', values.get('SITE_DID_PRIVATE_JWK'), problems);
		const oauth = values.get('OAUTH_PRIVATE_JWK');
		if (oauth && oauth === values.get('SITE_DID_PRIVATE_JWK')) problems.push('SITE_DID_PRIVATE_JWK must be a different key from OAUTH_PRIVATE_JWK');
		const secret = values.get('APP_SECRET');
		if (secret && secret.length < 32) problems.push('APP_SECRET is shorter than 32 characters');
		if (VAPID_SECRETS.filter((n) => values.get(n)).length === 1) problems.push('give both VAPID keys or neither');
		const bucket = BUCKET_SECRETS.filter((n) => values.get(n));
		if (bucket.length && bucket.length !== BUCKET_SECRETS.length) problems.push(`give all four of ${BUCKET_SECRETS.join(', ')} or none (fly storage create sets them on the app)`);
		const admins = (values.get('SITE_ADMIN_DIDS') ?? '').split(',').map((d) => d.trim()).filter(Boolean);
		if (admins.some((d) => !/^did:(plc|web):[a-z0-9._%:-]+$/i.test(d))) problems.push('SITE_ADMIN_DIDS is not a comma-separated list of DIDs');
	}
	if (step === 'pds') {
		const rotation = values.get('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX');
		if (rotation && !/^[0-9a-f]{64}$/.test(rotation)) problems.push('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX is not 64 lowercase hex digits');
		const smtp = values.get('PDS_EMAIL_SMTP_URL');
		if (smtp && !/^smtps?:\/\//.test(smtp)) problems.push('PDS_EMAIL_SMTP_URL is not an smtp:// or smtps:// URL');
		if ([...values.keys()].some((n) => n.startsWith('PDS_HCAPTCHA_'))) problems.push('remove the PDS_HCAPTCHA_* lines: sign-up is by invite code only (infra/pds/README.md)');
	}
	if (step === 'groups') {
		const admins = (values.get('GROUP_HOST_ADMINS') ?? '').split(',').map((d) => d.trim()).filter(Boolean);
		if (admins.some((d) => !/^did:(plc|web):[a-z0-9._%:-]+$/i.test(d))) problems.push('GROUP_HOST_ADMINS is not a comma-separated list of DIDs');
	}
	if (step === 'bucket') {
		const bucket = values.get('MEDIA_BUCKET') ?? '';
		if (bucket === OLD.bucket) problems.push(`MEDIA_BUCKET is the old site's ${OLD.bucket}, which the cleanup step deletes; use a new name`);
		if (bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) problems.push('MEDIA_BUCKET is not a bucket name (3–63 lowercase letters, digits, dashes)');
	}
	if (step === 'retire') {
		if (!existsSync(OLD_SECRETS_FILE)) problems.push('infra/.secrets.old.env is missing: move the old secrets file there before making the new one');
		else if (!readSecrets(OLD_SECRETS_FILE).get('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX')) problems.push("infra/.secrets.old.env has no PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX: the old PDS's key must be kept before its machine goes");
	}
	for (const did of ['SERVICE_ACCOUNT_DID', 'LEXICON_ACCOUNT_DID']) {
		const value = values.get(did);
		if ((step === 'accounts' || step === 'lexicons') && value && !value.startsWith('did:plc:')) problems.push(`${did} is not a did:plc`);
	}
	return problems;
}

function importText(names: string[], values: Map<string, string>, rename: Record<string, string> = {}): string {
	const present = names.filter((n) => values.get(n));
	for (const name of present) {
		if (/['\r\n]/.test(values.get(name)!)) fail(`${name} contains a quote or a line break; fly secrets import would change it.`);
	}
	return present.map((n) => `${rename[n] ?? n}='${values.get(n)}'`).join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// What Fly has now (read-only)

interface Machine {
	id: string;
	state: string;
	mounts: string[];
}
interface Volume {
	id: string;
	name: string;
	attachedTo: string | null;
}

interface Fleet {
	loggedIn: boolean;
	apps: Set<string>;
	machines: Map<string, Machine[]>;
	volumes: Map<string, Volume[]>;
	certs: Map<string, Set<string>>;
	secretNames: Map<string, Set<string>>;
	ips: Map<string, Array<{ address: string; type: string }>>;
	buckets: string;
}

async function readFleet(loggedIn: boolean): Promise<Fleet> {
	const fleet: Fleet = { loggedIn, apps: new Set(), machines: new Map(), volumes: new Map(), certs: new Map(), secretNames: new Map(), ips: new Map(), buckets: '' };
	if (!loggedIn) return fleet;
	const list = await query<Array<{ Name?: string; name?: string }>>(['fly', 'apps', 'list', '--json']);
	for (const app of list ?? []) fleet.apps.add(app.Name ?? app.name ?? '');
	const names = [APPS.db.name, APPS.pds.name, APPS.groups.name, APPS.web.name, OLD.web, OLD.stdb].filter((n) => fleet.apps.has(n));
	await Promise.all(
		names.map(async (app) => {
			const [machines, volumes, certs, secrets, ips] = await Promise.all([
				query<Array<{ id: string; state: string; config?: { mounts?: Array<{ name?: string }> } }>>(['fly', 'machines', 'list', '-a', app, '--json']),
				query<Array<{ id: string; name: string; state?: string; attached_machine_id?: string | null }>>(['fly', 'volumes', 'list', '-a', app, '--json']),
				query<Array<{ Hostname?: string; hostname?: string }>>(['fly', 'certs', 'list', '-a', app, '--json']),
				query<Array<{ Name?: string; name?: string }>>(['fly', 'secrets', 'list', '-a', app, '--json']),
				query<Array<{ Address?: string; address?: string; Type?: string; type?: string }>>(['fly', 'ips', 'list', '-a', app, '--json'])
			]);
			fleet.machines.set(app, (machines ?? []).map((m) => ({ id: m.id, state: m.state, mounts: (m.config?.mounts ?? []).map((x) => x.name ?? '') })));
			fleet.volumes.set(app, (volumes ?? []).filter((v) => v.state !== 'destroyed').map((v) => ({ id: v.id, name: v.name, attachedTo: v.attached_machine_id ?? null })));
			fleet.certs.set(app, new Set((certs ?? []).map((c) => c.Hostname ?? c.hostname ?? '')));
			fleet.secretNames.set(app, new Set((secrets ?? []).map((s) => s.Name ?? s.name ?? '')));
			fleet.ips.set(app, (ips ?? []).map((ip) => ({ address: ip.Address ?? ip.address ?? '', type: (ip.Type ?? ip.type ?? '').toLowerCase() })));
		})
	);
	const storage = await run(['fly', 'storage', 'list'], { capture: true });
	fleet.buckets = storage.code === 0 ? storage.stdout : '';
	return fleet;
}

const bucketExists = (fleet: Fleet, name: string) => new RegExp(`(^|[\\s│|])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([\\s│|]|$)`, 'm').test(fleet.buckets);

/** Which app holds a hostname's certificate now, if any. */
function certHolder(fleet: Fleet, hostname: string): string | null {
	for (const [app, names] of fleet.certs) if (names.has(hostname)) return app;
	return null;
}

/** A machine of the app that still runs on the old Dog Park's volume. */
const oldMachine = (fleet: Fleet, app: { name: string; oldVolume: string }) => (fleet.machines.get(app.name) ?? []).find((m) => m.mounts.includes(app.oldVolume));

// ---------------------------------------------------------------------------------------------
// Read-only checks

async function preflight(steps: Step[], values: Map<string, string>): Promise<Fleet> {
	heading('Read-only checks');
	let problems = 0;

	const version = await run(['fly', 'version'], { capture: true }).catch(() => ({ code: 1, stdout: '' }));
	if (version.code !== 0) {
		warn('flyctl is not installed: https://fly.io/docs/flyctl/install/');
		problems++;
	} else ok(version.stdout.split('\n')[0]!.split(' Commit')[0]!);

	// whoami prints the account's email: only whether it worked is shown.
	const loggedIn = version.code === 0 && (await run(['fly', 'auth', 'whoami'], { capture: true })).code === 0;
	if (loggedIn) ok('logged in to Fly');
	else {
		warn('not logged in to Fly (fly auth login); what Fly has now is not checked');
		problems++;
	}
	const fleet = await readFleet(loggedIn);

	if (loggedIn) {
		heading('What Fly has now');
		for (const name of [APPS.db.name, APPS.web.name, APPS.pds.name, APPS.groups.name, OLD.web, OLD.stdb]) {
			if (!fleet.apps.has(name)) {
				note(`${name}: ${name === OLD.web || name === OLD.stdb ? 'gone' : 'not created yet'}`);
				continue;
			}
			const machines = fleet.machines.get(name) ?? [];
			const volumes = fleet.volumes.get(name) ?? [];
			const certs = [...(fleet.certs.get(name) ?? [])];
			note(
				`${name}: ${machines.map((m) => `machine ${m.id} ${m.state}${m.mounts.length ? ` on ${m.mounts.join(',')}` : ''}`).join('; ') || 'no machines'}` +
					`${volumes.length ? ` | volumes ${volumes.map((v) => `${v.name}${v.attachedTo ? '' : ' (detached)'}`).join(', ')}` : ''}` +
					`${certs.length ? ` | certs ${certs.join(', ')}` : ''}`
			);
		}
		note(`bucket ${OLD.bucket}: ${bucketExists(fleet, OLD.bucket) ? 'exists' : 'gone'}; ${values.get('MEDIA_BUCKET') || '<MEDIA_BUCKET>'}: ${bucketExists(fleet, values.get('MEDIA_BUCKET') ?? '') ? 'exists' : 'not created yet'}`);
		const stage = oldMachine(fleet, APPS.pds) ? 'before the changeover (the old PDS still runs)' : fleet.apps.has(OLD.web) ? 'after the changeover, before cleanup' : 'changed over and cleaned up';
		ok(`state: ${stage}`);
	}

	heading('Secrets file');
	if (!existsSync(SECRETS_FILE)) {
		warn('infra/.secrets.env does not exist: move the old one to infra/.secrets.old.env, then bun scripts/secrets.ts');
		problems++;
	} else {
		for (const step of steps) {
			const found = checkSecrets(step, values);
			if (found.length) {
				problems += found.length;
				for (const p of found) warn(`(${step}) ${p}`);
			} else if (SECRETS[step].required.length || step === 'retire') ok(`has what the ${step} step needs`);
		}
		const missing = [...new Set(steps.flatMap((s) => [...SECRETS[s].required, ...SECRETS[s].optional]))].filter((n) => !values.has(n));
		if (missing.length) note(`names not in the file at all (bun scripts/secrets.ts --add puts them there): ${missing.join(', ')}`);
		if (steps.includes('web')) {
			if (!values.get('SITE_DID_PRIVATE_JWK')) note('SITE_DID_PRIVATE_JWK is empty: the site cannot vouch for members, so only the group host operators can start groups.');
			if (!values.get('FLY_CERTS_TOKEN')) note("FLY_CERTS_TOKEN is empty: communities' own domains stay pending (docs/custom-domains.md).");
		}
	}
	note(`fly.toml: SOCIAL_ENABLED is ${SOCIAL_ON ? 'on' : 'off'}`);

	heading('Configuration');
	for (const app of [APPS.pds, APPS.groups, APPS.web]) {
		const toml = Bun.TOML.parse(readFileSync(join(ROOT, app.config), 'utf8')) as { app?: string; primary_region?: string; mounts?: { source?: string } | Array<{ source?: string }> };
		const mount = Array.isArray(toml.mounts) ? toml.mounts[0] : toml.mounts;
		if (toml.app !== app.name || toml.primary_region !== REGION) {
			warn(`${app.config} names ${toml.app} in ${toml.primary_region}; expected ${app.name} in ${REGION}`);
			problems++;
		} else ok(`${app.config}: ${app.name} in ${REGION}`);
		const volume = (app as { volume?: { name: string } }).volume?.name ?? null;
		if (volume && mount?.source !== volume) {
			warn(`${app.config} mounts ${mount?.source}; expected ${volume}`);
			problems++;
		}
	}
	const publicUrl = webToml.env?.PUBLIC_URL;
	if (publicUrl !== `https://${DOMAIN}`) {
		warn(`fly.toml: PUBLIC_URL is ${publicUrl}; expected https://${DOMAIN}`);
		problems++;
	}
	if (webToml.env?.ORIGIN) {
		warn('fly.toml sets ORIGIN: this app serves many hosts and must not (the comment there says why)');
		problems++;
	}
	const pdsToml = Bun.TOML.parse(readFileSync(join(ROOT, APPS.pds.config), 'utf8')) as { env?: Record<string, string> };
	if (pdsToml.env?.PDS_INVITE_REQUIRED !== 'true') {
		warn('infra/pds/fly.toml: PDS_INVITE_REQUIRED must be "true" (sign-up is through dogpark.space/signup only)');
		problems++;
	} else ok('the PDS requires an invite code for every new account');
	if (pdsToml.env?.PDS_SERVICE_HANDLE_DOMAINS !== `.${HANDLES}` || webToml.env?.PDS_HANDLE_DOMAIN !== `.${HANDLES}`) {
		warn(`handle domain: the PDS and fly.toml must both say .${HANDLES}`);
		problems++;
	}
	const groupsDockerfile = readFileSync(join(ROOT, 'infra/groups/Dockerfile'), 'utf8');
	const groupHostPin = /^FROM ghcr\.io\/bluesky-social\/group-host:(\S+)@sha256:[0-9a-f]{64}\s*$/m.exec(groupsDockerfile);
	if (!groupHostPin) {
		warn('infra/groups/Dockerfile does not pin the group host by version and digest');
		problems++;
	} else ok(`group host pinned: ${groupHostPin[1]} by digest`);
	const pdsPin = /^FROM ghcr\.io\/bluesky-social\/pds:(\S+)@sha256:[0-9a-f]{64}\s*$/m.exec(readFileSync(join(ROOT, 'infra/pds/Dockerfile'), 'utf8'));
	if (!pdsPin) {
		warn('infra/pds/Dockerfile does not pin the PDS by version and digest');
		problems++;
	} else ok(`PDS pinned: ${pdsPin[1]} by digest`);
	if (!existsSync(join(ROOT, 'bun.lock'))) {
		warn('bun.lock is missing: the image installs with --frozen-lockfile');
		problems++;
	}
	const bunPin = /oven\/bun:(\d+)\.(\d+)\.(\d+)@sha256:/.exec(readFileSync(join(ROOT, 'Dockerfile'), 'utf8'));
	if (!bunPin || Number(bunPin[1]) < 1 || (Number(bunPin[1]) === 1 && Number(bunPin[2]) < 4)) {
		warn('the Dockerfile does not pin oven/bun 1.4+ by digest');
		problems++;
	} else ok(`web image: Bun ${bunPin[1]}.${bunPin[2]}.${bunPin[3]} by digest`);

	await dnsReport(fleet, values);

	console.log(problems ? `\n   ${problems} problem(s) above.` : '\n   No problems found.');
	return fleet;
}

async function dnsReport(fleet: Fleet, values: Map<string, string>) {
	heading(`DNS for ${DOMAIN} (what it answers now; the hostnames step lists what it must become)`);
	const resolver = new Resolver();
	const lookup = async (name: string) => {
		const [v4, v6] = await Promise.all([resolver.resolve4(name).catch(() => []), resolver.resolve6(name).catch(() => [])]);
		return [...v4, ...v6];
	};
	const ipsOf = (app: string) => (fleet.apps.has(app) ? new Set((fleet.ips.get(app) ?? []).map((i) => i.address)) : null);
	const owner = (ip: string) => [...fleet.ips].find(([, list]) => list.some((i) => i.address === ip))?.[0];
	const probe = (under: string) => `dns-probe-${crypto.randomUUID().slice(0, 8)}.${under}`;
	const rows: Array<[string, string, string?]> = [
		[DOMAIN, APPS.web.name],
		[`www.${DOMAIN}`, APPS.web.name],
		[probe(DOMAIN), APPS.web.name, `*.${DOMAIN}`],
		[`pds.${DOMAIN}`, APPS.pds.name],
		[probe(HANDLES), APPS.pds.name, `*.${HANDLES}`],
		[`groups.${DOMAIN}`, APPS.groups.name],
		[probe(`groups.${DOMAIN}`), APPS.groups.name, `*.groups.${DOMAIN}`]
	];
	for (const [name, app, wildcard] of rows) {
		const got = await lookup(name);
		const label = wildcard ?? name;
		const expected = ipsOf(app);
		const holders = [...new Set(got.map((ip) => owner(ip) ?? '?'))].join(', ');
		if (!got.length) warn(`${label}: no A/AAAA record (should be ${app})`);
		else if (expected && got.every((ip) => expected.has(ip))) ok(`${label}: ${app}`);
		else note(`${label}: ${got.join(', ')} (${holders === '?' ? 'not a known app' : holders}; should be ${app})`);
	}
	// Networks change hands: an old list sends a few people here to ask for an account, and lets a few past.
	const { month } = loadCountries(join(ROOT, 'data/ip-countries.bin.gz'));
	if (Date.now() - Date.parse(`${month}-01`) > 180 * 86_400_000) warn(`the list of countries /signup reads is from ${month}: bun scripts/ip-countries.ts, then commit it`);
	const db = await lookup(`db.${DOMAIN}`);
	if (db.length) note(`db.${DOMAIN}: ${db.join(', ')} (the old SpacetimeDB; delete these records at the changeover)`);
	for (const base of [DOMAIN, HANDLES, `groups.${DOMAIN}`]) {
		const challenge = await resolver.resolveCname(`_acme-challenge.${base}`).catch(() => []);
		if (challenge.length) note(`_acme-challenge.${base} → ${challenge.join(', ')}`);
		else warn(`_acme-challenge.${base}: no CNAME (the wildcard certificate *.${base} needs it)`);
	}
	const lexiconDid = values.get('LEXICON_ACCOUNT_DID');
	const txt = (await resolver.resolveTxt(`_lexicon.${DOMAIN}`).catch(() => [])).map((parts) => parts.join(''));
	const wanted = lexiconDid ? `did=${lexiconDid}` : null;
	if (!txt.length) warn(`_lexicon.${DOMAIN}: no TXT record`);
	else if (wanted && txt.includes(wanted)) ok(`_lexicon.${DOMAIN} names the new lexicon account`);
	else note(`_lexicon.${DOMAIN} TXT ${txt.map((t) => `"${t}"`).join(', ')}${wanted ? ` (should be "${wanted}")` : ' (the old lexicon account; the accounts step makes the new one)'}`);
}

// ---------------------------------------------------------------------------------------------
// Building blocks

const planned = new Set<string>();

async function ensureApp(plan: Plan, fleet: Fleet, name: string, org: string) {
	await command(plan, `Create the app ${name} (no machines yet).`, ['fly', 'apps', 'create', name, '--org', org], {
		skip: (fleet.apps.has(name) && `${name} exists`) || (planned.has(name) && 'an earlier command above creates it')
	});
	planned.add(name);
}

async function ensureIps(plan: Plan, fleet: Fleet, app: string) {
	const types = (fleet.ips.get(app) ?? []).map((ip) => ip.type);
	await command(plan, `A dedicated public IPv6 address for ${app} (free).`, ['fly', 'ips', 'allocate-v6', '-a', app], { skip: types.includes('v6') && 'it has one' });
	await command(plan, `A shared public IPv4 address for ${app} (free).`, ['fly', 'ips', 'allocate-v4', '--shared', '-a', app], { skip: types.some((t) => t.includes('v4')) && 'it has one' });
}

async function ensureVolume(plan: Plan, fleet: Fleet, app: string, volume: { name: string; sizeGb: number }, what: string) {
	const named = (fleet.volumes.get(app) ?? []).filter((v) => v.name === volume.name);
	if (named.length > 1) fail(`${app} has ${named.length} volumes named ${volume.name}. It must have exactly one.`);
	await command(
		plan,
		`${what} (${volume.sizeGb} GB, encrypted, daily snapshots kept 30 days).`,
		['fly', 'volumes', 'create', volume.name, '-a', app, '-r', REGION, '-s', String(volume.sizeGb), '--scheduled-snapshots', '--snapshot-retention', '30', '--yes'],
		{ skip: named.length > 0 && 'it has its volume' }
	);
}

async function ensureCerts(plan: Plan, fleet: Fleet, app: string, hostnames: readonly string[]) {
	const have = fleet.certs.get(app) ?? new Set();
	for (const host of hostnames) {
		const holder = certHolder(fleet, host);
		const how = host.startsWith('*.') ? 'validated over DNS-01 through its _acme-challenge CNAME' : 'validated over TLS-ALPN once A/AAAA point here, or DNS-01 if the CNAME is there';
		await command(plan, `Certificate for ${host} (${how}).`, ['fly', 'certs', 'add', host, '-a', app], {
			skip: (have.has(host) && 'already added') || (holder && holder !== app && `still on ${holder}; the changeover step takes it off first`)
		});
	}
	for (const host of hostnames) {
		await command(plan, `Print the DNS records ${host} needs, and whether it is issued (read-only).`, ['fly', 'certs', 'setup', host, '-a', app], { mayFail: true });
	}
}

async function importSecrets(plan: Plan, step: 'pds' | 'web', app: string, values: Map<string, string>) {
	const names = [...SECRETS[step].required, ...SECRETS[step].optional].filter((n) => !NOT_FOR_APPS.has(n));
	const set = names.filter((n) => values.get(n));
	const unset = names.filter((n) => !values.get(n));
	await command(
		plan,
		`Stage ${app}'s secrets (${set.join(', ') || 'none'}); they reach the machine on the next deploy.${unset.length ? ` Empty in the file, so left as they are on the app: ${unset.join(', ')}.` : ''}`,
		['fly', 'secrets', 'import', '--stage', '-a', app],
		{ stdin: importText(names, values), stdinLabel: 'those values from infra/.secrets.env', skip: !set.length && 'nothing to set' }
	);
}

async function unsetStale(plan: Plan, fleet: Fleet, app: string) {
	const stale = (OLD.staleSecrets[app] ?? []).filter((n) => fleet.secretNames.get(app)?.has(n));
	if (!stale.length) return;
	await command(plan, `Remove secrets the old ${app} had that fly.toml now sets as [env] (a secret would override it): ${stale.join(', ')}.`, ['fly', 'secrets', 'unset', '--stage', '-a', app, ...stale]);
}

/** The PDS and the group host must not be deployed over the old machine: the changeover step goes first. */
function guardOld(fleet: Fleet, app: typeof APPS.pds | typeof APPS.groups, plan: Plan) {
	const old = oldMachine(fleet, app);
	if (!old) return;
	if (plan.execute) fail(`${app.name} still runs the old machine ${old.id} on ${app.oldVolume}. Run the retire and changeover steps first.`);
	warn(`${app.name} still runs the old machine ${old.id} on ${app.oldVolume}: these commands are for after the changeover step.`);
}

async function seqFloor(plan: Plan, app: string, kind: 'pds' | 'groups') {
	await command(
		plan,
		`Start the firehose above ${SEQ_FLOOR}, so relays' cursors from the old ${kind === 'pds' ? 'PDS' : 'host'} at this name are in the past. Raises, never lowers; harmless after the first time.`,
		['fly', 'ssh', 'console', '-a', app, '-C', `node /usr/local/lib/dogpark/seq-floor.mjs ${SEQ_FLOOR} ${kind}`]
	);
}

// ---------------------------------------------------------------------------------------------
// Steps

interface Context {
	values: Map<string, string>;
	fleet: Fleet;
}

async function stepPostgres(plan: Plan, { values, fleet }: Context) {
	heading('Step postgres: dogpark-db, unmanaged Fly Postgres, one node (infra/postgres/README.md)');
	const org = values.get('FLY_ORG') || '<FLY_ORG>';
	await command(
		plan,
		'Create the cluster: one node, shared-cpu-1x with 1 GB, a 5 GB volume. It prints the postgres password once: this script hides it and saves it in infra/.secrets.env as POSTGRES_SUPERUSER_PASSWORD.',
		['fly', 'postgres', 'create', '--name', APPS.db.name, '--org', org, '--region', REGION, '--initial-cluster-size', '1', '--vm-size', 'shared-cpu-1x', '--vm-memory', '1024', '--volume-size', '5'],
		{
			skip: fleet.apps.has(APPS.db.name) && `${APPS.db.name} exists`,
			masked: (output) => {
				const password = /Password:\s*(\S+)/.exec(output)?.[1];
				if (password) {
					saveSecret('POSTGRES_SUPERUSER_PASSWORD', password);
					ok('the postgres password is saved in infra/.secrets.env as POSTGRES_SUPERUSER_PASSWORD');
				} else warn('no password found in that output: nothing was saved');
			}
		}
	);
	planned.add(APPS.db.name);
	// Read again: on the first run the volume was made a moment ago, by the command above.
	const ids = ((plan.execute ? await readFleet(fleet.loggedIn) : fleet).volumes.get(APPS.db.name) ?? []).map((v) => v.id);
	for (const id of ids.length ? ids : ['<volume id from: fly volumes list -a dogpark-db>']) {
		await command(plan, 'Keep daily snapshots of the database volume for 30 days (the default is 5).', ['fly', 'volumes', 'update', id, '-a', APPS.db.name, '--scheduled-snapshots', '--snapshot-retention', '30']);
	}
	await ensureApp(plan, fleet, APPS.web.name, org);
	const hasUrl = fleet.secretNames.get(APPS.web.name)?.has('DATABASE_URL');
	await command(
		plan,
		'Create database `dogpark` and user `dogpark_web` and set DATABASE_URL on dogpark-web (staged until its first deploy).',
		['fly', 'postgres', 'attach', APPS.db.name, '--app', APPS.web.name, '--database-name', 'dogpark', '--database-user', 'dogpark_web'],
		{ skip: hasUrl && 'dogpark-web already has DATABASE_URL', masked: () => {} }
	);
}

async function stepBucket(plan: Plan, { values, fleet }: Context) {
	const bucket = values.get('MEDIA_BUCKET') || '<MEDIA_BUCKET>';
	heading(`Step bucket: the private Tigris bucket ${bucket} for uploaded media`);
	const org = values.get('FLY_ORG') || '<FLY_ORG>';
	const exists = bucketExists(fleet, bucket);
	if (!fleet.apps.has(APPS.web.name) && !planned.has(APPS.web.name)) note(`${APPS.web.name} must exist first (the postgres step creates it).`);
	await command(
		plan,
		`Create the bucket, private, attached to ${APPS.web.name}: Fly sets BUCKET_NAME, AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY on the app. Its output holds the keys and is not shown.`,
		['fly', 'storage', 'create', '--name', bucket, '--app', APPS.web.name, '--org', org, '--yes'],
		{ skip: exists && `${bucket} exists`, silent: true }
	);
	if (exists && !fleet.secretNames.get(APPS.web.name)?.has('AWS_SECRET_ACCESS_KEY') && !values.get('AWS_SECRET_ACCESS_KEY')) {
		warn(`${bucket} exists but ${APPS.web.name} has no bucket credentials. Make an access key (fly storage dashboard ${bucket}) and paste the four values into infra/.secrets.env; the web step sets them.`);
	}
}

async function stepWeb(plan: Plan, { values, fleet }: Context) {
	heading(`Step web: dogpark-web (answers at dogpark-web.fly.dev; the hostnames step gives it ${DOMAIN})`);
	const app = APPS.web;
	const org = values.get('FLY_ORG') || '<FLY_ORG>';
	await ensureApp(plan, fleet, app.name, org);
	await ensureIps(plan, fleet, app.name);
	await importSecrets(plan, 'web', app.name, values);
	await command(
		plan,
		"Build the image on Fly's builder, run the migrations as the release command, then replace the one machine (a few seconds down; open streams reconnect). If the remote build fails, add --local-only.",
		['fly', 'deploy', app.context, '--config', relative(app.context, app.config), '--ha=false']
	);
	await command(plan, 'Check the app and its database answer (read-only).', ['curl', '-fsS', app.health]);
}

/** The groups the old group host holds, from its public listRepos (read-only). */
/** The DIDs of the accounts (or groups) a server still lists, or null when it did not answer. */
async function listedRepos(host: string): Promise<string[] | null> {
	try {
		const res = await fetch(`https://${host}.${DOMAIN}/xrpc/com.atproto.sync.listRepos?limit=1000`, { signal: AbortSignal.timeout(8000) });
		if (!res.ok) return null;
		const body = (await res.json()) as { repos?: Array<{ did: string; active?: boolean }> };
		return Array.isArray(body.repos) ? body.repos.map((r) => r.did) : null;
	} catch {
		return null;
	}
}

async function answersOk(url: string): Promise<boolean> {
	try {
		return (await fetch(url, { signal: AbortSignal.timeout(8000) })).ok;
	} catch {
		return false;
	}
}

async function relaySeq(host: string): Promise<string> {
	try {
		const res = await fetch(`https://bsky.network/xrpc/com.atproto.sync.getHostStatus?hostname=${host}`, { signal: AbortSignal.timeout(8000) });
		const body = (await res.json()) as { seq?: number; accountCount?: number; status?: string };
		return `seq ${body.seq}, ${body.accountCount} accounts, ${body.status}`;
	} catch {
		return 'no answer';
	}
}

async function stepRetire(plan: Plan, { fleet }: Context) {
	heading('Step retire (WIPE): end the old Dog Park\'s accounts and groups properly, while the old servers still answer at their names');
	const pdsOld = oldMachine(fleet, APPS.pds);
	const groupsOld = oldMachine(fleet, APPS.groups);
	if (fleet.loggedIn && !pdsOld) note('The old PDS machine is gone: this step has already been done, or is not needed.');
	note(`Relay now, pds.${DOMAIN}: ${await relaySeq(`pds.${DOMAIN}`)}; groups.${DOMAIN}: ${await relaySeq(`groups.${DOMAIN}`)}`);

	// Nothing old is touched until what replaces it is running.
	const ready = await answersOk(`https://${APPS.web.name}.fly.dev/healthz`);
	if (plan.execute && !ready) fail(`The new site does not answer at https://${APPS.web.name}.fly.dev/healthz. Run the postgres, bucket and web steps first; nothing was changed.`);
	if (!ready) note(`The new site does not answer at ${APPS.web.name}.fly.dev yet. A real run stops here until it does.`);

	for (const m of fleet.machines.get(OLD.web) ?? [{ id: '<machine>', state: '?', mounts: [] }]) {
		await command(
			plan,
			`Take the old site off the internet: Fly stops routing to its machine (undo: fly machine uncordon ${m.id} -a ${OLD.web}). dogpark.space answers with an error from here until the hostnames step.`,
			['fly', 'machine', 'cordon', m.id, '-a', OLD.web]
		);
	}
	for (const [app, name] of [
		[APPS.pds.name, APPS.pds.oldVolume],
		[APPS.groups.name, APPS.groups.oldVolume],
		[OLD.stdb, 'stdb_data']
	] as const) {
		const vol = (fleet.volumes.get(app) ?? []).find((v) => v.name === name);
		await command(plan, `A last snapshot of ${app}'s ${name} (kept 30 days; the way back for the data, not for retired identities).`, ['fly', 'volumes', 'snapshots', 'create', vol?.id ?? `<${name} volume id>`, '-a', app], {
			skip: fleet.loggedIn && !vol && `${app} has no ${name}`
		});
	}
	await command(
		plan,
		`Keep the old group host's keys (its PLC rotation key can still tombstone an old group) in ${OLD_GROUP_KEYS_FILE}, git-ignored. Copy it to your password manager.`,
		['fly', 'ssh', 'sftp', 'get', '/data/host-secrets.json', OLD_GROUP_KEYS_FILE, '-a', APPS.groups.name],
		{ skip: (existsSync(join(ROOT, OLD_GROUP_KEYS_FILE)) && 'already kept') || (fleet.loggedIn && !groupsOld && 'the old group host is gone') }
	);
	await command(plan, 'Remove any copy of retire.mjs an earlier run left in the old PDS machine (sftp put never overwrites).', ['fly', 'ssh', 'console', '-a', APPS.pds.name, '-C', 'rm -f /tmp/retire.mjs'], { skip: fleet.loggedIn && !pdsOld && 'the old PDS is gone' });
	await command(plan, 'Copy retire.mjs into the old PDS machine (its image predates the file; /tmp empties on restart).', ['fly', 'ssh', 'sftp', 'put', 'infra/pds/retire.mjs', '/tmp/retire.mjs', '-a', APPS.pds.name], { skip: fleet.loggedIn && !pdsOld && 'the old PDS is gone' });
	await command(plan, 'List every account on the old PDS and where its DID points (read-only).', ['fly', 'ssh', 'console', '-a', APPS.pds.name, '-C', 'node /tmp/retire.mjs list'], { skip: fleet.loggedIn && !pdsOld && 'the old PDS is gone' });

	const listed = await listedRepos('groups');
	if (listed === null && groupsOld && plan.execute) fail(`The old group host did not say which groups it has, so they cannot be ended. Nothing was deleted. Check https://groups.${DOMAIN}/xrpc/_health, then run this step again.`);
	const groups = listed ?? [];
	pauseUntil(
		plan,
		'end them',
		'LAST LOOK. Everything after this is for good. Check:',
		[
			'1. The account list above is the old Dog Park\'s, and everyone on it has been told.',
			`2. Groups the old host still lists: ${listed === null ? 'it did not answer' : groups.length ? groups.join(', ') : 'none'}. A manager can still end one the proper way: atgrp group delete <group>`,
			`3. The three snapshots are there: fly volumes snapshots list <volume id> (one can take a few minutes to finish).`,
			`4. ${OLD_GROUP_KEYS_FILE} and infra/.secrets.old.env are in your password manager.`
		],
		`Every old account and group is still there. To bring the old site back: fly machine uncordon ${fleet.machines.get(OLD.web)?.[0]?.id ?? '<machine>'} -a ${OLD.web}.`
	);
	if (groups.length) {
		// The rotation key goes to the old PDS machine only for this one command, then is removed.
		await command(plan, "Put the old group host's keys into the old PDS machine for a moment (it has the PLC library).", ['fly', 'ssh', 'sftp', 'put', OLD_GROUP_KEYS_FILE, '/tmp/groups-keys.json', '--mode', '0600', '-a', APPS.pds.name], {
			skip: fleet.loggedIn && !pdsOld && 'the old PDS is gone'
		});
		await command(
			plan,
			"Tombstone in the PLC directory every old group nobody deleted (each still names groups.dogpark.space and lists the old host's key). Their repos stay on the old volume.",
			['fly', 'ssh', 'console', '-a', APPS.pds.name, '-C', `sh -c 'node /tmp/retire.mjs tombstone --key-file /tmp/groups-keys.json --endpoint https://groups.${DOMAIN} ${groups.join(' ')} --yes; rm -f /tmp/groups-keys.json'`],
			{ skip: fleet.loggedIn && !pdsOld && 'the old PDS is gone', destroys: 'the old groups\' identities, for good' }
		);
	}
	await command(
		plan,
		'POINT OF NO RETURN. End every account on the old PDS: delete it (relays are told on the firehose), then tombstone its DID with the old rotation key. Accounts whose DID already points elsewhere (moved away) are left alone.',
		['fly', 'ssh', 'console', '-a', APPS.pds.name, '-C', 'node /tmp/retire.mjs delete --all --tombstone --yes'],
		{ skip: fleet.loggedIn && !pdsOld && 'the old PDS is gone', destroys: 'every old account and its identity, for good; a snapshot brings back data, not identities' }
	);
	manual(plan, 'Wait until the relay has read the deletions (its seq rises by about two per account), then go on:', [
		`curl -s 'https://bsky.network/xrpc/com.atproto.sync.getHostStatus?hostname=pds.${DOMAIN}'`
	]);
}

async function stepChangeover(plan: Plan, { fleet }: Context) {
	heading('Step changeover (WIPE): free the names, and the reused apps, for the new servers');
	// An account whose server is gone cannot be ended properly, so the old PDS must be empty first.
	if (fleet.loggedIn && oldMachine(fleet, APPS.pds)) {
		const left = await listedRepos('pds');
		const problem = left === null ? 'The old PDS does not answer, so it cannot be checked' : left.length ? `The old PDS still has ${left.length} accounts` : null;
		if (problem && plan.execute) fail(`${problem}. Run the retire step first; nothing was changed.`);
		if (problem) note(`${problem}. A real run stops here until the retire step is done.`);
	}
	for (const [app, hosts] of Object.entries(OLD.certs)) {
		for (const host of hosts) {
			await command(plan, `Take the certificate for ${host} off ${app}, so dogpark-web can have it.`, ['fly', 'certs', 'remove', host, '-a', app, '--yes'], {
				skip: fleet.loggedIn && !fleet.certs.get(app)?.has(host) && `${app} does not have it`,
				destroys: `${host}'s certificate on ${app}`
			});
		}
	}
	for (const app of [APPS.pds, APPS.groups]) {
		const old = oldMachine(fleet, app);
		await command(
			plan,
			`Destroy ${app.name}'s old machine. Its volume ${app.oldVolume} stays, detached, until the cleanup step. Its secrets are replaced in the ${app === APPS.pds ? 'pds' : 'groups'} step.`,
			['fly', 'machine', 'destroy', old?.id ?? '<old machine id>', '-a', app.name, '--force'],
			{ skip: fleet.loggedIn && !old && 'no machine runs on the old volume', destroys: `the old ${app === APPS.pds ? 'PDS' : 'group host'} (the volume and snapshots stay)` }
		);
	}
	for (const m of fleet.machines.get(OLD.stdb) ?? [{ id: '<machine>', state: '?', mounts: [] }]) {
		await command(plan, 'Stop the old SpacetimeDB machine (destroyed with its app in the cleanup step).', ['fly', 'machine', 'stop', m.id, '-a', OLD.stdb], { skip: m.state === 'stopped' && 'stopped' });
	}
	manual(plan, 'At Namecheap, delete the db record (A and AAAA). Then run the pds step.');
}

async function stepPds(plan: Plan, { values, fleet }: Context) {
	heading(`Step pds: dogpark-pds on ${APPS.pds.volume.name}, at pds.${DOMAIN} and *.${HANDLES} (infra/pds/README.md)`);
	const app = APPS.pds;
	guardOld(fleet, app, plan);
	const org = values.get('FLY_ORG') || '<FLY_ORG>';
	await ensureApp(plan, fleet, app.name, org);
	await ensureIps(plan, fleet, app.name);
	await ensureVolume(plan, fleet, app.name, app.volume, "The PDS's data volume");
	await importSecrets(plan, 'pds', app.name, values);
	await ensureCerts(plan, fleet, app.name, app.hostnames);
	await command(plan, 'Build infra/pds and deploy it as one machine on the new volume.', ['fly', 'deploy', app.context, '--config', relative(app.context, app.config), '--ha=false']);
	await seqFloor(plan, app.name, 'pds');
	await command(plan, 'Check it answers (read-only).', ['curl', '-fsS', app.health]);
	await command(plan, 'Ask the main relay to crawl the new PDS (harmless to repeat).', ['curl', '-fsS', '-X', 'POST', '-H', 'content-type: application/json', '-d', `{"hostname":"pds.${DOMAIN}"}`, 'https://bsky.network/xrpc/com.atproto.sync.requestCrawl'], { mayFail: true });
}

async function stepAccounts(plan: Plan, { values }: Context) {
	heading(`Step accounts: lexicons.${HANDLES} and app.${HANDLES} on dogpark-pds`);
	const base = await pdsTunnel(plan);
	for (const key of ['lexicons', 'service'] as const) {
		const spec = ACCOUNTS[key];
		const knownDid = values.get(spec.did) || undefined;
		plan.n += 1;
		const renamed = spec.createAs !== spec.handle;
		console.log(
			`\n   ${plan.n}. Make sure ${spec.handle} exists with ${spec.password} as its password${renamed ? `: created as ${spec.createAs}, then renamed by the admin (\`app\` is reserved)` : ''}. ` +
				`An account under either name that is not ${knownDid ?? 'one this script made'} stops the step.`
		);
		console.log(`      POST ${base}/xrpc/com.atproto.server.createInviteCode  (admin; the PDS needs a code for every account)`);
		console.log(`      POST ${base}/xrpc/com.atproto.server.createAccount  handle=${spec.createAs} email=${spec.email} password=… inviteCode=…`);
		if (renamed) console.log(`      POST ${base}/xrpc/com.atproto.admin.updateAccountHandle  handle=${spec.handle}   (admin)`);
		console.log(`      then: ${spec.did}=<its DID> into infra/.secrets.env`);
		if (!plan.execute) continue;
		const account: SiteAccount = { handle: spec.handle, createAs: spec.createAs, email: spec.email, password: values.get(spec.password)!, knownDid };
		try {
			const did = await ensureAccount(base, values.get('PDS_ADMIN_PASSWORD')!, account, {
				log: (line) => note(line),
				onCreated: (made) => saveSecret(spec.did, made)
			});
			saveSecret(spec.did, did);
			values.set(spec.did, did);
			ok(`${spec.handle} = ${did} (saved as ${spec.did})`);
		} catch (e) {
			fail((e as Error).message);
		}
	}
	closeTunnels();
	manual(plan, `At Namecheap, change the _lexicon TXT record to: did=${values.get('LEXICON_ACCOUNT_DID') || '<LEXICON_ACCOUNT_DID>'}`);
}

async function stepLexicons(plan: Plan, { values }: Context) {
	heading(`Step lexicons: publish lexicons/space/dogpark as lexicons.${HANDLES}`);
	await command(plan, 'Check every lexicon file (read-only).', ['bun', 'scripts/publish-lexicons.ts', '--dry-run']);
	const base = await pdsTunnel(plan);
	await command(
		plan,
		`Publish each lexicon as a com.atproto.lexicon.schema record of lexicons.${HANDLES}. Again after any change to lexicons/space/dogpark.`,
		['bun', 'scripts/publish-lexicons.ts', '--pds', base, '--identifier', `lexicons.${HANDLES}`, '--yes-publish'],
		{ env: { LEXICON_ACCOUNT_PASSWORD: values.get('LEXICON_ACCOUNT_PASSWORD') ?? '' } }
	);
	closeTunnels();
}

async function stepGroups(plan: Plan, { values, fleet }: Context) {
	heading(`Step groups: dogpark-groups on ${APPS.groups.volume.name}, at groups.${DOMAIN} and *.groups.${DOMAIN} (infra/groups/README.md)`);
	const app = APPS.groups;
	guardOld(fleet, app, plan);
	const org = values.get('FLY_ORG') || '<FLY_ORG>';
	await ensureApp(plan, fleet, app.name, org);
	await ensureIps(plan, fleet, app.name);
	await ensureVolume(plan, fleet, app.name, app.volume, "The group host's data volume: every group's repo and keys, and host-secrets.json");
	await unsetStale(plan, fleet, app.name);
	await command(plan, "Stage HOST_ADMINS (from GROUP_HOST_ADMINS): the operators.", ['fly', 'secrets', 'import', '--stage', '-a', app.name], {
		stdin: importText(['GROUP_HOST_ADMINS'], values, { GROUP_HOST_ADMINS: 'HOST_ADMINS' }),
		stdinLabel: 'GROUP_HOST_ADMINS from infra/.secrets.env, as HOST_ADMINS'
	});
	await ensureCerts(plan, fleet, app.name, app.hostnames);
	await command(plan, 'Build infra/groups and deploy it as one machine on the new volume. Never a second machine.', ['fly', 'deploy', app.context, '--config', relative(app.context, app.config), '--ha=false']);
	await seqFloor(plan, app.name, 'groups');
	await command(plan, 'Check it answers (read-only).', ['curl', '-fsS', app.health]);
	await command(plan, 'Ask the main relay to crawl the new group host.', ['curl', '-fsS', '-X', 'POST', '-H', 'content-type: application/json', '-d', `{"hostname":"groups.${DOMAIN}"}`, 'https://bsky.network/xrpc/com.atproto.sync.requestCrawl'], { mayFail: true });
	manual(plan, 'Back up the new host-secrets.json now (bun scripts/backup.ts --only groups-keys): it exists only on the volume.');
}

async function stepHostnames(plan: Plan, { fleet }: Context) {
	heading(`Step hostnames: ${APPS.web.hostnames.join(', ')} on dogpark-web, and the DNS at Namecheap`);
	await ensureCerts(plan, fleet, APPS.web.name, APPS.web.hostnames);
	const ips = (app: string, kind: 'v4' | 'v6') =>
		(fleet.ips.get(app) ?? []).filter((i) => (kind === 'v6' ? i.type === 'v6' : i.type.includes('v4'))).map((i) => i.address)[0] ?? `<${app} ${kind === 'v6' ? 'IPv6' : 'IPv4'}>`;
	const web4 = ips(APPS.web.name, 'v4');
	const web6 = ips(APPS.web.name, 'v6');
	const pds4 = ips(APPS.pds.name, 'v4');
	const pds6 = ips(APPS.pds.name, 'v6');
	manual(plan, 'At Namecheap (Advanced DNS), make the records these, then wait for `fly certs setup` above to say Ready:', [
		`A      @                       ${web4}`,
		`AAAA   @                       ${web6}`,
		`A      www                     ${web4}`,
		`AAAA   www                     ${web6}`,
		`A      *                       ${web4}`,
		`AAAA   *                       ${web6}`,
		`CNAME  _acme-challenge         <the target fly certs setup '*.${DOMAIN}' -a ${APPS.web.name} prints>`,
		`A      *.pack                  ${pds4}`,
		`AAAA   *.pack                  ${pds6}`,
		`CNAME  _acme-challenge.pack    <the target fly certs setup '*.${HANDLES}' -a ${APPS.pds.name} prints>`,
		'(pds, groups, *.groups and _acme-challenge.groups stay as they are; db is deleted)'
	]);
	for (const url of [`https://${DOMAIN}/healthz`, `https://www.${DOMAIN}/`, `https://bonfire.${DOMAIN}/`, `https://pds.${DOMAIN}/xrpc/_health`, `https://groups.${DOMAIN}/xrpc/_health`]) {
		await command(plan, `Check ${url} (read-only).`, ['curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}\\n', url], { mayFail: true });
	}
}

async function stepCleanup(plan: Plan, { fleet }: Context) {
	heading('Step cleanup (WIPE): remove what is left of the old Dog Park, once you are sure nothing more is needed from it');
	for (const app of [OLD.web, OLD.stdb]) {
		await command(plan, `Destroy the app ${app}, its machines, volumes and their snapshots.`, ['fly', 'apps', 'destroy', app, '--yes'], {
			skip: fleet.loggedIn && !fleet.apps.has(app) && 'gone',
			destroys: `${app} and everything in it`
		});
	}
	await command(plan, `Delete the old media bucket ${OLD.bucket} and every file in it.`, ['fly', 'storage', 'destroy', OLD.bucket, '--yes'], {
		skip: fleet.loggedIn && !bucketExists(fleet, OLD.bucket) && 'gone',
		destroys: `the bucket ${OLD.bucket}`
	});
	for (const app of [APPS.pds, APPS.groups]) {
		const vol = (fleet.volumes.get(app.name) ?? []).find((v) => v.name === app.oldVolume);
		await command(plan, `Destroy ${app.name}'s old, detached volume ${app.oldVolume}.`, ['fly', 'volumes', 'destroy', vol?.id ?? `<${app.oldVolume} volume id>`, '-a', app.name, '--yes'], {
			skip: (fleet.loggedIn && !vol && 'gone') || (vol?.attachedTo && `it is attached to ${vol.attachedTo}; something is wrong, stop`),
			destroys: `the old ${app.oldVolume}`
		});
	}
}

// ---------------------------------------------------------------------------------------------

const { execute, steps } = parseArgs(process.argv.slice(2));
const values = readSecrets();
// The web app writes to people whose request for an account was approved with the key the PDS already
// sends its mail with, unless the file gives it one of its own.
const smtp = values.get('PDS_EMAIL_SMTP_URL') ?? '';
if (!values.get('RESEND_API_KEY') && URL.canParse(smtp) && new URL(smtp).hostname === 'smtp.resend.com') values.set('RESEND_API_KEY', decodeURIComponent(new URL(smtp).password));
const fleet = await preflight(steps, values);

if (execute) {
	const step = steps[0]!;
	const problems = checkSecrets(step, values);
	if (!existsSync(SECRETS_FILE) || problems.length) fail(`infra/.secrets.env is not ready for the ${step} step (above).`);
	if (!fleet.loggedIn) fail('Log in first: fly auth login.');
	if (WIPE_STEPS.has(step)) {
		heading(`The ${step} step destroys things that cannot be brought back (docs/deploy.md, "Changeover").`);
		const typed = prompt(`   Type "${CONFIRM_TEXT}" to go on:`);
		if (typed?.trim() !== CONFIRM_TEXT) fail('Not confirmed. Nothing was changed.');
	}
	heading(`EXECUTING step ${step}. Commands run as they are printed.`);
} else {
	heading('DRY RUN: nothing below is run. One step at a time: bun scripts/deploy.ts --execute <step> (retire, changeover and cleanup also need --wipe)');
}

const plan: Plan = { execute, n: 0 };
const ctx: Context = { values, fleet };
const actions: Record<Step, (plan: Plan, ctx: Context) => Promise<void>> = {
	postgres: stepPostgres,
	bucket: stepBucket,
	web: stepWeb,
	retire: stepRetire,
	changeover: stepChangeover,
	pds: stepPds,
	accounts: stepAccounts,
	lexicons: stepLexicons,
	groups: stepGroups,
	hostnames: stepHostnames,
	cleanup: stepCleanup
};
for (const step of steps) await actions[step](plan, ctx);
closeTunnels();

console.log(execute ? `\nDone: ${steps[0]}.` : `\nDry run finished: ${plan.n} entries printed, nothing run. The runbook is docs/deploy.md, "Changeover".`);
