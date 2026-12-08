/**
 * The local development stack in one command: `bun run dev`.
 *
 *   [stdb]     a local SpacetimeDB (`spacetime start`), data under .data/stdb   127.0.0.1:3000
 *   [publish]  publishes the module once it answers (scripts/stdb.ts publish)
 *   [api]      apps/api with hot reload and DEV_AUTH=1 (no PDS or group host)  localhost:8787
 *   [web]      the Vite dev server for apps/web                                 localhost:5173
 *
 * Ctrl-C stops everything. If any of them exits on its own, the rest are stopped too, so a
 * half-running stack never sits there looking fine.
 *
 * If something already answers as SpacetimeDB on the port (the container from
 * /docker-compose.yml, say), it is used instead of starting one. Ports can be moved with
 * STDB_PORT, PORT and WEB_PORT, its state with DEV_DATA_DIR; values in .env are respected, and
 * DEV_AUTH is always on.
 *
 * `--no-hot` starts the API without hot reload and `--no-web` leaves out the Vite server: a stack
 * that stays as it is while the code under it changes, for a phone emulator or a second Vite
 * server to lean on.
 *
 * `bun run dev --live` runs the API on the live gateway instead, against the local PLC, PDS and
 * group host of scripts/atproto-dev (start them first with its start.sh). DEV_AUTH is then off,
 * and the API listens on the port that network forwards its public address to. That address is a
 * name only the network's own servers resolve, so a browser cannot finish a sign-in there:
 * `bun run smoke --live` is what drives this mode.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
// DEV_DATA_DIR moves the stack's state (a second checkout, or a test run beside a running stack).
const DATA = process.env.DEV_DATA_DIR ? resolve(process.env.DEV_DATA_DIR) : join(ROOT, '.data');
const LIVE = process.argv.includes('--live');
/** `--no-hot` keeps the API as it started, for a stack other work leans on while the code under it is edited. */
const HOT = !process.argv.includes('--no-hot');
/** `--no-web` leaves the website's dev server out; WEB_PORT still names the origin the API will accept. */
const WEB = !process.argv.includes('--no-web');
const NETWORK = join(ROOT, 'scripts/atproto-dev/.data');

/** What the API needs to reach the local atproto network: its api.env, and the port it must listen on. */
function liveSettings(): { env: Record<string, string>; apiPort: number } {
  if (!existsSync(join(NETWORK, 'network.json'))) {
    console.error('The local atproto network is not running. Start it first: ./scripts/atproto-dev/start.sh');
    process.exit(1);
  }
  const env: Record<string, string> = {};
  for (const line of readFileSync(join(NETWORK, 'api.env'), 'utf8').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
  }
  const { apiPort } = JSON.parse(readFileSync(join(NETWORK, 'network.json'), 'utf8')) as { apiPort: number };
  return { env, apiPort };
}

const live = LIVE ? liveSettings() : null;
const STDB_PORT = Number(process.env.STDB_PORT ?? 3000);
const API_PORT = live ? live.apiPort : Number(process.env.PORT ?? 8787);
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);
const STDB_HTTP = `http://127.0.0.1:${STDB_PORT}`;
const EXPECTED_STDB = '2.17.';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const COLORS: Record<string, string> = { stdb: '35', publish: '36', api: '32', web: '34', dev: '1' };

function log(name: string, line: string): void {
  const tag = `[${name}]`.padEnd(10);
  process.stdout.write(`${useColor ? `\x1b[${COLORS[name] ?? '0'}m${tag}\x1b[0m` : tag}${line}\n`);
}

async function pipeLines(name: string, stream: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!stream) return;
  const decoder = new TextDecoder();
  let buffer = '';
  // Bun's streams are async iterable; the DOM typings for `ReadableStream` do not say so.
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      log(name, buffer.slice(0, nl).replace(/\r$/, ''));
      buffer = buffer.slice(nl + 1);
    }
  }
  if (buffer) log(name, buffer);
}

interface Child {
  name: string;
  proc: ReturnType<typeof Bun.spawn>;
}

const children: Child[] = [];
let stopping = false;

function start(name: string, cmd: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Child {
  log('dev', `${name}: ${cmd.join(' ')}`);
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...opts.env, FORCE_COLOR: useColor ? '1' : '0' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  void pipeLines(name, proc.stdout as ReadableStream<Uint8Array>);
  void pipeLines(name, proc.stderr as ReadableStream<Uint8Array>);
  const child = { name, proc };
  children.push(child);
  return child;
}

async function stopAll(code: number, reason?: string): Promise<never> {
  if (!stopping) {
    stopping = true;
    if (reason) log('dev', reason);
    log('dev', 'stopping…');
    for (const c of children) c.proc.kill('SIGTERM');
    const deadline = Bun.sleep(5000).then(() => 'timeout' as const);
    const all = Promise.all(children.map((c) => c.proc.exited)).then(() => 'done' as const);
    if ((await Promise.race([all, deadline])) === 'timeout') {
      for (const c of children) if (c.proc.exitCode === null) c.proc.kill('SIGKILL');
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => void stopAll(0));
process.on('SIGTERM', () => void stopAll(0));

/** Stop everything as soon as a long-running child exits by itself. */
function watch(child: Child): void {
  void child.proc.exited.then((code) => {
    if (!stopping) void stopAll(code || 1, `${child.name} exited (code ${code}).`);
  });
}

async function stdbAnswers(): Promise<boolean> {
  try {
    const res = await fetch(`${STDB_HTTP}/v1/ping`, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  mkdirSync(join(DATA, 'stdb/keys'), { recursive: true });
  mkdirSync(join(DATA, 'media'), { recursive: true });

  // --- SpacetimeDB --------------------------------------------------------------------------
  if (await stdbAnswers()) {
    log('dev', `SpacetimeDB already answers at ${STDB_HTTP}; using it.`);
  } else {
    if (!Bun.which('spacetime')) {
      await stopAll(1, 'The `spacetime` CLI is not installed: curl -sSf https://install.spacetimedb.com | sh (or run `docker compose up -d stdb`).');
    }
    const version = Bun.spawnSync(['spacetime', '--version']).stdout.toString();
    if (!version.includes(`tool version ${EXPECTED_STDB}`)) {
      log('dev', `warning: the module is built for SpacetimeDB ${EXPECTED_STDB}x; this CLI says: ${version.split('\n').find((l) => l.includes('version')) ?? version.trim()}`);
    }
    // Its own CLI config file, so a developer's `spacetime login` is never read or changed.
    const stdb = start('stdb', [
      'spacetime',
      '--config-path', join(DATA, 'spacetime-cli.toml'),
      'start',
      '--non-interactive',
      '--listen-addr', `127.0.0.1:${STDB_PORT}`,
      '--data-dir', join(DATA, 'stdb/data'),
      '--jwt-priv-key-path', join(DATA, 'stdb/keys/id_ecdsa'),
      '--jwt-pub-key-path', join(DATA, 'stdb/keys/id_ecdsa.pub'),
    ]);
    watch(stdb);
    for (let i = 0; !(await stdbAnswers()); i++) {
      if (i > 60) await stopAll(1, `SpacetimeDB did not answer at ${STDB_HTTP} within 30s.`);
      await Bun.sleep(500);
    }
  }

  const apiEnv: Record<string, string> = {
    NODE_ENV: process.env.NODE_ENV === 'test' ? 'test' : 'development',
    PORT: String(API_PORT),
    ...(live
      ? {
          ...live.env,
          DEV_AUTH: '0',
          // SpacetimeDB checks tokens against the issuer over the network, and cannot resolve the
          // public address the atproto servers use for the API. Loopback serves the same documents.
          OIDC_ISSUER: `http://localhost:${API_PORT}`,
          // Nor can the group host, when it tells the API that a space changed.
          SYNC_NOTIFY_URL: `http://localhost:${API_PORT}`,
        }
      : { DEV_AUTH: '1', PUBLIC_URL: process.env.PUBLIC_URL ?? `http://localhost:${API_PORT}` }),
    CORS_ORIGINS: process.env.CORS_ORIGINS ?? `http://localhost:${WEB_PORT}`,
    STDB_URI: process.env.STDB_URI ?? `ws://127.0.0.1:${STDB_PORT}`,
    STDB_PUBLIC_URI: process.env.STDB_PUBLIC_URI ?? `ws://localhost:${STDB_PORT}`,
    STDB_DATABASE: process.env.STDB_DATABASE ?? 'dogpark',
    MEDIA_DRIVER: process.env.MEDIA_DRIVER ?? 'fs',
    MEDIA_FS_DIR: process.env.MEDIA_FS_DIR ?? join(DATA, 'media'),
  };

  // --- Publish the module (before the API, which subscribes to it) ---------------------------
  // `--break-clients`: a change to a row clients read (a new column, say) is refused without it.
  // Here the database is this machine's and its only clients are this developer's own tabs.
  const publish = start('publish', ['bun', 'run', 'scripts/stdb.ts', 'publish', '--server', STDB_HTTP, '--break-clients'], { env: apiEnv });
  const published = await publish.proc.exited;
  children.splice(children.indexOf(publish), 1);
  if (published !== 0) await stopAll(1, 'Publishing the module failed; see [publish] above.');

  // --- API and web --------------------------------------------------------------------------
  watch(start('api', ['bun', ...(HOT ? ['--hot'] : []), 'src/index.ts'], { cwd: join(ROOT, 'apps/api'), env: apiEnv }));
  if (WEB) watch(start('web', ['bun', 'run', 'dev', '--port', String(WEB_PORT), '--strictPort'], { cwd: join(ROOT, 'apps/web'), env: { API_PORT: String(API_PORT) } }));

  log('dev', `ready: ${WEB ? `web http://localhost:${WEB_PORT}   ` : ''}api http://localhost:${API_PORT}${live ? ' (live gateway)' : ''}   SpacetimeDB ${STDB_HTTP}   (Ctrl-C stops all)`);
}

await main();
