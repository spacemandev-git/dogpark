// A local atproto network for Dog Park development: a PLC directory and the reference PDS (with
// spaces) from @atproto/dev-env in this process, the group host in Docker, and an https front for
// the API so the PDS accepts it as a confidential OAuth client. Runs until stopped (SIGTERM,
// SIGINT, or stdin closing when run with --stdin). Run under Node: the PDS needs better-sqlite3.
//
//   node scripts/atproto-dev/network.mjs            (start.sh runs it in the background)
//
// It writes `.data/network.json` beside it, naming every URL, DID and account, and `.data/api.env`,
// the API's atproto settings for this network.
//
// Environment:
//   DOGPARK_API_PORT          where the API listens; the https front forwards there (default 8787)
//   GROUP_HOST_INVITE_REQUIRED  `true` to have the host start groups only for its founders (default false)
//   GROUP_HOST_FOUNDER_ISSUERS  DIDs the host takes admissions from (with INVITE_REQUIRED=true)
//   GROUP_HOST_DID_WEB_HOSTS    `host=address` pairs, for a did:web issuer served locally

import { execFileSync, spawn } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { TestNetworkNoAppView } from '@atproto/dev-env';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const dataDir = join(here, '.data');
mkdirSync(dataDir, { recursive: true });

const PORTS = { plc: 2582, pds: 2583, groupHost: 2600, front: 2443 };
const API_PORT = Number(process.env.DOGPARK_API_PORT || 8787);
const PASSWORD = 'password';
const GROUP_HOST_IMAGE = 'ghcr.io/bluesky-social/group-host:0.14.0';
const GROUP_HOST_CONTAINER = 'dogpark-dev-group-host';
const HANDLE_DOMAIN = '.groups.test';
// The API's public name. Only this process resolves it (to 127.0.0.1) and trusts its certificate,
// which is all the PDS needs to fetch the API's client metadata and JWKS over https.
const API_HOST = 'app.dogpark.internal';
const INTERNAL = '.dogpark.internal';

// ----- An https name for the API -------------------------------------------------------------------

const certFile = join(dataDir, 'front-cert.pem');
const keyFile = join(dataDir, 'front-key.pem');
if (!existsSync(certFile) || !existsSync(keyFile)) {
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '30', '-subj', `/CN=${API_HOST}`,
      '-addext', `subjectAltName=DNS:${API_HOST},DNS:*${INTERNAL}`,
    ],
    { stdio: 'ignore' },
  );
}
tls.setDefaultCACertificates([...tls.getCACertificates('default'), readFileSync(certFile, 'utf8')]);
const lookup = dns.lookup;
dns.lookup = (hostname, options, callback) => {
  if (typeof options === 'function') [callback, options] = [options, {}];
  if (!hostname.endsWith(INTERNAL)) return lookup(hostname, options, callback);
  return options?.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
};

// ----- PLC and PDS ---------------------------------------------------------------------------------

const net = await TestNetworkNoAppView.create({
  plc: { port: PORTS.plc },
  pds: { port: PORTS.pds, hostname: 'localhost' },
});

async function xrpc(method, nsid, body, token) {
  const res = await fetch(`${net.pds.url}/xrpc/${nsid}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${nsid}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

// The PLC directory sometimes refuses a write on a loaded machine; the PDS then answers
// UpstreamFailure and takes it a moment later.
async function createAccount(name) {
  for (let tries = 1; ; tries++) {
    try {
      return await xrpc('POST', 'com.atproto.server.createAccount', {
        email: `${name}@dogpark.test`,
        handle: `${name}.test`,
        password: PASSWORD,
      });
    } catch (e) {
      if (tries === 5 || !String(e).includes('UpstreamFailure')) throw e;
      await new Promise((r) => setTimeout(r, 500 * tries));
    }
  }
}

const accounts = {};
for (const name of ['lexicons', 'dogpark', 'alice', 'bob', 'carol']) {
  const made = await createAccount(name);
  accounts[name] = { did: made.did, handle: made.handle, password: PASSWORD, accessJwt: made.accessJwt };
}

// Lexicons: Dog Park's own and the Atmosphere Groups ones a person's session includes, published
// from one account the PDS resolves every lexicon from (as PDS_LEXICON_AUTHORITY_DID would set):
// the PDS grants a space scope only for a space type whose declaration it can read, and an
// `include:` only for a permission set it can read.
const jsonFiles = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    return statSync(path).isDirectory() ? jsonFiles(path) : f.endsWith('.json') ? [path] : [];
  });
const lexiconDocs = [...jsonFiles(join(repoRoot, 'lexicons')), ...jsonFiles(join(here, 'atgrp-lexicons'))].map((f) =>
  JSON.parse(readFileSync(f, 'utf8')),
);
for (const doc of lexiconDocs) {
  await xrpc(
    'POST',
    'com.atproto.repo.putRecord',
    {
      repo: accounts.lexicons.did,
      collection: 'com.atproto.lexicon.schema',
      rkey: doc.id,
      validate: false,
      record: { $type: 'com.atproto.lexicon.schema', ...doc },
    },
    accounts.lexicons.accessJwt,
  );
}
net.pds.ctx.cfg.lexicon.didAuthority = accounts.lexicons.did;

// ----- The group host --------------------------------------------------------------------------------

const groupHost = {
  url: `http://localhost:${PORTS.groupHost}`,
  did: `did:web:localhost%3A${PORTS.groupHost}`,
};
try {
  execFileSync('docker', ['rm', '-f', GROUP_HOST_CONTAINER], { stdio: 'ignore' });
} catch {
  // Nothing to remove.
}
const hostEnv = {
  PORT: String(PORTS.groupHost),
  PUBLIC_URL: groupHost.url,
  PLC_URL: net.plc.url,
  DID_WEB_SCHEME: 'http',
  HANDLE_DOMAIN,
  HANDLE_RESOLVERS: net.pds.url,
  // No other app's permission set resolves here.
  DNS_SERVERS: '127.0.0.1:1',
  // Every caller on a dev network is one address.
  RATE_LIMITS: 'off',
  SIGNUP_PDS: net.pds.url,
  INVITE_REQUIRED: process.env.GROUP_HOST_INVITE_REQUIRED || 'false',
  ...(process.env.GROUP_HOST_FOUNDER_ISSUERS ? { FOUNDER_ISSUERS: process.env.GROUP_HOST_FOUNDER_ISSUERS } : {}),
  ...(process.env.GROUP_HOST_DID_WEB_HOSTS ? { DID_WEB_HOSTS: process.env.GROUP_HOST_DID_WEB_HOSTS } : {}),
  DATA_DIR: '/data',
};
const host = spawn(
  'docker',
  [
    'run', '--rm', '--name', GROUP_HOST_CONTAINER, '--network', 'host', '--platform', 'linux/amd64',
    '--tmpfs', '/data:rw,mode=1777',
    ...Object.entries(hostEnv).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    GROUP_HOST_IMAGE,
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
const hostLog = [];
const keepLog = (chunk) => {
  hostLog.push(chunk.toString());
  if (hostLog.length > 2000) hostLog.splice(0, 1000);
};
host.stdout.on('data', keepLog);
host.stderr.on('data', keepLog);
for (let i = 0; ; i++) {
  const up = await fetch(`${groupHost.url}/xrpc/_health`).then((r) => r.ok, () => false);
  if (up) break;
  if (i > 600 || host.exitCode !== null) {
    console.error(hostLog.join(''));
    throw new Error('The group host did not start.');
  }
  await new Promise((r) => setTimeout(r, 200));
}

// ----- The https front for the API ----------------------------------------------------------------

const front = https.createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, (req, res) => {
  const upstream = http.request(
    { host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`Nothing is listening on 127.0.0.1:${API_PORT}.`);
  });
  req.pipe(upstream);
});
await new Promise((r) => front.listen(PORTS.front, '127.0.0.1', r));
const apiPublicUrl = `https://${API_HOST}:${PORTS.front}`;

// ----- What the API and scripts need ----------------------------------------------------------------

const oauthKeyFile = join(dataDir, 'oauth-private.jwk.json');
if (!existsSync(oauthKeyFile)) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...privateKey.export({ format: 'jwk' }), kid: `dev-${randomBytes(4).toString('hex')}`, alg: 'ES256' };
  writeFileSync(oauthKeyFile, JSON.stringify(jwk));
}
const oauthPrivateJwk = readFileSync(oauthKeyFile, 'utf8').trim();
createPrivateKey({ key: JSON.parse(oauthPrivateJwk), format: 'jwk' }); // fails early if the file is damaged

const state = {
  plc: net.plc.url,
  pds: net.pds.url,
  groupHost,
  handleDomain: HANDLE_DOMAIN,
  apiPublicUrl,
  apiPort: API_PORT,
  frontCert: certFile,
  lexiconAuthority: accounts.lexicons.did,
  accounts: Object.fromEntries(
    Object.entries(accounts).map(([name, a]) => [name, { did: a.did, handle: a.handle, password: a.password }]),
  ),
};
writeFileSync(join(dataDir, 'network.json'), JSON.stringify(state, null, 2));
writeFileSync(
  join(dataDir, 'api.env'),
  [
    `PUBLIC_URL=${apiPublicUrl}`,
    `PDS_URL=${net.pds.url}`,
    `GROUP_HOST_URL=${groupHost.url}`,
    `GROUP_HOST_DID=${groupHost.did}`,
    `GROUP_HANDLE_DOMAIN=${HANDLE_DOMAIN}`,
    `PLC_URL=${net.plc.url}`,
    `SERVICE_ACCOUNT_HANDLE=${accounts.dogpark.handle}`,
    `SERVICE_ACCOUNT_PASSWORD=${PASSWORD}`,
    `OAUTH_PRIVATE_JWK=${oauthPrivateJwk}`,
    '',
  ].join('\n'),
);

console.log(JSON.stringify({ ready: true, ...state }));

// ----- Stopping --------------------------------------------------------------------------------------

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  front.close();
  try {
    execFileSync('docker', ['stop', '-t', '5', GROUP_HOST_CONTAINER], { stdio: 'ignore' });
  } catch {
    // Already gone.
  }
  await net.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
if (process.argv.includes('--stdin')) {
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  process.stdin.resume();
}
host.on('exit', (code) => {
  if (!stopping) {
    console.error(`The group host stopped (${code}):\n${hostLog.slice(-50).join('')}`);
    void shutdown();
  }
});
