/**
 * Deploys Dog Park to Fly.io: `bun run deploy`. Run by the owner only (CLAUDE.md).
 *
 *   bun run deploy --dry-run         print every command, run none (needs no Fly login)
 *   bun run deploy                   inspect, show what will be created, ask, then do it
 *   bun run deploy --yes             no question (for a re-run you have already reviewed)
 *   bun run deploy --from <step>     resume at a step; every step is also safe to repeat
 *   bun run deploy --only <step>     run one step
 *   bun run deploy --break-clients   let the `publish` step change rows that apps read (see below)
 *
 * Steps, in the order that works (infra/README.md, "First deploy"):
 *   preflight   fly is installed and logged in; infra/.secrets.env is complete and well formed
 *   resources   the four apps, their IPs, the three volumes and the media bucket, where missing
 *   secrets     each app's secrets from infra/.secrets.env (`fly secrets import --stage`)
 *   certs       certificates for every hostname, and the DNS records to create (printed)
 *   pds         deploy dogpark-pds
 *   groups      deploy dogpark-groups
 *   accounts    the service account (app.dogpark.space) and the lexicon account on the PDS
 *   lexicons    publish /lexicons into the lexicon account's repo: the PDS reads the permission
 *               set the app asks for from there, so nobody can sign in until this has run
 *   app         deploy dogpark-app
 *   oidc        wait until https://dogpark.space serves its OIDC discovery document: SpacetimeDB
 *               verifies the publisher's token against it, so DNS must be live from here on
 *   stdb        deploy dogpark-stdb
 *   publish     publish the module over a `fly proxy` tunnel (scripts/stdb.ts publish --server)
 *   ready       wait until https://dogpark.space/healthz answers 200 (the API reached its index)
 *   dns         print the DNS records and certificate status again
 *
 * SpacetimeDB refuses a module whose tables differ in a way connected apps would notice (a new
 * column is one) unless told to go ahead, because it counts that as breaking for apps built
 * before the change. `--break-clients` is that go-ahead. It never deletes data.
 *
 * The API answers /healthz with 503 until it is connected to the `dogpark` database, and on a
 * first deploy that database cannot exist before the API does (publishing needs the API's OIDC
 * documents). So Fly's own check of the app is /livez, which answers as soon as the API serves,
 * and the `ready` step is what waits for /healthz.
 *
 * Certificates are requested before the deploys, not after: Let's Encrypt can only issue once the
 * records exist, and the publish step needs dogpark.space live, so the owner gets the records as
 * early as possible.
 *
 * Secret values are never printed and never put on a command line: they reach flyctl on stdin
 * and child scripts through their environment.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { connect } from 'node:net';

const ROOT = resolve(import.meta.dir, '..');
const SECRETS_FILE = join(ROOT, 'infra/.secrets.env');

const STEPS = ['preflight', 'resources', 'secrets', 'certs', 'pds', 'groups', 'accounts', 'lexicons', 'app', 'oidc', 'stdb', 'publish', 'ready', 'dns'] as const;
type Step = (typeof STEPS)[number];

const DOMAIN = 'dogpark.space';

interface AppSpec {
  name: string;
  /** Directory passed to `fly deploy` as the build context, relative to the repo root. */
  context: string;
  config: string;
  dockerfile?: string;
  /** 5 GB: Fly refused a larger volume on a new account. `fly volumes extend` grows one later. */
  volume?: { name: string; sizeGb: number };
  hostnames: string[];
}

const APPS: Record<'app' | 'pds' | 'groups' | 'stdb', AppSpec> = {
  app: {
    name: 'dogpark-app',
    context: '.',
    config: 'infra/app/fly.toml',
    dockerfile: 'infra/app/Dockerfile',
    hostnames: [DOMAIN, `www.${DOMAIN}`],
  },
  pds: {
    name: 'dogpark-pds',
    context: 'infra/pds',
    config: 'infra/pds/fly.toml',
    volume: { name: 'pds_data', sizeGb: 5 },
    hostnames: [`pds.${DOMAIN}`, `*.${DOMAIN}`],
  },
  groups: {
    name: 'dogpark-groups',
    context: 'infra/groups',
    config: 'infra/groups/fly.toml',
    volume: { name: 'groups_data', sizeGb: 5 },
    hostnames: [`groups.${DOMAIN}`, `*.groups.${DOMAIN}`],
  },
  stdb: {
    name: 'dogpark-stdb',
    context: 'infra/stdb',
    config: 'infra/stdb/fly.toml',
    volume: { name: 'stdb_data', sizeGb: 5 },
    hostnames: [`db.${DOMAIN}`],
  },
};

const SNAPSHOT_RETENTION_DAYS = 30;

/** Which values of infra/.secrets.env become which app's Fly secrets. */
const APP_SECRETS = {
  required: ['APP_SECRET', 'OAUTH_PRIVATE_JWK', 'OIDC_PRIVATE_JWK', 'SERVICE_ACCOUNT_PASSWORD'],
  optional: [
    'VAPID_PUBLIC_KEY',
    'VAPID_PRIVATE_KEY',
    'FCM_SERVICE_ACCOUNT',
    'APNS_KEY',
    'APNS_KEY_ID',
    'APNS_TEAM_ID',
    'APNS_PRODUCTION',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_ENDPOINT_URL_S3',
    'BUCKET_NAME',
  ],
};
const PDS_SECRETS = {
  required: ['PDS_JWT_SECRET', 'PDS_ADMIN_PASSWORD', 'PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX', 'PDS_EMAIL_SMTP_URL'],
  optional: ['PDS_HCAPTCHA_SITE_KEY', 'PDS_HCAPTCHA_SECRET_KEY', 'PDS_HCAPTCHA_TOKEN_SALT'],
};
const DEPLOY_REQUIRED = ['LEXICON_ACCOUNT_PASSWORD', 'FLY_ORG', 'FLY_REGION', 'MEDIA_BUCKET'];
const BUCKET_SECRETS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_ENDPOINT_URL_S3', 'BUCKET_NAME'];

const PDS_TUNNEL_PORT = 13000;
const STDB_TUNNEL_PORT = 13001;

// ---------------------------------------------------------------------------------------------
// Options and output

interface Options {
  dryRun: boolean;
  yes: boolean;
  breakClients: boolean;
  steps: Step[];
}

function parseArgs(argv: string[]): Options {
  let dryRun = false;
  let yes = false;
  let breakClients = false;
  let from: Step | undefined;
  let only: Step | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--yes' || arg === '-y') yes = true;
    else if (arg === '--break-clients') breakClients = true;
    else if (arg === '--from' || arg === '--only') {
      const step = argv[++i] as Step;
      if (!STEPS.includes(step)) fail(`${arg} takes one of: ${STEPS.join(', ')}`);
      if (arg === '--from') from = step;
      else only = step;
    } else if (arg === '--help' || arg === '-h') {
      console.log(readFileSync(import.meta.path, 'utf8').split('*/')[0]);
      process.exit(0);
    } else fail(`Unknown argument ${arg}. See --help.`);
  }
  const steps = only ? [only] : STEPS.slice(from ? STEPS.indexOf(from) : 0);
  // The secrets file is checked on every run, whatever step it starts at.
  if (!steps.includes('preflight')) steps.unshift('preflight');
  return { dryRun, yes, breakClients, steps };
}

function fail(message: string): never {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function heading(text: string): void {
  console.log(`\n━━ ${text}`);
}

function note(text: string): void {
  console.log(`  ${text}`);
}

function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

// ---------------------------------------------------------------------------------------------
// The secrets file

/**
 * Reads infra/.secrets.env: NAME=value lines, `#` comments, values optionally in double quotes,
 * and multi-line values between NAME=""" and a line holding only """ (as `fly secrets import`).
 */
export function readSecretsFile(path: string): Map<string, string> {
  const values = new Map<string, string>();
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) fail(`${path}:${i + 1} is not NAME=value.`);
    const [, name = '', rest = ''] = match;
    if (rest === '"""') {
      const body: string[] = [];
      for (i++; i < lines.length && lines[i] !== '"""'; i++) body.push(lines[i] ?? '');
      if (i >= lines.length) fail(`${path}: ${name} opens """ but never closes it.`);
      values.set(name, body.join('\n'));
    } else if (rest.length >= 2 && rest.startsWith('"') && rest.endsWith('"')) {
      values.set(name, rest.slice(1, -1));
    } else {
      values.set(name, rest.trim());
    }
  }
  return values;
}

function checkJwk(name: string, value: string): void {
  let jwk: Record<string, unknown>;
  try {
    jwk = JSON.parse(value) as Record<string, unknown>;
  } catch {
    fail(`${name} is not JSON. Make one with: bun run secrets:generate --only ${name}`);
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string') {
    fail(`${name} must be an ES256 (EC P-256) private JWK with "d".`);
  }
}

function validateSecrets(values: Map<string, string>): string[] {
  const missing = [...APP_SECRETS.required, ...PDS_SECRETS.required, ...DEPLOY_REQUIRED].filter((n) => !values.get(n));
  if (missing.length) fail(`infra/.secrets.env has no value for: ${missing.join(', ')}.`);
  checkJwk('OAUTH_PRIVATE_JWK', values.get('OAUTH_PRIVATE_JWK')!);
  checkJwk('OIDC_PRIVATE_JWK', values.get('OIDC_PRIVATE_JWK')!);
  if (values.get('OAUTH_PRIVATE_JWK') === values.get('OIDC_PRIVATE_JWK')) fail('OAUTH_PRIVATE_JWK and OIDC_PRIVATE_JWK must be different keys.');
  if (!/^[0-9a-f]{64}$/.test(values.get('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX')!)) {
    fail('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX must be 64 lowercase hex digits.');
  }
  if (!/^smtps?:\/\//.test(values.get('PDS_EMAIL_SMTP_URL')!)) fail('PDS_EMAIL_SMTP_URL must be an smtp:// or smtps:// URL.');
  const mode = values.get('GROUP_HOST_MODE') || 'open';
  if (mode !== 'open' && mode !== 'founders') fail('GROUP_HOST_MODE must be `open` or `founders`.');
  const bucketGiven = BUCKET_SECRETS.filter((n) => values.get(n));
  if (bucketGiven.length && bucketGiven.length !== BUCKET_SECRETS.length) {
    fail(`Give all four of ${BUCKET_SECRETS.join(', ')} or none (fly storage create sets them).`);
  }
  for (const spec of Object.values(APPS)) {
    const toml = Bun.TOML.parse(readFileSync(join(ROOT, spec.config), 'utf8')) as { app?: string; primary_region?: string };
    if (toml.app !== spec.name) fail(`${spec.config} names app ${toml.app}, expected ${spec.name}.`);
    if (toml.primary_region !== values.get('FLY_REGION')) {
      fail(`${spec.config} has primary_region ${toml.primary_region}, but FLY_REGION is ${values.get('FLY_REGION')}.`);
    }
  }
  const warnings: string[] = [];
  if (!values.get('GROUP_HOST_ADMINS')) warnings.push('GROUP_HOST_ADMINS is empty: nobody can read the group host’s logs or add founders by hand.');
  if (!values.get('VAPID_PUBLIC_KEY')) warnings.push('VAPID keys are empty: web push is off.');
  const siteAdmins = (values.get('SITE_ADMIN_DIDS') ?? '').split(',').map((d) => d.trim()).filter(Boolean);
  for (const did of siteAdmins) if (!/^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(did)) fail(`SITE_ADMIN_DIDS has an item that is not a DID: "${did}".`);
  if (!siteAdmins.length) warnings.push('SITE_ADMIN_DIDS is empty: sign-up needs an invite code and nobody can issue one in the app.');
  return warnings;
}

/** The Fly secrets each app gets. Names only are ever printed. */
export function secretsFor(app: keyof typeof APPS, values: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  const take = (names: string[]) => names.forEach((n) => values.get(n) && out.set(n, values.get(n)!));
  if (app === 'app') {
    take([...APP_SECRETS.required, ...APP_SECRETS.optional]);
    // The PDS's own admin password, which the app uses only to issue invite codes (sign-up on the
    // PDS requires one). SITE_ADMIN_DIDS is not secret but per deployment, like GROUP_HOST_ADMINS.
    take(['PDS_ADMIN_PASSWORD', 'SITE_ADMIN_DIDS']);
  }
  if (app === 'pds') take([...PDS_SECRETS.required, ...PDS_SECRETS.optional]);
  if (app === 'groups') {
    // Not secret, but per deployment; secrets outlive deploys and win over fly.toml [env].
    if (values.get('GROUP_HOST_ADMINS')) out.set('HOST_ADMINS', values.get('GROUP_HOST_ADMINS')!);
    out.set('INVITE_REQUIRED', (values.get('GROUP_HOST_MODE') || 'open') === 'founders' ? 'true' : 'false');
  }
  return out;
}

/**
 * `fly secrets import` input. Every value is wrapped in triple quotes, which flyctl takes
 * literally (JSON keeps its own quotes; a multi-line value runs from after the opening """ to
 * before the closing one). flyctl also treats an unquoted `#` as a comment, so the result is
 * checked against a port of flyctl's parser and refused if any value would not survive it.
 */
export function importFormat(secrets: Map<string, string>): string {
  const text = [...secrets].map(([name, value]) => `${name}="""${value}"""`).join('\n') + '\n';
  const parsed = parseFlySecrets(text);
  for (const [name, value] of secrets) {
    if (parsed.get(name) !== value) {
      throw new Error(`The value of ${name} cannot be passed through fly secrets import unchanged (a "#" after quotes, or a line ending in """). Change it.`);
    }
  }
  return text;
}

/** A port of flyctl's internal/command/secrets/parser.go (parseSecrets, cutQuotedComment). */
export function parseFlySecrets(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let multiline: { key: string; value: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (multiline) {
      if (line.endsWith('"""')) {
        out.set(multiline.key, multiline.value + line.slice(0, -3));
        multiline = null;
      } else multiline.value += `${line}\n`;
      continue;
    }
    if (line.startsWith('#') || line.trim() === '') continue;
    const eq = line.indexOf('=');
    if (eq < 0) throw new Error('not NAME=VALUE');
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).replace(/^[ \t]+/, '');
    const quoted = cutQuotedComment(value);
    if (quoted !== null) value = quoted;
    else {
      const hash = value.indexOf('#');
      if (hash >= 0) {
        const before = value.slice(0, hash);
        if ((before.match(/"/g) ?? []).length % 2 === 0) value = before.replace(/[ \t]+$/, '');
      }
    }
    if (value.startsWith('"""') && value.endsWith('"""') && value.length >= 6) out.set(key, value.slice(3, -3));
    else if (value.startsWith('"""')) multiline = { key, value: `${value.slice(3)}\n` };
    else if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      out.set(key, value.slice(1, -1));
    } else out.set(key, value);
  }
  if (multiline) throw new Error(`${multiline.key} never closes """`);
  return out;
}

function cutQuotedComment(value: string): string | null {
  if (value.length < 2 || (value[0] !== '"' && value[0] !== "'")) return null;
  const end = value.indexOf(value[0], 1);
  if (end < 0) return null;
  const rest = value.slice(end + 1).replace(/^[ \t]+/, '');
  if (rest !== '' && !rest.startsWith('#')) return null;
  return value.slice(0, end + 1);
}

// ---------------------------------------------------------------------------------------------
// Running commands

interface RunOptions {
  /** Return stdout instead of streaming it. */
  capture?: boolean;
  /** Text for stdin; describe it in `stdinLabel`, never print it. */
  stdin?: string;
  stdinLabel?: string;
  /** Extra environment (secrets for child scripts); names are printed, values are not. */
  env?: Record<string, string>;
  /** Do not stop the deploy on a non-zero exit. */
  allowFailure?: boolean;
  /** Swallow stdout and stderr entirely (the command prints secrets). */
  silent?: boolean;
}

class Runner {
  constructor(readonly dryRun: boolean) {}

  describe(cmd: string[], opts: RunOptions = {}, condition?: string): string {
    let text = `$ ${cmd.map(shellQuote).join(' ')}`;
    if (opts.env) text = `$ ${Object.keys(opts.env).map((k) => `${k}=…`).join(' ')} ${text.slice(2)}`;
    if (opts.stdinLabel) text += `  < ${opts.stdinLabel}`;
    if (condition) text += `    # only if ${condition}`;
    return text;
  }

  /** In a dry run, prints the command; otherwise runs it. */
  async run(cmd: string[], opts: RunOptions = {}, condition?: string): Promise<{ code: number; stdout: string }> {
    console.log(`  ${this.describe(cmd, opts, condition)}`);
    if (this.dryRun) return { code: 0, stdout: '' };
    return execute(cmd, opts);
  }

  /** A read-only query. Skipped in a dry run (the answer is then unknown). */
  async query(cmd: string[]): Promise<string | null> {
    if (this.dryRun) return null;
    const result = await execute(cmd, { capture: true, allowFailure: true });
    return result.code === 0 ? result.stdout : null;
  }

  async json<T>(cmd: string[]): Promise<T | null> {
    const out = await this.query(cmd);
    if (out === null) return null;
    try {
      return JSON.parse(out) as T;
    } catch {
      return null;
    }
  }
}

async function execute(cmd: string[], opts: RunOptions = {}): Promise<{ code: number; stdout: string }> {
  const proc = Bun.spawn(cmd, {
    cwd: ROOT,
    env: { ...process.env, ...opts.env },
    stdin: opts.stdin !== undefined ? new Blob([opts.stdin]) : 'inherit',
    stdout: opts.capture || opts.silent ? 'pipe' : 'inherit',
    stderr: opts.silent ? 'pipe' : 'inherit',
  });
  const stdout = opts.capture || opts.silent ? await new Response(proc.stdout).text() : '';
  if (opts.silent) await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0 && !opts.allowFailure) fail(`Command failed (exit ${code}): ${cmd[0]} ${cmd[1] ?? ''} ${cmd[2] ?? ''}`);
  return { code, stdout };
}

/** Field of a flyctl JSON object, whichever casing this flyctl version uses. */
function field(obj: unknown, ...names: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const record = obj as Record<string, unknown>;
  for (const name of names) if (record[name] !== undefined) return record[name];
  return undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// ---------------------------------------------------------------------------------------------
// Background tunnels (`fly proxy`)

const tunnels: Array<ReturnType<typeof Bun.spawn>> = [];

function closeTunnels(): void {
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

async function openTunnel(runner: Runner, app: string, localPort: number, remotePort: number, healthPath: string): Promise<string> {
  const cmd = ['fly', 'proxy', `${localPort}:${remotePort}`, '-a', app, '--quiet'];
  console.log(`  ${runner.describe(cmd)}    # in the background, closed when this step ends`);
  const base = `http://127.0.0.1:${localPort}`;
  if (runner.dryRun) return base;
  if (await portOpen(localPort)) fail(`Port ${localPort} is already in use on this machine; free it and resume.`);
  tunnels.push(Bun.spawn(cmd, { cwd: ROOT, stdout: 'ignore', stderr: 'inherit' }));
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(base + healthPath, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return base;
    } catch {
      // Not up yet.
    }
    await Bun.sleep(1000);
  }
  fail(`No answer from ${app} through fly proxy on ${base}${healthPath} after a minute.`);
}

// ---------------------------------------------------------------------------------------------
// Steps

interface Context {
  runner: Runner;
  options: Options;
  values: Map<string, string>;
}

async function preflight(ctx: Context): Promise<void> {
  heading('preflight');
  const { runner } = ctx;
  if (!ctx.options.dryRun) {
    if (!Bun.which('fly')) fail('flyctl is not installed: https://fly.io/docs/flyctl/install/');
    const who = await runner.query(['fly', 'auth', 'whoami']);
    if (!who) fail('Not logged in to Fly. Run `fly auth login`, then resume.');
    note(`Fly account: ${who.trim()}`);
  } else {
    await runner.run(['fly', 'auth', 'whoami']);
  }
  note(`Secrets file: ${SECRETS_FILE}`);
  for (const w of validateSecrets(ctx.values)) note(`! ${w}`);
  note('infra/.secrets.env is complete and well formed.');
}

async function resources(ctx: Context): Promise<void> {
  heading('resources: apps, IPs, volumes, bucket');
  const { runner, values } = ctx;
  const org = values.get('FLY_ORG')!;
  const region = values.get('FLY_REGION')!;

  const appList = await runner.json<unknown[]>(['fly', 'apps', 'list', '--json']);
  const existingApps = new Set(asArray(appList).map((a) => String(field(a, 'Name', 'name'))));

  // Inspect everything first, so the question below lists exactly what will be created.
  const plan: Array<{ cmd: string[]; condition: string; silent?: boolean }> = [];
  for (const spec of Object.values(APPS)) {
    if (ctx.options.dryRun || !existingApps.has(spec.name)) {
      plan.push({ cmd: ['fly', 'apps', 'create', spec.name, '--org', org], condition: `app ${spec.name} does not exist` });
    }
  }
  for (const spec of Object.values(APPS)) {
    const ips = existingApps.has(spec.name) ? await runner.json<unknown[]>(['fly', 'ips', 'list', '-a', spec.name, '--json']) : [];
    const addresses = asArray(ips).map((ip) => String(field(ip, 'Address', 'address')));
    if (ctx.options.dryRun || !addresses.some((a) => a.includes(':'))) {
      plan.push({ cmd: ['fly', 'ips', 'allocate-v6', '-a', spec.name], condition: `${spec.name} has no IPv6 address` });
    }
    if (ctx.options.dryRun || !addresses.some((a) => !a.includes(':'))) {
      plan.push({ cmd: ['fly', 'ips', 'allocate-v4', '--shared', '-a', spec.name, '--yes'], condition: `${spec.name} has no IPv4 address` });
    }
  }
  const retentionUpdates: string[][] = [];
  for (const spec of Object.values(APPS)) {
    if (!spec.volume) continue;
    const vols = existingApps.has(spec.name) ? await runner.json<unknown[]>(['fly', 'volumes', 'list', '-a', spec.name, '--json']) : [];
    const named = asArray(vols).filter((v) => field(v, 'name', 'Name') === spec.volume!.name && field(v, 'state', 'State') !== 'destroyed');
    if (named.length > 1) {
      fail(`${spec.name} has ${named.length} volumes named ${spec.volume.name}. It must have exactly one (infra/README.md, "One machine").`);
    }
    if (ctx.options.dryRun || named.length === 0) {
      plan.push({
        cmd: [
          'fly', 'volumes', 'create', spec.volume.name,
          '-a', spec.name,
          '--region', region,
          '--size', String(spec.volume.sizeGb),
          '--snapshot-retention', String(SNAPSHOT_RETENTION_DAYS),
          '--scheduled-snapshots',
          '--yes',
        ],
        condition: `${spec.name} has no ${spec.volume.name} volume`,
      });
    }
    for (const v of named) {
      const retention = Number(field(v, 'snapshot_retention', 'SnapshotRetention'));
      if (retention !== SNAPSHOT_RETENTION_DAYS) {
        retentionUpdates.push(['fly', 'volumes', 'update', String(field(v, 'id', 'ID')), '-a', spec.name, '--snapshot-retention', String(SNAPSHOT_RETENTION_DAYS)]);
      }
    }
  }
  if (ctx.options.dryRun) {
    plan.push({
      cmd: ['fly', 'volumes', 'update', '<volume id>', '-a', '<app>', '--snapshot-retention', String(SNAPSHOT_RETENTION_DAYS)],
      condition: `an existing volume keeps snapshots for other than ${SNAPSHOT_RETENTION_DAYS} days`,
    });
  }
  for (const cmd of retentionUpdates) plan.push({ cmd, condition: 'retention differs' });

  // The bucket. `fly storage create -a` sets BUCKET_NAME, AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID
  // and AWS_SECRET_ACCESS_KEY on dogpark-app itself, and prints the keys: its output is swallowed.
  const bucket = values.get('MEDIA_BUCKET')!;
  const buckets = await runner.query(['fly', 'storage', 'list', '--org', org]);
  const bucketExists = buckets !== null && new RegExp(`(^|\\s)${bucket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`, 'm').test(buckets);
  if (ctx.options.dryRun || !bucketExists) {
    plan.push({
      cmd: ['fly', 'storage', 'create', '--name', bucket, '--app', APPS.app.name, '--org', org, '--yes'],
      condition: `bucket ${bucket} does not exist (private; its output, which holds the keys, is not shown)`,
      silent: true,
    });
  } else if (!values.get('AWS_ACCESS_KEY_ID')) {
    const secretNames = await runner.json<unknown[]>(['fly', 'secrets', 'list', '-a', APPS.app.name, '--json']);
    const names = new Set(asArray(secretNames).map((s) => String(field(s, 'Name', 'name'))));
    if (!names.has('AWS_SECRET_ACCESS_KEY')) {
      fail(
        `Bucket ${bucket} exists but dogpark-app has no bucket credentials, and Fly cannot show them again. ` +
          `Make an access key for it (fly storage dashboard ${bucket}) and put the four AWS_*/BUCKET_NAME values in infra/.secrets.env.`,
      );
    }
  }

  if (!ctx.options.dryRun && plan.length === 0) {
    note('Everything already exists.');
    return;
  }
  if (!ctx.options.dryRun) {
    console.log('\n  This will create:');
    for (const p of plan) console.log(`    ${runner.describe(p.cmd)}`);
    await confirm(ctx, 'Create these?');
  }
  for (const p of plan) await runner.run(p.cmd, { silent: p.silent }, ctx.options.dryRun ? p.condition : undefined);
}

async function confirm(ctx: Context, question: string): Promise<void> {
  if (ctx.options.yes || ctx.options.dryRun) return;
  const answer = prompt(`\n  ${question} [y/N]`);
  if (!answer || !/^y(es)?$/i.test(answer.trim())) fail('Stopped. Nothing further was changed.');
}

async function secrets(ctx: Context): Promise<void> {
  heading('secrets (staged; each app picks them up at its deploy)');
  for (const key of ['app', 'pds', 'groups'] as const) {
    const values = secretsFor(key, ctx.values);
    if (values.size === 0) continue;
    await ctx.runner.run(['fly', 'secrets', 'import', '--stage', '-a', APPS[key].name], {
      stdin: importFormat(values),
      stdinLabel: `(${[...values.keys()].join(', ')})`,
    });
  }
}

async function certs(ctx: Context): Promise<void> {
  heading('certificates');
  for (const spec of Object.values(APPS)) {
    const list = await ctx.runner.json<unknown[]>(['fly', 'certs', 'list', '-a', spec.name, '--json']);
    const have = new Set(asArray(list).map((c) => String(field(c, 'Hostname', 'hostname'))));
    for (const host of spec.hostnames) {
      if (ctx.options.dryRun || !have.has(host)) {
        await ctx.runner.run(['fly', 'certs', 'add', host, '-a', spec.name], {}, ctx.options.dryRun ? `${spec.name} has no certificate for ${host}` : undefined);
      }
    }
  }
  await printDns(ctx);
}

/** Every `*.flydns.net` name in a flyctl JSON answer: the ACME DNS-01 challenge targets. */
function flydnsTargets(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    for (const m of value.matchAll(/[a-z0-9.-]+\.flydns\.net/gi)) out.add(m[0].replace(/\.$/, ''));
  } else if (Array.isArray(value)) value.forEach((v) => flydnsTargets(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => flydnsTargets(v, out));
  return out;
}

async function printDns(ctx: Context): Promise<void> {
  heading('DNS records to create at the dogpark.space DNS provider');
  const rows: [name: string, type: string, value: string, purpose: string][] = [];
  const notes: string[] = [];
  for (const spec of Object.values(APPS)) {
    const ips = asArray(await ctx.runner.json<unknown[]>(['fly', 'ips', 'list', '-a', spec.name, '--json'])).map((ip) =>
      String(field(ip, 'Address', 'address')),
    );
    const v4 = ips.find((a) => !a.includes(':')) ?? `<IPv4 of ${spec.name}: fly ips list -a ${spec.name}>`;
    const v6 = ips.find((a) => a.includes(':')) ?? `<IPv6 of ${spec.name}: fly ips list -a ${spec.name}>`;
    for (const host of spec.hostnames) {
      rows.push([host, 'A', v4, spec.name]);
      rows.push([host, 'AAAA', v6, spec.name]);
      if (host.startsWith('*.')) {
        const base = host.slice(2);
        const setup = await ctx.runner.json<unknown>(['fly', 'certs', 'setup', host, '-a', spec.name, '--json']);
        const [target] = [...flydnsTargets(setup)];
        rows.push([`_acme-challenge.${base}`, 'CNAME', target ?? `<shown by: fly certs setup '${host}' -a ${spec.name}>`, `${spec.name} (wildcard certificate)`]);
      }
    }
  }
  rows.push([`_lexicon.${DOMAIN}`, 'TXT', 'did=<DID of lexicons.dogpark.space, printed by the accounts step>', 'lexicon resolution']);
  notes.push('The names pds., groups., db. and www. are explicit records, so they win over the *.dogpark.space wildcard.');
  notes.push('*.dogpark.space is account handles (alice.dogpark.space) on the PDS; *.groups.dogpark.space is group handles.');
  notes.push('Do not proxy these through a CDN (no Cloudflare orange cloud): Fly terminates TLS and needs the AAAA records to validate.');
  notes.push('Check progress with: fly certs check <hostname> -a <app>');
  const width = (column: 0 | 1 | 2) => Math.max(...rows.map((r) => r[column].length), 4);
  const widths = [width(0), width(1), width(2)] as const;
  console.log(`  ${'NAME'.padEnd(widths[0])}  ${'TYPE'.padEnd(widths[1])}  ${'VALUE'.padEnd(widths[2])}  FOR`);
  for (const r of rows) console.log(`  ${r[0].padEnd(widths[0])}  ${r[1].padEnd(widths[1])}  ${r[2].padEnd(widths[2])}  ${r[3]}`);
  for (const n of notes) note(`· ${n}`);
}

async function appHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`https://${DOMAIN}/healthz`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function deploy(ctx: Context, key: keyof typeof APPS): Promise<void> {
  const spec = APPS[key];
  heading(`deploy ${spec.name}`);
  // Absolute paths: flyctl reads --config and --dockerfile relative to the directory it is given
  // to build from, not the one it was started in.
  const cmd = ['fly', 'deploy', join(ROOT, spec.context), '--config', join(ROOT, spec.config)];
  if (spec.dockerfile) cmd.push('--dockerfile', join(ROOT, spec.dockerfile));
  // --ha=false: never a standby machine. Each of these apps runs exactly one (see its fly.toml).
  cmd.push('--ha=false', '--yes', '--wait-timeout', '10m');
  await ctx.runner.run(cmd);
}

async function waitForReady(ctx: Context): Promise<void> {
  heading(`dogpark-app connected to its index`);
  if (ctx.options.dryRun) {
    note(`GET https://${DOMAIN}/healthz    # waits up to 3 minutes for 200`);
    return;
  }
  for (let i = 0; i < 36; i++) {
    if (await appHealthy()) {
      note(`https://${DOMAIN}/healthz answers 200.`);
      return;
    }
    await Bun.sleep(5000);
  }
  fail(`https://${DOMAIN}/healthz is still not 200. See fly logs -a ${APPS.app.name} ("index not reachable") and infra/README.md, "When something is down". Resume with: bun run deploy --from ready`);
}

interface XrpcResult {
  status: number;
  body: Record<string, unknown>;
}

async function xrpc(base: string, method: 'GET' | 'POST', nsid: string, opts: { params?: Record<string, string>; body?: unknown; auth?: string } = {}): Promise<XrpcResult> {
  const url = new URL(`/xrpc/${nsid}`, base);
  for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.auth ? { authorization: opts.auth } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { message: text.slice(0, 200) };
  }
  return { status: res.status, body };
}

async function resolveLocalHandle(base: string, handle: string): Promise<string | null> {
  const res = await xrpc(base, 'GET', 'com.atproto.identity.resolveHandle', { params: { handle } });
  return res.status === 200 && typeof res.body.did === 'string' ? res.body.did : null;
}

/**
 * Makes sure `handle` exists on the PDS with `password`, and answers its DID. Idempotent.
 *
 * A handle on the PDS's reserved list (`app` is on it) cannot be taken by createAccount, even by
 * the admin; com.atproto.admin.updateAccountHandle may set it. So such an account is created under
 * `createAs` first and renamed. `createAs` is fixed, so a run stopped between the two finds it.
 */
export async function ensureAccount(
  base: string,
  adminPassword: string,
  account: { handle: string; createAs: string; email: string; password: string },
  log: (line: string) => void = note,
): Promise<string> {
  const admin = `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}`;
  let did = await resolveLocalHandle(base, account.handle);
  if (did) {
    log(`${account.handle} exists: ${did}`);
  } else {
    did = account.createAs !== account.handle ? await resolveLocalHandle(base, account.createAs) : null;
    if (did) {
      log(`${account.createAs} exists from an earlier run: ${did}`);
    } else {
      // The PDS requires an invite code to sign up (infra/pds/fly.toml); the admin mints a one-use one.
      const invite = await xrpc(base, 'POST', 'com.atproto.server.createInviteCode', { auth: admin, body: { useCount: 1 } });
      if (invite.status !== 200) throw new Error(`createInviteCode: ${invite.status} ${String(invite.body.message ?? invite.body.error ?? '')}`);
      const created = await xrpc(base, 'POST', 'com.atproto.server.createAccount', {
        body: { handle: account.createAs, email: account.email, password: account.password, inviteCode: invite.body.code },
      });
      if (created.status !== 200 || typeof created.body.did !== 'string') {
        throw new Error(`createAccount ${account.createAs}: ${created.status} ${String(created.body.error ?? '')} ${String(created.body.message ?? '')}`);
      }
      did = created.body.did;
      log(`created ${account.createAs}: ${did}`);
    }
    if (account.createAs !== account.handle) {
      const renamed = await xrpc(base, 'POST', 'com.atproto.admin.updateAccountHandle', { auth: admin, body: { did, handle: account.handle } });
      if (renamed.status !== 200) throw new Error(`updateAccountHandle ${account.handle}: ${renamed.status} ${String(renamed.body.message ?? '')}`);
      log(`renamed to ${account.handle}`);
    }
  }
  // The password in infra/.secrets.env is the truth: if signing in with it fails, set it.
  const session = await xrpc(base, 'POST', 'com.atproto.server.createSession', { body: { identifier: account.handle, password: account.password } });
  if (session.status !== 200) {
    const reset = await xrpc(base, 'POST', 'com.atproto.admin.updateAccountPassword', { auth: admin, body: { did, password: account.password } });
    if (reset.status !== 200) throw new Error(`updateAccountPassword ${account.handle}: ${reset.status}`);
    log(`password of ${account.handle} set from infra/.secrets.env`);
  }
  return did;
}

async function accounts(ctx: Context): Promise<void> {
  heading('accounts on the PDS');
  const { runner, values } = ctx;
  const base = await openTunnel(runner, APPS.pds.name, PDS_TUNNEL_PORT, 3000, '/xrpc/_health');
  const emailDomain = values.get('ACCOUNT_EMAIL_DOMAIN') || DOMAIN;
  const wanted = [
    { handle: `app.${DOMAIN}`, createAs: `dogpark-svc.${DOMAIN}`, email: `app@${emailDomain}`, password: values.get('SERVICE_ACCOUNT_PASSWORD')! },
    { handle: `lexicons.${DOMAIN}`, createAs: `lexicons.${DOMAIN}`, email: `lexicons@${emailDomain}`, password: values.get('LEXICON_ACCOUNT_PASSWORD')! },
  ];
  if (ctx.options.dryRun) {
    for (const a of wanted) {
      note(`POST ${base}/xrpc/com.atproto.server.createAccount  handle=${a.createAs} email=${a.email} password=…    # only if ${a.handle} does not resolve`);
      if (a.createAs !== a.handle) note(`POST ${base}/xrpc/com.atproto.admin.updateAccountHandle  handle=${a.handle} (admin)    # \`app\` is a reserved handle`);
    }
    return;
  }
  const dids: string[] = [];
  for (const a of wanted) dids.push(await ensureAccount(base, values.get('PDS_ADMIN_PASSWORD')!, a));
  closeTunnels();
  note('');
  note(`Service account: app.${DOMAIN} = ${dids[0]}`);
  note(`Lexicon account: lexicons.${DOMAIN} = ${dids[1]}`);
  note(`DNS: _lexicon.${DOMAIN} TXT "did=${dids[1]}"`);
  note('The next step publishes the lexicons into that account; the DNS record is what lets a PDS find them.');
}

/**
 * Publishes /lexicons as records of lexicons.dogpark.space. Signing in depends on it: the app
 * asks for `include:space.dogpark.authFull`, and the PDS answers "Unable to resolve Lexicon
 * schema" until it finds that record through the `_lexicon` DNS record.
 */
async function lexicons(ctx: Context): Promise<void> {
  heading('publish the lexicons');
  const base = await openTunnel(ctx.runner, APPS.pds.name, PDS_TUNNEL_PORT, 3000, '/xrpc/_health');
  await ctx.runner.run(['bun', 'run', 'scripts/publish-lexicons.ts', '--pds', base, '--identifier', `lexicons.${DOMAIN}`, '--yes-publish'], {
    env: { LEXICON_ACCOUNT_PASSWORD: ctx.values.get('LEXICON_ACCOUNT_PASSWORD')! },
  });
  closeTunnels();
  note(`Sign-in also needs the DNS record: _lexicon.${DOMAIN} TXT "did=<the lexicon account's DID, printed above>"`);
}

async function waitForOidc(ctx: Context): Promise<void> {
  heading('OIDC issuer reachable at https://dogpark.space');
  const url = `https://${DOMAIN}/.well-known/openid-configuration`;
  if (ctx.options.dryRun) {
    note(`GET ${url}    # waits up to 5 minutes for {"issuer":"https://${DOMAIN}"}`);
    return;
  }
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const doc = (await res.json()) as { issuer?: string };
      if (res.ok && doc.issuer === `https://${DOMAIN}`) {
        note(`${url} answers with issuer https://${DOMAIN}.`);
        return;
      }
    } catch {
      // DNS or the certificate not ready yet.
    }
    await Bun.sleep(10_000);
  }
  fail(
    `${url} is not answering yet. SpacetimeDB must fetch it to accept the publisher's token, so the ` +
      `DNS records above must exist and the certificate be issued (fly certs check ${DOMAIN} -a ${APPS.app.name}). ` +
      'Then resume: bun run deploy --from oidc',
  );
}

async function publish(ctx: Context): Promise<void> {
  heading('publish the SpacetimeDB module');
  const script = join(ROOT, 'scripts/stdb.ts');
  if (!ctx.options.dryRun && !existsSync(script)) fail('scripts/stdb.ts does not exist yet.');
  const base = await openTunnel(ctx.runner, APPS.stdb.name, STDB_TUNNEL_PORT, 3000, '/v1/ping');
  // scripts/stdb.ts mints the publisher token itself as the API's service identity
  // (sub = service:dogpark-api, iss = OIDC_ISSUER), signed with OIDC_PRIVATE_JWK.
  await ctx.runner.run(['bun', 'run', 'scripts/stdb.ts', 'publish', '--server', base, ...(ctx.options.breakClients ? ['--break-clients'] : [])], {
    env: {
      OIDC_PRIVATE_JWK: ctx.values.get('OIDC_PRIVATE_JWK')!,
      OIDC_ISSUER: `https://${DOMAIN}`,
      PUBLIC_URL: `https://${DOMAIN}`,
      STDB_DATABASE: 'dogpark',
      NODE_ENV: 'production',
    },
  });
  closeTunnels();
}

async function finalDns(ctx: Context): Promise<void> {
  await printDns(ctx);
  heading('certificate status');
  for (const spec of Object.values(APPS)) {
    for (const host of spec.hostnames) await ctx.runner.run(['fly', 'certs', 'check', host, '-a', spec.name], { allowFailure: true });
  }
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const runner = new Runner(options.dryRun);
  let values: Map<string, string>;
  if (existsSync(SECRETS_FILE)) {
    values = readSecretsFile(SECRETS_FILE);
  } else if (options.dryRun) {
    console.log(`(dry run: ${SECRETS_FILE} does not exist, so placeholder values are used; make it with bun run secrets:generate > infra/.secrets.env)`);
    values = placeholderValues();
  } else {
    fail(`${SECRETS_FILE} does not exist. Make it with: bun run secrets:generate > infra/.secrets.env, then fill in the blanks.`);
  }
  if (options.dryRun) console.log('DRY RUN: nothing below is executed. Commands marked "only if" depend on what already exists.');

  const ctx: Context = { runner, options, values };
  const actions: Record<Step, () => Promise<void>> = {
    preflight: () => preflight(ctx),
    resources: () => resources(ctx),
    secrets: () => secrets(ctx),
    certs: () => certs(ctx),
    pds: () => deploy(ctx, 'pds'),
    groups: () => deploy(ctx, 'groups'),
    accounts: () => accounts(ctx),
    lexicons: () => lexicons(ctx),
    app: () => deploy(ctx, 'app'),
    oidc: () => waitForOidc(ctx),
    stdb: () => deploy(ctx, 'stdb'),
    publish: () => publish(ctx),
    ready: () => waitForReady(ctx),
    dns: () => finalDns(ctx),
  };
  if (!options.dryRun && !options.steps.includes('resources')) {
    await confirm(ctx, `Run ${options.steps.join(', ')} against Fly org ${values.get('FLY_ORG')}?`);
  }
  for (const step of options.steps) {
    try {
      await actions[step]();
    } catch (err) {
      closeTunnels();
      const next = STEPS.indexOf(step);
      fail(`${step} failed: ${(err as Error).message}\n  Resume with: bun run deploy --from ${STEPS[next]}`);
    }
  }
  heading(options.dryRun ? 'dry run complete' : 'done');
  if (!options.dryRun) note('Remaining manual steps are listed in infra/README.md, "After the first deploy".');
}

/** Shapes that pass validation, for a dry run without a secrets file. Never deployed. */
function placeholderValues(): Map<string, string> {
  const jwk = (x: string) => JSON.stringify({ kty: 'EC', crv: 'P-256', x, y: x, d: x });
  return new Map([
    ['APP_SECRET', 'placeholder'],
    ['OAUTH_PRIVATE_JWK', jwk('a')],
    ['OIDC_PRIVATE_JWK', jwk('b')],
    ['SERVICE_ACCOUNT_PASSWORD', 'placeholder'],
    ['VAPID_PUBLIC_KEY', 'placeholder'],
    ['VAPID_PRIVATE_KEY', 'placeholder'],
    ['PDS_JWT_SECRET', 'placeholder'],
    ['PDS_ADMIN_PASSWORD', 'placeholder'],
    ['PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX', '0'.repeat(63) + '1'],
    ['PDS_EMAIL_SMTP_URL', 'smtps://user:pass@smtp.example.com:465/'],
    ['LEXICON_ACCOUNT_PASSWORD', 'placeholder'],
    ['GROUP_HOST_ADMINS', 'did:plc:placeholder'],
    ['SITE_ADMIN_DIDS', 'did:plc:placeholder'],
    ['GROUP_HOST_MODE', 'open'],
    ['FLY_ORG', 'personal'],
    ['FLY_REGION', 'iad'],
    ['MEDIA_BUCKET', 'dogpark-media'],
  ]);
}

if (import.meta.main) await main();
