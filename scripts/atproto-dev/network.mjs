// @ts-nocheck -- a Node script with its own install (and its own @atproto/dev-env types); the app's typecheck does not cover it.
// A local atproto network for the webapp, with everything production has: a PLC directory and the
// reference PDS (with spaces) from @atproto/dev-env in this process, the group host in Docker at
// the version infra/groups pins, closed as production's is, an https front for the app so the PDS
// accepts it as a confidential OAuth client (the same client production runs), and a small helper
// server that keeps the codes the PDS would have emailed and stands in for the site's DID document.
// Runs until stopped (SIGTERM, SIGINT). Run under Node: the PDS needs better-sqlite3. `start.sh`
// runs it in the background.
//
// On the PDS it makes the accounts the site owns, the same way scripts/deploy.ts does on the real
// one (scripts/lib/pds-accounts.ts): the lexicon account (lexicons.pack.test), which holds the
// space.dogpark.* lexicons (published with scripts/publish-lexicons.ts) and copies of the org.atgrp
// ones, and the service account (app.pack.test, created under another name and renamed, since `app` is
// a reserved handle), which holds nothing yet. Plus three people, alice, bob and carol.
//
// It writes `.data/network.json` (URLs, ports, DIDs, accounts) and `.data/app.env`, the app's
// settings for this network, beside it.
//
// With ATPROTO_DEV_NET=2 it is a second deployment beside the first (federation-check.ts): its own
// PDS, group host, names (app.onion.internal, .onion.test) and ports (each 10 up), on the first
// one's PLC directory, which must be running. Its state is in .data/onion.
//
// Environment:
//   DOGPARK_APP_PORT            where the app's dev server listens; the front forwards there (default 5173)
//   GROUP_HOST_INVITE_REQUIRED   `false` opens the host to anyone signed in (default `true`, as production)
//   DOGPARK_SITE_SERVES_DID     `0`: the helper answers the site's DID document itself instead of
//                                handing over the app's own /.well-known/did.json (the default)
//   DOGPARK_LEXICONS            `unpublished`: start without the space.dogpark lexicons, so the PDS
//                                refuses `include:space.dogpark.authFull` as production's will until
//                                they are published (default `published`)

import { execFileSync, spawn } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { ADMIN_PASSWORD, TestNetworkNoAppView, TestPds, mockNetworkUtilities } from '@atproto/dev-env';
import { createServiceJwt } from '@atproto/xrpc-server';
import { ensureAccount } from '../lib/pds-accounts.ts';
import { didDocument, didForOrigin, newPrivateJwk } from './site-did.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const SECOND = process.env.ATPROTO_DEV_NET === '2';
// ATPROTO_DEV_DATA puts the network's state somewhere else than .data beside this file.
const dataDir = resolve(process.env.ATPROTO_DEV_DATA || join(here, SECOND ? '.data/onion' : '.data'));
mkdirSync(dataDir, { recursive: true });

// Both deployments' names and ports: each has to find the other's handles and hosts. The first gives
// people a level of their own (`.pack.`), as dogpark.space does; the second does not, as oniondao.dev.
// Neither's names may end in the other's: a PDS never asks elsewhere about a name under its own.
const NETS = [
  { name: 'dogpark', ports: { plc: 2582, pds: 2583, helper: 2584, front: 2443, groupHost: 2600 }, app: 5173, handles: '.pack.test', groups: '.groups.test' },
  { name: 'onion', ports: { plc: 2582, pds: 2593, helper: 2594, front: 2453, groupHost: 2610 }, app: 5183, handles: '.onion.test', groups: '.groups.onion.test' },
];
const NET = NETS[SECOND ? 1 : 0];
const PORTS = NET.ports;
const APP_PORT = Number(process.env.DOGPARK_APP_PORT || NET.app);
const INVITE_REQUIRED = (process.env.GROUP_HOST_INVITE_REQUIRED || 'true') !== 'false';
const SITE_SERVES_DID = process.env.DOGPARK_SITE_SERVES_DID !== '0';
const LEXICONS_PUBLISHED = (process.env.DOGPARK_LEXICONS || 'published') !== 'unpublished';
// The app's public name. The PDS refuses a client_id under a local TLD (.localhost, .test, .local,
// .invalid, .example), so it is `.internal`. Only this process resolves it (to 127.0.0.1) and
// trusts its certificate; the browser is told the same with --host-resolver-rules.
const appHostOf = (net) => `app.${net.name}.internal`;
const APP_HOST = appHostOf(NET);
const INTERNAL = '.internal';
const HANDLE_DOMAIN = NET.handles;
const GROUP_HANDLE_DOMAIN = NET.groups;
const PASSWORD = 'password';
const GROUP_HOST_CONTAINER = SECOND ? 'dogpark-dev-group-host-2' : 'dogpark-dev-group-host';

// The group host image and its reserved addresses come from infra/groups, so moving the pin there
// moves this network with it.
const dockerfile = readFileSync(join(repoRoot, 'infra/groups/Dockerfile'), 'utf8');
const GROUP_HOST_IMAGE = /^FROM (ghcr\.io\/bluesky-social\/group-host:\S+@sha256:[0-9a-f]{64})\s*$/m.exec(dockerfile)?.[1];
if (!GROUP_HOST_IMAGE) throw new Error('infra/groups/Dockerfile names no group-host image pinned by digest.');
const flyToml = readFileSync(join(repoRoot, 'infra/groups/fly.toml'), 'utf8');
const RESERVED_ADDRESSES = /^\s*RESERVED_ADDRESSES\s*=\s*"([^"]*)"/m.exec(flyToml)?.[1] ?? '';

const appOrigin = `https://${APP_HOST}:${PORTS.front}`;
const siteDid = didForOrigin(appOrigin);

// ----- An https name for the app --------------------------------------------------------------------

// One certificate for both deployments' names, so each can be told to trust the other's. The second
// takes the first's.
const certDir = SECOND ? dirname(dataDir) : dataDir;
const certFile = join(certDir, 'fronts-cert.pem');
const keyFile = join(certDir, 'fronts-key.pem');
if (!existsSync(certFile) || !existsSync(keyFile)) {
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '30', '-subj', `/CN=${APP_HOST}`,
      // Community hosts are `<slug>.<platform host>`, so the certificate covers those too.
      '-addext', `subjectAltName=${NETS.map((net) => `DNS:${appHostOf(net)},DNS:*.${appHostOf(net)}`).join(',')}`,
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

// A handle is resolved at https://<handle>/.well-known/atproto-did, on port 443. The front is on
// another port, so a connection this process makes to an `.internal` name on 443 goes to its front
// instead. This is how the PDS (and the group host, through the PDS's resolveHandle) checks
// that a community's host answers its home group's DID, as it will on the real names.
const tlsConnect = tls.connect;
tls.connect = function (...args) {
  const opts = args[0] && typeof args[0] === 'object' ? args[0] : null;
  const name = opts ? String(opts.servername || opts.host || '') : '';
  const owner = NETS.find((net) => name.endsWith(appHostOf(net)));
  if (opts && owner && Number(opts.port || 443) === 443) args[0] = { ...opts, port: owner.ports.front };
  return tlsConnect.apply(this, args);
};

// ----- PLC and PDS ---------------------------------------------------------------------------------

const pdsConfig = {
  port: PORTS.pds,
  hostname: 'localhost',
  serviceName: SECOND ? 'Onion (local)' : 'Dog Park (local)',
  serviceHandleDomains: [HANDLE_DOMAIN],
  // As production's (infra/pds/fly.toml): every account needs a code, which the site mints.
  inviteRequired: true,
  // Production's PDS_OAUTH_TRUSTED_CLIENTS, so the consent screen looks as it will there.
  trustedOAuthClients: [`${appOrigin}/oauth/client-metadata.json`],
  // dev-env points the PDS at an app view that does not exist (appview.invalid), and the PDS then
  // asks it for every handle not its own: no community's host would ever resolve. Production's
  // PDS asks Bluesky's app view, which resolves them; here the PDS resolves them itself.
  bskyAppViewUrl: undefined,
  bskyAppViewDid: undefined,
};
let net;
if (SECOND) {
  const plcUrl = `http://localhost:${PORTS.plc}`;
  if (!(await fetch(`${plcUrl}/_health`).then((r) => r.ok, () => false))) throw new Error('Start the first network before the second: it has the PLC directory.');
  const pds = await TestPds.create({ didPlcUrl: plcUrl, ...pdsConfig });
  mockNetworkUtilities([pds]);
  net = { plc: { url: plcUrl }, pds };
} else {
  net = await TestNetworkNoAppView.create({ plc: { port: PORTS.plc }, pds: pdsConfig });
}

// dev-env also replaces the PDS's handle resolver: `.test` names from the PDS itself, anything else
// by DNS only. A community's host answers over https, so those names get the real resolver back
// (DNS, then https://<handle>/.well-known/atproto-did through the front above). A group's name, and
// anyone's on the other deployment, is asked of the server that gave it.
{
  const handles = net.pds.ctx.idResolver.handle;
  const mocked = handles.resolve;
  const real = Object.getPrototypeOf(handles).resolve;
  const given = NETS.flatMap((net) => [
    { suffix: net.groups, url: `http://localhost:${net.ports.groupHost}` },
    { suffix: net.handles, url: net === NET ? null : `http://localhost:${net.ports.pds}` },
  ]).sort((a, b) => b.suffix.length - a.suffix.length);
  const ask = (url, handle) =>
    fetch(`${url}/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`).then(async (r) => (r.ok ? (await r.json()).did : undefined), () => undefined);
  handles.resolve = (handle) => {
    if (handle.endsWith(INTERNAL)) return real.call(handles, handle);
    const by = given.find((g) => handle.endsWith(g.suffix));
    return by?.url ? ask(by.url, handle) : mocked.call(handles, handle);
  };
}

// A deployment is `did:web:<host>`, and atproto allows no port in one, so the PDS will not sign a
// token for another deployment here (`app.onion.internal:2453`). It says so last, once the caller's
// session and its scope have passed; only then is that one answer replaced with the token.
{
  const server = net.pds.server.server;
  const answer = server.listeners('request')[0];
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const aud = url.searchParams.get('aud') ?? '';
    if (url.pathname === '/xrpc/com.atproto.server.getServiceAuth' && /^did:web:[a-z.]+\.internal%3A\d+$/.test(aud)) {
      // Headers wait for the body: what they say depends on it.
      const [writeHead, end] = [res.writeHead.bind(res), res.end.bind(res)];
      let head = [];
      res.writeHead = (...args) => ((head = args), res);
      res.end = (chunk, ...rest) => {
        const asItIs = () => {
          if (head.length) writeHead(...head);
          end(chunk, ...rest);
        };
        if (!String(chunk).includes('aud must be a valid atproto DID')) asItIs();
        else {
          const token = (req.headers.authorization ?? '').split(' ')[1] ?? '';
          const iss = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
          const exp = Number(url.searchParams.get('exp')) || undefined;
          net.pds.ctx.actorStore
            .keypair(iss)
            .then((keypair) => createServiceJwt({ iss, aud, exp, lxm: url.searchParams.get('lxm'), keypair }))
            .then((signed) => {
              const body = JSON.stringify({ token: signed });
              res.removeHeader('etag');
              res.setHeader('content-length', Buffer.byteLength(body));
              writeHead(200);
              end(body);
            }, asItIs);
        }
        return res;
      };
    }
    answer(req, res);
  });
}

async function xrpc(method, nsid, body, token, adminPassword) {
  const res = await fetch(`${net.pds.url}/xrpc/${nsid}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(adminPassword ? { authorization: `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${nsid}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

// The PLC directory sometimes refuses a write on a loaded machine; the PDS then answers
// UpstreamFailure and takes it a moment later.
async function retrying(fn) {
  for (let tries = 1; ; tries++) {
    try {
      return await fn();
    } catch (e) {
      if (tries === 5 || !String(e).includes('UpstreamFailure')) throw e;
      await new Promise((r) => setTimeout(r, 500 * tries));
    }
  }
}

// The accounts the site owns, made exactly as the deploy makes them on pds.dogpark.space.
const siteAccount = (name, createAs = name) => ({
  handle: `${name}${HANDLE_DOMAIN}`,
  createAs: `${createAs}${HANDLE_DOMAIN}`,
  email: `${name}@dogpark.test`,
  password: PASSWORD,
});
const quiet = { log: () => {} };
const lexiconDid = await retrying(() => ensureAccount(net.pds.url, ADMIN_PASSWORD, siteAccount('lexicons'), quiet));
const serviceDid = await retrying(() => ensureAccount(net.pds.url, ADMIN_PASSWORD, siteAccount('app', 'dogpark-svc'), quiet));

const people = {};
for (const name of ['alice', 'bob', 'carol']) {
  const made = await retrying(async () => {
    const { code } = await xrpc('POST', 'com.atproto.server.createInviteCode', { useCount: 1 }, undefined, ADMIN_PASSWORD);
    return xrpc('POST', 'com.atproto.server.createAccount', { email: `${name}@dogpark.test`, handle: `${name}${HANDLE_DOMAIN}`, password: PASSWORD, inviteCode: code });
  });
  people[name] = { did: made.did, handle: made.handle, password: PASSWORD };
}

// Lexicons: the site's own through the same script production uses, then the Atmosphere Groups
// copies, all in the lexicon account. The PDS reads every lexicon from that one account here (as
// PDS_LEXICON_AUTHORITY_DID would set; production finds space.dogpark.* through the
// _lexicon.dogpark.space TXT record and org.atgrp.* through _lexicon.atgrp.org instead). It grants a
// space scope only for a space type whose declaration it can read, and an `include:` only for a
// permission set it can read.
if (LEXICONS_PUBLISHED) {
  // Not execFileSync: the PDS answering the script runs in this process, so it must not be blocked.
  const published = spawn('bun', [join(repoRoot, 'scripts/publish-lexicons.ts'), '--pds', net.pds.url, '--identifier', `lexicons${HANDLE_DOMAIN}`], {
    env: { ...process.env, LEXICON_ACCOUNT_PASSWORD: PASSWORD },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const code = await new Promise((r) => published.on('exit', r));
  if (code !== 0) throw new Error(`scripts/publish-lexicons.ts failed (exit ${code}).`);
}
const lexSession = await xrpc('POST', 'com.atproto.server.createSession', { identifier: `lexicons${HANDLE_DOMAIN}`, password: PASSWORD });
const atgrpDir = join(here, 'atgrp-lexicons');
const atgrpIds = [];
for (const file of readdirSync(atgrpDir).filter((f) => f.endsWith('.json'))) {
  const doc = JSON.parse(readFileSync(join(atgrpDir, file), 'utf8'));
  await xrpc(
    'POST',
    'com.atproto.repo.putRecord',
    { repo: lexiconDid, collection: 'com.atproto.lexicon.schema', rkey: doc.id, validate: false, record: { ...doc, $type: 'com.atproto.lexicon.schema' } },
    lexSession.accessJwt,
  );
  atgrpIds.push(doc.id);
}
net.pds.ctx.cfg.lexicon.didAuthority = lexiconDid;

// ----- The site's identity, and the helper server ----------------------------------------------

// The key the site signs admissions with. In production it is SITE_DID_PRIVATE_JWK and the site
// serves its DID document itself. Here the host asks the helper, which hands over the app's own
// (or, with DOGPARK_SITE_SERVES_DID=0, answers one itself, for checks that run without the app).
const siteKeyFile = join(dataDir, 'site-did.jwk.json');
if (!existsSync(siteKeyFile)) writeFileSync(siteKeyFile, await newPrivateJwk(), { mode: 0o600 });
const sitePrivateJwk = readFileSync(siteKeyFile, 'utf8').trim();
const siteDidDocument = didDocument(siteDid, sitePrivateJwk);

// The PDS has no SMTP server here. Keep the last confirmation code sent to each address, so a
// person (or check.ts) can read it at http://127.0.0.1:2584/mail?to=<address>.
const mail = new Map();
const mailer = net.pds.ctx.mailer;
const sendConfirmEmail = mailer.sendConfirmEmail.bind(mailer);
mailer.sendConfirmEmail = async (params, opts) => {
  mail.set(String(opts.to).toLowerCase(), { kind: 'confirmEmail', token: params.token, at: new Date().toISOString() });
  console.log(`mail: confirmation code for ${opts.to} is ${params.token}`);
  return sendConfirmEmail(params, opts);
};
const helper = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/.well-known/did.json' && SITE_SERVES_DID) {
    // The app's own document, asked for under the platform's name: the app answers only its own hosts.
    const upstream = http.request(
      { host: 'localhost', port: APP_PORT, path: '/.well-known/did.json', headers: { host: `${APP_HOST}:${PORTS.front}`, 'x-forwarded-proto': 'https' } },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on('error', () => {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Nothing is listening on localhost:${APP_PORT}.` }));
    });
    return upstream.end();
  }
  if (url.pathname === '/.well-known/did.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(siteDidDocument));
  }
  const to = (url.searchParams.get('to') ?? '').toLowerCase();
  const found = url.pathname === '/mail' ? mail.get(to) : undefined;
  res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(found ?? { error: 'No mail for that address.' }));
});
await new Promise((r) => helper.listen(PORTS.helper, '127.0.0.1', r));

// ----- The group host --------------------------------------------------------------------------------

const groupHost = {
  url: `http://localhost:${PORTS.groupHost}`,
  did: `did:web:localhost%3A${PORTS.groupHost}`,
  image: GROUP_HOST_IMAGE,
  container: GROUP_HOST_CONTAINER,
  inviteRequired: INVITE_REQUIRED,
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
  // An http PUBLIC_URL tells the host it is on a network of test servers: it asks them over http.
  DID_WEB_SCHEME: 'http',
  HANDLE_DOMAIN: GROUP_HANDLE_DOMAIN,
  HANDLE_RESOLVERS: net.pds.url,
  RESERVED_ADDRESSES,
  // No other app's permission set resolves here.
  DNS_SERVERS: '127.0.0.1:1',
  // Every caller on a dev network is one address.
  RATE_LIMITS: 'off',
  SIGNUP_PDS: net.pds.url,
  // Closed, as production: only founders start groups, and the site makes its members founders.
  INVITE_REQUIRED: String(INVITE_REQUIRED),
  FOUNDER_ISSUERS: siteDid,
  // Where the host reads the site's DID document: the helper, which hands over the app's own unless
  // DOGPARK_SITE_SERVES_DID=0.
  DID_WEB_HOSTS: `${APP_HOST}:${PORTS.front}=127.0.0.1:${PORTS.helper}`,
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

// ----- The https front for the app ----------------------------------------------------------------

const front = https.createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, (req, res) => {
  const headers = { ...req.headers };
  // The app takes the scheme of every host from PUBLIC_URL (https), so the browser's Origin passes
  // as it is.
  headers['x-forwarded-proto'] = 'https';
  const upstream = http.request(
    { host: 'localhost', port: APP_PORT, method: req.method, path: req.url, headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`Nothing is listening on localhost:${APP_PORT}. Start the app's dev server there.`);
  });
  req.pipe(upstream);
});
await new Promise((r) => front.listen(PORTS.front, '127.0.0.1', r));

// ----- What the app needs --------------------------------------------------------------------------

const oauthKeyFile = join(dataDir, 'oauth-private.jwk.json');
if (!existsSync(oauthKeyFile)) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...privateKey.export({ format: 'jwk' }), kid: `dev-${randomBytes(4).toString('hex')}`, alg: 'ES256' };
  writeFileSync(oauthKeyFile, JSON.stringify(jwk), { mode: 0o600 });
}
const oauthPrivateJwk = readFileSync(oauthKeyFile, 'utf8').trim();
createPrivateKey({ key: JSON.parse(oauthPrivateJwk), format: 'jwk' }); // fails early if the file is damaged

const secretFile = join(dataDir, 'app-secret');
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString('hex'), { mode: 0o600 });
const appSecret = readFileSync(secretFile, 'utf8').trim();

const issuer = new URL(net.pds.url).origin;
const state = {
  plc: net.plc.url,
  pds: net.pds.url,
  issuer,
  handleDomain: HANDLE_DOMAIN,
  appPublicUrl: appOrigin,
  appHost: APP_HOST,
  appPort: APP_PORT,
  frontPort: PORTS.front,
  frontCert: certFile,
  mail: `http://127.0.0.1:${PORTS.helper}/mail`,
  groupHost: { ...groupHost, handleDomain: GROUP_HANDLE_DOMAIN },
  site: {
    did: siteDid,
    didDocument: `http://127.0.0.1:${PORTS.helper}/.well-known/did.json`,
    keyFile: siteKeyFile,
  },
  lexicons: { authority: lexiconDid, handle: `lexicons${HANDLE_DOMAIN}`, atgrp: atgrpIds, dogpark: LEXICONS_PUBLISHED ? 'published' : 'unpublished' },
  helper: `http://127.0.0.1:${PORTS.helper}`,
  serviceAccount: { did: serviceDid, handle: `app${HANDLE_DOMAIN}`, password: PASSWORD },
  accounts: people,
};
writeFileSync(join(dataDir, 'network.json'), JSON.stringify(state, null, 2));
writeFileSync(
  join(dataDir, 'app.env'),
  [
    `PUBLIC_URL=${appOrigin}`,
    `PDS_URL=${net.pds.url}`,
    `PDS_HANDLE_DOMAIN=${HANDLE_DOMAIN}`,
    // Site admins make invite codes; with no Turnstile keys, /signup asks for one (check.ts mints it).
    `PDS_ADMIN_PASSWORD=${ADMIN_PASSWORD}`,
    `PLC_URL=${net.plc.url}`,
    `TRUSTED_EMAIL_ISSUERS=${issuer}`,
    // Single quotes: both a shell (`. app.env`) and a dotenv reader keep the JSON intact.
    `OAUTH_PRIVATE_JWK='${oauthPrivateJwk}'`,
    `GROUP_HOST_URL=${groupHost.url}`,
    `GROUP_HOST_DID=${groupHost.did}`,
    `GROUP_HANDLE_DOMAIN=${GROUP_HANDLE_DOMAIN}`,
    `SERVICE_ACCOUNT_HANDLE=app${HANDLE_DOMAIN}`,
    `SERVICE_ACCOUNT_PASSWORD=${PASSWORD}`,
    `SITE_DID_PRIVATE_JWK='${sitePrivateJwk}'`,
    // The host is on this machine's network and cannot resolve the front's name.
    `SYNC_NOTIFY_URL=http://localhost:${APP_PORT}`,
    // Lets Vite answer to the front's hostname and every community's under it.
    `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=.${APP_HOST}`,
    `APP_SECRET=${appSecret}`,
    'MEDIA_DRIVER=fs',
    `MEDIA_FS_DIR=${join(dataDir, 'media')}`,
    '',
  ].join('\n'),
  { mode: 0o600 },
);

console.log(JSON.stringify({ ready: true, ...state }));

// ----- Stopping --------------------------------------------------------------------------------------

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  front.close();
  helper.close();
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
host.on('exit', (code) => {
  if (!stopping) {
    console.error(`The group host stopped (${code}):\n${hostLog.slice(-50).join('')}`);
    void shutdown();
  }
});
