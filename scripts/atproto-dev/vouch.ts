/**
 * Proves the closed group host with the site vouching for its members, against the local network
 * (start.sh), the same way production is set up (infra/groups/fly.toml): INVITE_REQUIRED=true, and
 * FOUNDER_ISSUERS naming the site's did:web, whose DID document names the key the site signs with.
 * It plays the site itself (site-did.mjs signs with the key the network made for the site), so it
 * needs no dev server and nothing of the app.
 *
 *   DOGPARK_SITE_SERVES_DID=0 ./scripts/atproto-dev/start.sh      (the app is not there to serve it)
 *   bun scripts/atproto-dev/vouch.ts
 *
 * Two new accounts on the local PDS: one the site vouches for, one it does not. Calls to the host
 * go the way the site's gateway sends them, through the member's own PDS (`atproto-proxy`), and
 * also straight to the host with service auth. Prints one line per check and exits non-zero if any
 * failed. Every account is new (random suffix), so it can run again.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMISSION_LXM, didDocument, newPrivateJwk, signAdmission } from './site-did.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.ATPROTO_DEV_DATA || join(here, '.data');
const net = JSON.parse(readFileSync(join(dataDir, 'network.json'), 'utf8')) as {
	pds: string;
	groupHost: { url: string; did: string; handleDomain: string; inviteRequired: boolean };
	site: { did: string; didDocument: string; keyFile: string };
};
const siteKey = readFileSync(net.site.keyFile, 'utf8').trim();
const HOST = net.groupHost;

let step = 0;
let failed = 0;
function check(ok: unknown, what: string, detail?: unknown) {
	step += 1;
	if (ok) console.log(`ok ${step} - ${what}`);
	else {
		failed += 1;
		console.log(`not ok ${step} - ${what}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
	}
}

interface Answer {
	status: number;
	body: Record<string, unknown>;
}

async function call(url: string, init: RequestInit = {}): Promise<Answer> {
	const res = await fetch(url, init);
	const text = await res.text();
	let body: Record<string, unknown> = {};
	try {
		body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
	} catch {
		body = { text: text.slice(0, 200) };
	}
	return { status: res.status, body };
}

interface Person {
	did: string;
	handle: string;
	accessJwt: string;
}

/** The PDS is invite-only, as production's: an admin's code for each new account. */
async function inviteCode(): Promise<string> {
	const env = readFileSync(join(dataDir, 'app.env'), 'utf8');
	const password = /^PDS_ADMIN_PASSWORD='?([^'\n]*)'?$/m.exec(env)?.[1] ?? '';
	const out = await call(`${net.pds}/xrpc/com.atproto.server.createInviteCode`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`admin:${password}`).toString('base64')}` },
		body: JSON.stringify({ useCount: 1 })
	});
	if (out.status !== 200) throw new Error(`createInviteCode: ${out.status}`);
	return String(out.body.code);
}

async function newPerson(name: string): Promise<Person> {
	const suffix = Math.random().toString(36).slice(2, 8);
	const handle = `${name}${suffix}.pack.test`;
	const made = await call(`${net.pds}/xrpc/com.atproto.server.createAccount`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ handle, email: `${name}${suffix}@dogpark.test`, password: `vouch-${suffix}`, inviteCode: await inviteCode() })
	});
	if (made.status !== 200) throw new Error(`createAccount ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
	return { did: String(made.body.did), handle, accessJwt: String(made.body.accessJwt) };
}

/** A host method called as `who` through their own PDS, which signs service auth for them: how the site's gateway calls it. */
function viaPds(who: Person, nsid: string, body?: unknown): Promise<Answer> {
	return call(`${net.pds}/xrpc/${nsid}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: {
			authorization: `Bearer ${who.accessJwt}`,
			'atproto-proxy': `${HOST.did}#atgrp`,
			...(body === undefined ? {} : { 'content-type': 'application/json' })
		},
		body: body === undefined ? undefined : JSON.stringify(body)
	});
}

/** The same method called straight at the host, with a service-auth token from `who`'s PDS. */
async function direct(who: Person, nsid: string, body?: unknown): Promise<Answer> {
	const auth = await call(`${net.pds}/xrpc/com.atproto.server.getServiceAuth?aud=${encodeURIComponent(HOST.did)}&lxm=${nsid}`, {
		headers: { authorization: `Bearer ${who.accessJwt}` }
	});
	if (typeof auth.body.token !== 'string') throw new Error(`getServiceAuth ${nsid}: ${auth.status} ${JSON.stringify(auth.body)}`);
	return call(`${HOST.url}/xrpc/${nsid}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { authorization: `Bearer ${auth.body.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
}

const canCreate = async (who: Person) => {
	const viewer = await viaPds(who, 'org.atgrp.internal.getViewer');
	const me = viewer.body.actor as { canCreateGroup?: boolean } | undefined;
	return { status: viewer.status, canCreateGroup: me?.canCreateGroup, body: viewer.body };
};

const newGroup = (who: Person) => {
	const address = `vouch${Math.random().toString(36).slice(2, 8)}`;
	return { handle: `${address}${HOST.handleDomain}`, displayName: `Vouch check ${address}`, joinPolicy: 'approval', metaPublicRead: true };
};

const admission = (sub: string, overrides: Partial<{ iss: string; aud: string; ttl: number; now: number; privateJwk: string; lxm: string }> = {}) =>
	signAdmission({ privateJwk: siteKey, iss: net.site.did, aud: HOST.did, sub, ...overrides });

// ----- The host as the site sees it ---------------------------------------------------------------

const health = await call(`${HOST.url}/xrpc/_health`);
check(health.status === 200, `the group host answers its health check (${String(health.body.version)})`, health.body);
const described = await call(`${HOST.url}/xrpc/com.atproto.server.describeServer`);
check(described.body.inviteCodeRequired === true, 'the host is closed: it starts groups only for founders (inviteCodeRequired)', described.body);
if (described.body.inviteCodeRequired !== true) {
	console.log('Start the network closed (without GROUP_HOST_INVITE_REQUIRED=false) to run this.');
	process.exit(1);
}
const served = await call(net.site.didDocument);
check(
	JSON.stringify(served.body) === JSON.stringify(didDocument(net.site.did, siteKey)),
	`the site's DID document (${net.site.did}) names the site's key as #atproto, at ${net.site.didDocument}`,
	served.body
);

const vouched = await newPerson('vouched');
const outsider = await newPerson('outsider');

// ----- Someone the site has not vouched for --------------------------------------------------------

const before = await canCreate(outsider);
check(before.status === 200 && before.canCreateGroup === false, 'an account the site has not vouched for may not start a group (getViewer, which the console reads)', before);

const refusedViaPds = await viaPds(outsider, 'org.atgrp.internal.createGroup', newGroup(outsider));
check(refusedViaPds.status === 403 && refusedViaPds.body.error === 'NotAllowed', 'createGroup through its PDS, as the gateway calls it: 403 NotAllowed', refusedViaPds);

const refusedDirect = await direct(outsider, 'org.atgrp.internal.createGroup', newGroup(outsider));
check(refusedDirect.status === 403 && refusedDirect.body.error === 'NotAllowed', 'createGroup straight at the host with service auth: 403 NotAllowed', refusedDirect);

// The console's own way in is an invite code (none exist: no operator has made one) or an admission.
const code = await viaPds(outsider, 'org.atgrp.internal.redeemInviteCode', { code: 'localhost-2600-aaaaa-bbbbb' });
check(code.body.error === 'InvalidInviteCode', 'redeeming a made-up invite code (the console offers this): InvalidInviteCode', code);

const forAnother = await viaPds(outsider, 'org.atgrp.internal.redeemAdmission', { token: await admission(vouched.did) });
check(forAnother.body.error === 'AdmissionForAnother', "redeeming an admission the site signed for someone else (a copied link): AdmissionForAnother", forAnother);

const stranger = await viaPds(outsider, 'org.atgrp.internal.redeemAdmission', {
	token: await admission(outsider.did, { iss: 'did:web:stranger.dogpark.internal' })
});
check(stranger.body.error === 'InvalidAdmission', 'an admission from an issuer FOUNDER_ISSUERS does not name: InvalidAdmission', stranger);

const forged = await viaPds(outsider, 'org.atgrp.internal.redeemAdmission', {
	token: await admission(outsider.did, { privateJwk: await newPrivateJwk() })
});
check(forged.body.error === 'InvalidAdmission', "an admission naming the site but signed with another key: InvalidAdmission", forged);

const expired = await viaPds(outsider, 'org.atgrp.internal.redeemAdmission', {
	token: await admission(outsider.did, { now: Date.now() - 3_600_000 })
});
check(expired.body.error === 'InvalidAdmission', 'an admission that lapsed: InvalidAdmission', expired);

const otherHost = await viaPds(outsider, 'org.atgrp.internal.redeemAdmission', {
	token: await admission(outsider.did, { aud: 'did:web:groups.example.com' })
});
check(otherHost.body.error === 'InvalidAdmission', 'an admission for another host: InvalidAdmission', otherHost);

const otherMethod = await viaPds(outsider, 'org.atgrp.internal.redeemAdmission', {
	token: await admission(outsider.did, { lxm: 'org.atgrp.internal.createGroup' })
});
check(otherMethod.body.error === 'InvalidAdmission', 'an admission for another method: InvalidAdmission', otherMethod);

const after = await canCreate(outsider);
check(after.canCreateGroup === false, 'after all of that, the outsider still may not start a group', after);

// ----- Someone the site vouches for ------------------------------------------------------------------

const vouchedBefore = await canCreate(vouched);
check(vouchedBefore.canCreateGroup === false, 'before the site vouches, the member may not start a group either', vouchedBefore);

const token = await admission(vouched.did);
const header = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString()) as Record<string, unknown>;
const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as Record<string, unknown>;
check(
	header.alg === 'ES256' && claims.iss === net.site.did && claims.aud === HOST.did && claims.sub === vouched.did && claims.lxm === ADMISSION_LXM && Number(claims.exp) - Number(claims.iat) === 600,
	'the site signs an admission: ES256, iss = the site, aud = the host, sub = the member, lxm = redeemAdmission, ten minutes',
	{ header, claims }
);

const redeemed = await viaPds(vouched, 'org.atgrp.internal.redeemAdmission', { token });
check(redeemed.status === 200 && redeemed.body.issuer === net.site.did, 'the member redeems it through their PDS: the host answers the site as issuer', redeemed);

const again = await viaPds(vouched, 'org.atgrp.internal.redeemAdmission', { token: await admission(vouched.did) });
check(again.status === 200 && again.body.issuer === net.site.did, 'redeeming a second admission changes nothing and still succeeds', again);

const vouchedAfter = await canCreate(vouched);
check(vouchedAfter.canCreateGroup === true, 'the member may now start a group (getViewer)', vouchedAfter);

const group = newGroup(vouched);
const created = await viaPds(vouched, 'org.atgrp.internal.createGroup', group);
check(created.status === 200 && typeof created.body.did === 'string', `the member starts a group through their PDS, as the gateway does (${group.handle})`, created);

const groupDid = String(created.body.did ?? '');
const shown = await call(`${HOST.url}/xrpc/org.atgrp.internal.getGroup?group=${encodeURIComponent(groupDid)}`);
check(shown.status === 200 && (shown.body.group as { handle?: string } | undefined)?.handle === group.handle, 'the host shows the new group at its address', shown);

const second = await direct(vouched, 'org.atgrp.internal.createGroup', newGroup(vouched));
check(second.status === 200 && typeof second.body.did === 'string', 'and a second one straight at the host with service auth (a founder stays one)', second);

const stillOut = await viaPds(outsider, 'org.atgrp.internal.createGroup', newGroup(outsider));
check(stillOut.status === 403 && stillOut.body.error === 'NotAllowed', 'the outsider is still refused after the member was admitted', stillOut);

console.log(failed ? `\n${failed} of ${step} checks failed.` : `\nAll ${step} checks passed.`);
process.exit(failed ? 1 : 0);
