/**
 * Bun-only tooling for running the Dog Park module: ES256 token minting, a minimal OIDC issuer,
 * and wrappers around the `spacetime` CLI for publishing, configuring and generating bindings.
 * Used by `scripts/stdb.ts` and by the test harness. Never imported by the root export.
 *
 * Every CLI call passes `--config-path` to a file this code writes, so a developer's own
 * `spacetime login` (in ~/.config/spacetime) is never read or changed.
 */

import { STDB_AUDIENCE } from '@dogpark/shared';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** The module source, relative to this file. */
export const MODULE_PATH = resolve(import.meta.dir, '../../../spacetime');
/** Where generated bindings live. */
export const BINDINGS_PATH = resolve(import.meta.dir, 'generated');

export interface PrivateJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  d: string;
  kid?: string;
}

export interface Signer {
  kid: string;
  publicJwk: Record<string, string>;
  /** Signs an ES256 JWT for `sub` from `iss`. Defaults: audience `dogpark-stdb`, one hour. */
  mint(claims: { iss: string; sub: string; aud?: string; ttlSeconds?: number }): Promise<string>;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array | string): string {
  return Buffer.from(typeof bytes === 'string' ? enc.encode(bytes) : bytes).toString('base64url');
}

/** RFC 7638 thumbprint, the same `kid` the API derives with jose's `calculateJwkThumbprint`. */
async function thumbprint(jwk: PrivateJwk): Promise<string> {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(canonical))));
}

export async function generatePrivateJwk(): Promise<PrivateJwk> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { kty: jwk.kty!, crv: jwk.crv!, x: jwk.x!, y: jwk.y!, d: jwk.d! };
}

export async function createSigner(jwk: PrivateJwk): Promise<Signer> {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d) throw new Error('The signing key must be a P-256 private JWK.');
  const kid = jwk.kid ?? (await thumbprint(jwk));
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    kid,
    publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, kid, alg: 'ES256', use: 'sig' },
    async mint({ iss, sub, aud = STDB_AUDIENCE, ttlSeconds = 3600 }) {
      const now = Math.floor(Date.now() / 1000);
      const header = b64url(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }));
      const payload = b64url(JSON.stringify({ iss, sub, aud, iat: now, exp: now + ttlSeconds }));
      const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${payload}`));
      return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
    },
  };
}

/** The discovery document, shaped like the API's (`apps/api/src/oidc.ts`). */
export function discoveryDocument(issuer: string): Record<string, unknown> {
  return {
    issuer,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    response_types_supported: ['id_token'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['ES256'],
  };
}

export interface OidcServer {
  issuer: string;
  stop(): void;
}

/** Serves the discovery document and JWKS for `signer` on 127.0.0.1. Port 0 picks a free one. */
export function serveOidc(signer: Signer, options: { port?: number; issuer?: string } = {}): OidcServer {
  let issuer = options.issuer ?? '';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: options.port ?? 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === '/.well-known/openid-configuration') return Response.json(discoveryDocument(issuer));
      if (path === '/.well-known/jwks.json') return Response.json({ keys: [signer.publicJwk] });
      return new Response('Not found', { status: 404 });
    },
  });
  if (!issuer) issuer = `http://127.0.0.1:${server.port}`;
  return { issuer, stop: () => void server.stop(true) };
}

/** Writes a CLI config that holds only `token` and points at nothing else. */
export function writeCliConfig(path: string, token: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `spacetimedb_token = ${JSON.stringify(token)}\n`, { mode: 0o600 });
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `spacetime --config-path <configPath> ...args`. Never prints the token. */
export async function runCli(configPath: string, args: string[], cwd?: string): Promise<CliResult> {
  const proc = Bun.spawn(['spacetime', '--config-path', configPath, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
    cwd,
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { code, stdout, stderr };
}

function check(result: CliResult, what: string): CliResult {
  if (result.code !== 0) throw new Error(`${what} failed (exit ${result.code}):\n${result.stderr || result.stdout}`);
  return result;
}

export interface PublishOptions {
  /** `http(s)://` URL of the SpacetimeDB server. */
  server: string;
  database: string;
  /** CLI config file to write the token into. */
  configPath: string;
  /** Token of the identity that owns (or will own) the database. */
  token: string;
  /** Token issuer and audience to accept from clients. */
  issuer: string;
  audience?: string;
  /** Extra `spacetime publish` flags, such as `--break-clients` or `--delete-data=always`. */
  publishFlags?: string[];
}

/** Builds and publishes the module, then calls `configure`. */
export async function publishAndConfigure(options: PublishOptions): Promise<void> {
  await ensureModuleDeps();
  writeCliConfig(options.configPath, options.token);
  const flags = options.publishFlags ?? ['--yes=migrate'];
  check(
    await runCli(options.configPath, ['publish', '--module-path', MODULE_PATH, '--server', options.server, ...flags, options.database]),
    'spacetime publish',
  );
  await callReducer(options, 'configure', [options.issuer, options.audience ?? STDB_AUDIENCE]);
}

/** Calls a reducer as the identity in `configPath`. */
export async function callReducer(
  options: { server: string; database: string; configPath: string },
  reducer: string,
  args: unknown[],
): Promise<void> {
  check(
    await runCli(options.configPath, [
      'call',
      '--server',
      options.server,
      options.database,
      reducer,
      ...args.map((a) => JSON.stringify(a)),
    ]),
    `spacetime call ${reducer}`,
  );
}

/**
 * Regenerates `src/generated` from the module source. Needs no server. Private tables are
 * included because the API's owner connection subscribes to them. Generates into a fresh
 * directory first, so a failed run leaves the committed bindings untouched and a successful one
 * leaves no stale files behind.
 */
export async function generateBindings(configPath: string): Promise<void> {
  await ensureModuleDeps();
  mkdirSync(dirname(configPath), { recursive: true });
  const staging = `${BINDINGS_PATH}.next`;
  rmSync(staging, { recursive: true, force: true });
  check(
    await runCli(configPath, [
      'generate',
      '--lang',
      'typescript',
      '--module-path',
      MODULE_PATH,
      '--out-dir',
      staging,
      '--include-private',
      '--import-extension',
      'ts',
      '--yes',
    ]),
    'spacetime generate',
  );
  restoreColumnNames(staging);
  rmSync(BINDINGS_PATH, { recursive: true, force: true });
  renameSync(staging, BINDINGS_PATH);
}

/**
 * The generator camel-cases column names on its own and splits at digits, so the column
 * `e2eePublicKey` comes out as the field `e2EePublicKey` (with `.name("e2eePublicKey")` keeping
 * the wire name). Rows are encoded by position, so renaming the field back to the column's real
 * name is safe, and it keeps generated rows assignable to `rows.ts`.
 */
function restoreColumnNames(dir: string): void {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = resolve(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  };
  walk(dir);
  const renames = new Map<string, string>();
  for (const file of files) {
    for (const m of readFileSync(file, 'utf8').matchAll(/(\w+): __t\.[^\n]*?\.name\("(\w+)"\)/g)) {
      if (m[1] !== m[2]) renames.set(m[1]!, m[2]!);
    }
  }
  if (renames.size === 0) return;
  for (const file of files) {
    let text = readFileSync(file, 'utf8');
    for (const [from, to] of renames) text = text.replace(new RegExp(`\\b${from}\\b`, 'g'), to);
    writeFileSync(file, text);
  }
}

/** The module is not a workspace package (the CLI bundles it on its own), so it has its own install. */
export async function ensureModuleDeps(): Promise<void> {
  if (existsSync(resolve(MODULE_PATH, 'node_modules/spacetimedb'))) return;
  const proc = Bun.spawn(['bun', 'install', '--frozen-lockfile'], { cwd: MODULE_PATH, stdout: 'inherit', stderr: 'inherit' });
  if ((await proc.exited) !== 0) throw new Error('bun install in spacetime/ failed.');
}

/** Waits until a SpacetimeDB server answers its ping route. */
export async function waitForServer(httpUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${httpUrl}/v1/ping`);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await Bun.sleep(100);
  }
  throw new Error(`SpacetimeDB at ${httpUrl} did not start within ${timeoutMs} ms.`);
}
