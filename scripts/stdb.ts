/**
 * Publishes the Dog Park SpacetimeDB module or regenerates its bindings.
 *
 *   bun run scripts/stdb.ts publish [--server <url>] [--database <name>] [--break-clients]
 *   bun run scripts/stdb.ts generate
 *
 * `publish` builds the module and publishes it as the API's service identity (a JWT with
 * `sub` = `service:dogpark-api` from OIDC_ISSUER, signed with OIDC_PRIVATE_JWK), so the API owns
 * the database, then calls `configure` so the module accepts the API's client tokens. The server
 * defaults to the local one (STDB_URI, else http://127.0.0.1:3000).
 *
 * SpacetimeDB verifies the publish token by fetching the issuer's discovery document, so it must
 * be reachable while this runs. In development the issuer is the local API; when it is not
 * running and the issuer is a loopback URL, this script serves the two documents itself for the
 * length of the publish, from the same key the API uses.
 *
 * The CLI is always run with `--config-path .data/spacetime-cli.toml`, so a developer's own
 * `spacetime login` is never read or changed.
 */

import { STDB_AUDIENCE, STDB_DATABASE, STDB_SERVICE_SUBJECT } from '../packages/shared/src/constants.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  createSigner,
  generateBindings,
  generatePrivateJwk,
  publishAndConfigure,
  serveOidc,
  type OidcServer,
  type PrivateJwk,
} from '../packages/stdb/src/tooling.ts';

const ROOT = resolve(import.meta.dir, '..');
const CLI_CONFIG = resolve(ROOT, '.data/spacetime-cli.toml');
// The API's development key: `apps/api/src/oidc.ts` keeps it at `.data/oidc-dev-key.json`
// relative to its working directory, which is `apps/api` under `bun run dev:api`.
const DEV_KEY_FILES = [resolve(ROOT, 'apps/api/.data/oidc-dev-key.json'), resolve(ROOT, '.data/oidc-dev-key.json')];

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value.`);
  return value;
}

function httpUrl(url: string): string {
  return url.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '');
}

async function signingKey(): Promise<PrivateJwk> {
  const env = process.env.OIDC_PRIVATE_JWK;
  if (env) return JSON.parse(env) as PrivateJwk;
  if (process.env.NODE_ENV === 'production') throw new Error('OIDC_PRIVATE_JWK is required in production.');
  for (const file of DEV_KEY_FILES) {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as PrivateJwk;
  }
  // No key yet: make the one the API will pick up when it starts.
  const jwk = await generatePrivateJwk();
  const file = DEV_KEY_FILES[0]!;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(jwk), { mode: 0o600 });
  console.log(`Generated a development OIDC key at ${file}.`);
  return jwk;
}

async function reachable(issuer: string): Promise<boolean> {
  try {
    const res = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function publish(args: string[]): Promise<void> {
  const server = httpUrl(flag(args, '--server') ?? process.env.STDB_URI ?? 'http://127.0.0.1:3000');
  const database = flag(args, '--database') ?? process.env.STDB_DATABASE ?? STDB_DATABASE;
  const issuer = (process.env.OIDC_ISSUER || process.env.PUBLIC_URL || 'http://localhost:8787').replace(/\/+$/, '');
  const signer = await createSigner(await signingKey());

  let temporary: OidcServer | undefined;
  if (!(await reachable(issuer))) {
    const url = new URL(issuer);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!loopback || url.protocol !== 'http:' || url.pathname !== '/') {
      throw new Error(
        `The OIDC issuer ${issuer} is not reachable. SpacetimeDB checks the publish token against it, so deploy or start the API first.`,
      );
    }
    temporary = serveOidc(signer, { port: Number(url.port || 80), issuer });
    console.log(`Serving the OIDC documents for ${issuer} during the publish.`);
  }

  try {
    const token = await signer.mint({ iss: issuer, sub: STDB_SERVICE_SUBJECT, ttlSeconds: 600 });
    console.log(`Publishing ${database} to ${server} as ${STDB_SERVICE_SUBJECT} (${issuer}).`);
    await publishAndConfigure({
      server,
      database,
      configPath: CLI_CONFIG,
      token,
      issuer,
      audience: STDB_AUDIENCE,
      publishFlags: args.includes('--break-clients') ? ['--yes=migrate,break-clients'] : ['--yes=migrate'],
    });
    console.log('Published and configured.');
  } finally {
    temporary?.stop();
  }
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'publish') await publish(rest);
  else if (command === 'generate') {
    await generateBindings(CLI_CONFIG);
    console.log('Bindings written to packages/stdb/src/generated.');
  } else {
    console.error('Usage: bun run scripts/stdb.ts publish [--server <url>] [--database <name>] [--break-clients] | generate');
    process.exit(2);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  // What the CLI says when it wanted a yes it was not given beforehand.
  if (/aborted by user/i.test(message)) {
    console.error(
      'SpacetimeDB will not publish this without being told to: it changes rows that connected apps read ' +
        '(a new column does), which it counts as breaking for apps built before the change. Nothing was changed.\n' +
        'To publish it, add --break-clients (with `bun run deploy`: bun run deploy --only publish --break-clients). ' +
        'It never deletes data: a change that would is refused with or without the flag.',
    );
  }
  process.exit(1);
}
