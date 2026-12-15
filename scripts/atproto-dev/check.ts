/**
 * Checks that every part of the local network (start.sh) is up and set up as the app expects:
 * the PLC directory, the PDS, the helper (mailbox and the site's DID document), the https front,
 * the group host and that it is closed, the service account and that it holds nothing yet, and that
 * the PDS resolves the permission sets the site asks for at sign-in. No dev server needed (the
 * front answers 502 without one, which counts as up).
 *
 *   ./scripts/atproto-dev/start.sh && bun scripts/atproto-dev/check.ts
 *
 * The lexicons are checked the way a sign-in meets them: an OAuth pushed authorization request
 * (PAR) for `include:space.dogpark.authFull include:org.atgrp.authParticipate`, from a loopback
 * client, which the PDS accepts only if it can resolve both permission sets; and one for a set
 * nobody published, which it must refuse with "Unable to resolve Lexicon schema".
 */

import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const here = dirname(fileURLToPath(import.meta.url));
const net = JSON.parse(readFileSync(join(here, '.data/network.json'), 'utf8')) as {
	plc: string;
	pds: string;
	frontPort: number;
	frontCert: string;
	appHost: string;
	mail: string;
	groupHost: { url: string; image: string; inviteRequired: boolean };
	site: { did: string; didDocument: string };
	lexicons: { authority: string; handle: string; atgrp: string[] };
	serviceAccount: { did: string; handle: string };
};

let step = 0;
let failed = 0;
function check(ok: unknown, what: string, detail?: unknown) {
	step += 1;
	if (ok) console.log(`ok ${step} - ${what}`);
	else {
		failed += 1;
		console.log(`not ok ${step} - ${what}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
	}
}

async function json(url: string) {
	const res = await fetch(url).catch(() => null);
	return { status: res?.status ?? 0, body: res ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : {} };
}

check((await fetch(`${net.plc}/_health`).catch(() => null))?.ok, `PLC directory at ${net.plc}`);
const pdsHealth = await json(`${net.pds}/xrpc/_health`);
check(pdsHealth.status === 200, `PDS at ${net.pds} (${String(pdsHealth.body.version)})`);
const mailbox = await fetch(`${net.mail}?to=nobody@dogpark.test`).catch(() => null);
check(mailbox?.status === 404, `mailbox at ${net.mail}`);

// The front's certificate is the network's own; Node's https.request takes it as the CA.
const frontStatus = await new Promise<number>((resolve) => {
	const req = request(
		{ host: '127.0.0.1', port: net.frontPort, servername: net.appHost, path: '/healthz', headers: { host: `${net.appHost}:${net.frontPort}` }, ca: readFileSync(net.frontCert) },
		(res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		}
	);
	req.on('error', () => resolve(0));
	req.end();
});
check(frontStatus > 0, `https front at https://${net.appHost}:${net.frontPort} (answered ${frontStatus}${frontStatus === 502 ? ': no dev server behind it' : ''})`);

const host = await json(`${net.groupHost.url}/xrpc/_health`);
check(host.status === 200 && net.groupHost.image.includes(`:${String(host.body.version)}@`), `group host at ${net.groupHost.url}, version ${String(host.body.version)} as infra/groups pins`, host.body);
const described = await json(`${net.groupHost.url}/xrpc/com.atproto.server.describeServer`);
check(described.body.inviteCodeRequired === net.groupHost.inviteRequired, `the group host is ${net.groupHost.inviteRequired ? 'closed (founders only)' : 'open (GROUP_HOST_INVITE_REQUIRED=false)'}`, described.body);
const didDoc = await json(net.site.didDocument);
check(didDoc.body.id === net.site.did, `the site's DID document for ${net.site.did}`, didDoc.body);

// The account was created under another name and renamed (`app` is reserved). The PLC document
// is the truth; the PDS's own DID cache may show the old name for a while.
const resolved = await json(`${net.pds}/xrpc/com.atproto.identity.resolveHandle?handle=${net.serviceAccount.handle}`);
const plcDoc = await json(`${net.plc}/${net.serviceAccount.did}`);
check(
	resolved.body.did === net.serviceAccount.did && (plcDoc.body.alsoKnownAs as string[] | undefined)?.[0] === `at://${net.serviceAccount.handle}`,
	`the service account ${net.serviceAccount.handle} exists (${net.serviceAccount.did}) and its DID document names that handle`,
	{ resolved: resolved.body, alsoKnownAs: plcDoc.body.alsoKnownAs }
);
const service = await json(`${net.pds}/xrpc/com.atproto.repo.describeRepo?repo=${net.serviceAccount.did}`);
check(Array.isArray(service.body.collections) && service.body.collections.length === 0, 'and holds no records yet', service.body.collections);

const published = await json(`${net.pds}/xrpc/com.atproto.repo.listRecords?repo=${net.lexicons.authority}&collection=com.atproto.lexicon.schema&limit=100`);
const ids = new Set(((published.body.records ?? []) as Array<{ uri: string }>).map((r) => r.uri.split('/').pop()));
const wanted = readdirLexicons();
const missing = [...wanted, ...net.lexicons.atgrp].filter((id) => !ids.has(id));
check(missing.length === 0, `${net.lexicons.handle} holds the ${wanted.length} space.dogpark lexicons and ${net.lexicons.atgrp.length} org.atgrp copies`, missing);

function readdirLexicons(): string[] {
	const dir = join(here, '../../lexicons/space/dogpark');
	return [...new Bun.Glob('*.json').scanSync(dir)].map((f) => `space.dogpark.${f.replace(/\.json$/, '')}`);
}

/** A pushed authorization request for `scope` from a loopback client, with a DPoP proof. */
async function par(scope: string) {
	const redirect = 'http://127.0.0.1/callback';
	const clientId = `http://localhost?redirect_uri=${encodeURIComponent(redirect)}&scope=${encodeURIComponent(scope)}`;
	const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
	const jwk = await exportJWK(publicKey);
	const body = new URLSearchParams({
		client_id: clientId,
		response_type: 'code',
		redirect_uri: redirect,
		scope,
		state: crypto.randomUUID(),
		code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
		code_challenge_method: 'S256'
	});
	const send = async (nonce?: string) => {
		const proof = await new SignJWT({ htm: 'POST', htu: `${net.pds}/oauth/par`, jti: crypto.randomUUID(), ...(nonce ? { nonce } : {}) })
			.setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
			.setIssuedAt()
			.sign(privateKey);
		return fetch(`${net.pds}/oauth/par`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', dpop: proof }, body });
	};
	let res = await send();
	const nonce = res.headers.get('dpop-nonce');
	if (res.status === 400 && nonce) res = await send(nonce);
	return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const social = await par('atproto include:space.dogpark.authFull include:org.atgrp.authParticipate');
check(social.status === 201, 'the PDS resolves include:space.dogpark.authFull and include:org.atgrp.authParticipate (PAR accepted)', social.body);
const unknown = await par('atproto include:space.dogpark.authNobodyPublished');
check(
	unknown.status === 400 && String(unknown.body.error_description).includes('Unable to resolve Lexicon schema'),
	'and refuses a permission set nobody published (so the first check means something)',
	unknown.body
);

console.log(failed ? `\n${failed} of ${step} checks failed.` : `\nAll ${step} checks passed.`);
process.exit(failed ? 1 : 0);
