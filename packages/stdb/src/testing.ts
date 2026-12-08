/**
 * Test harness: a throwaway SpacetimeDB with the Dog Park module published and configured, plus a
 * tiny OIDC issuer that mints tokens it accepts. Used by this package's tests and the API's.
 *
 *   const db = await startTestDatabase();
 *   const index = await connectServiceIndex({ uri: db.uri, database: db.database, token: db.serviceToken });
 *   ...
 *   await db.close();
 *
 * Bun only. Starts `spacetime start --in-memory` on a free port with temporary directories, so
 * nothing touches the developer's own SpacetimeDB data, keys or CLI login.
 */

import { STDB_AUDIENCE, STDB_SERVICE_SUBJECT } from '@dogpark/shared';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MODULE_PATH,
  callReducer,
  createSigner,
  ensureModuleDeps,
  generatePrivateJwk,
  runCli,
  serveOidc,
  waitForServer,
  writeCliConfig,
} from './tooling.ts';

export interface TestDatabase {
  /** `ws://` URL of the server, for `connectRealtime` and `connectServiceIndex`. */
  uri: string;
  /** `http://` URL of the same server. */
  httpUri: string;
  database: string;
  /** The issuer the module accepts. */
  issuer: string;
  /** A token for `sub` from the accepted issuer and audience. */
  mintToken(sub: string, options?: { issuer?: string; audience?: string; ttlSeconds?: number }): Promise<string>;
  /** A token for the service identity, which owns the database. */
  serviceToken(): Promise<string>;
  close(): Promise<void>;
}

/** Ports the shared dev stack owns. */
const RESERVED_PORTS = new Set([3000, 5173, 8787]);

function freePort(): number {
  for (;;) {
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = probe.port;
    probe.stop(true);
    if (port !== undefined && !RESERVED_PORTS.has(port)) return port;
  }
}

let built: Promise<string> | undefined;

/** Builds the module once per process and keeps the bundle in memory, so parallel runs cannot clobber it. */
function buildModule(): Promise<string> {
  built ??= (async () => {
    await ensureModuleDeps();
    const dir = mkdtempSync(join(tmpdir(), 'dogpark-stdb-build-'));
    try {
      const config = join(dir, 'cli.toml');
      writeCliConfig(config, '');
      const result = await runCli(config, ['build', '--module-path', MODULE_PATH]);
      if (result.code !== 0) throw new Error(`spacetime build failed:\n${result.stderr || result.stdout}`);
      return readFileSync(resolve(MODULE_PATH, 'dist/bundle.js'), 'utf8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  return built;
}

export async function startTestDatabase(options: { database?: string } = {}): Promise<TestDatabase> {
  const database = options.database ?? 'dogpark';
  const source = await buildModule();
  const dir = mkdtempSync(join(tmpdir(), 'dogpark-stdb-test-'));
  const bundle = join(dir, 'bundle.js');
  writeFileSync(bundle, source);
  const port = freePort();
  const httpUri = `http://127.0.0.1:${port}`;
  const server = Bun.spawn(
    [
      'spacetime',
      'start',
      '--in-memory',
      '--non-interactive',
      '--listen-addr',
      `127.0.0.1:${port}`,
      '--data-dir',
      join(dir, 'data'),
      '--jwt-pub-key-path',
      join(dir, 'id_ecdsa.pub'),
      '--jwt-priv-key-path',
      join(dir, 'id_ecdsa'),
    ],
    { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' },
  );

  const signer = await createSigner(await generatePrivateJwk());
  const oidc = serveOidc(signer);
  const issuer = oidc.issuer;
  const mintToken: TestDatabase['mintToken'] = (sub, o = {}) =>
    signer.mint({ iss: o.issuer ?? issuer, sub, aud: o.audience ?? STDB_AUDIENCE, ttlSeconds: o.ttlSeconds });

  const close = async () => {
    server.kill();
    await server.exited;
    oidc.stop();
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    await waitForServer(httpUri);
    const config = join(dir, 'cli.toml');
    writeCliConfig(config, await mintToken(STDB_SERVICE_SUBJECT));
    const publish = await runCli(config, ['publish', '--js-path', bundle, '--server', httpUri, '--yes', database]);
    if (publish.code !== 0) throw new Error(`spacetime publish failed:\n${publish.stderr || publish.stdout}`);
    await callReducer({ server: httpUri, database, configPath: config }, 'configure', [issuer, STDB_AUDIENCE]);
  } catch (error) {
    await close();
    throw error;
  }

  return {
    uri: `ws://127.0.0.1:${port}`,
    httpUri,
    database,
    issuer,
    mintToken,
    serviceToken: () => mintToken(STDB_SERVICE_SUBJECT),
    close,
  };
}
