/**
 * End-to-end check of the social space against real servers: the local network (start.sh), the
 * app's own dev server on it with the social space on and no DEV_AUTH, members signed in through
 * the site's own /login in the system Chrome (the PDS's sign-in and consent screens included), and
 * then every request made as those members over HTTP, with their session cookies, to /api/*.
 * Results are read back through the API and, where it matters, straight from the members' PDS and
 * the group host (as the service account, the way the reconciler reads). Nothing is mocked.
 *
 *   DOGPARK_APP_PORT=5183 DOGPARK_SITE_SERVES_DID=1 ./scripts/atproto-dev/start.sh
 *   bun scripts/dev-db.ts dogpark_dev_live                    (once: a dev database of its own)
 *   DATABASE_URL=postgres://…/dogpark_dev_live bun scripts/atproto-dev/social-e2e.ts
 *
 * The script runs the dev server itself (app-dev.sh, on the network's app port, which must be
 * free), twice: first with the social space off, so one member signs in the way everybody did
 * before it existed, then on for everything else. It stops the server when it is done. It does
 * not care which index is underneath (in memory or Postgres): it only reads what the API answers.
 * DATABASE_URL must be the dev server's database; the script reads the site's own tables there
 * (accounts, sessions, oauth_sessions, oauth_scope_refusals) and makes one person a site admin.
 *
 * Every account is new (random suffix), so it can run again on the same network. It uses the
 * network helper's two switches (see network.mjs): withdrawing the space.dogpark lexicons for a
 * while, so the PDS refuses the social permissions as production's will until they are
 * published, and making the PDS fetch the client metadata again, which stands in for the ten
 * minutes it otherwise caches it.
 *
 * Prints one line per check (`ok N - …` / `not ok N - …`) and exits non-zero if any failed.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer-core';
import { createSql } from '../../src/lib/server/db/client.ts';
import { NSID, POWER_PERMISSIONS, POWERS, SELF, spaceUri, tid, type Power, type SpaceRef } from '../../packages/shared/src/index.ts';
import { SOCIAL_SCOPES } from '../../packages/shared/src/oauth-scope.ts';
import { passwordAgent, type ActorAgent } from '../../packages/api/src/atproto/live/agents.ts';
import { GroupHost } from '../../packages/api/src/atproto/live/host.ts';
import { createSpaceReading, readGroupView, type SpaceReading } from '../../packages/api/src/atproto/live/read.ts';

const here = dirname(fileURLToPath(import.meta.url));
const net = JSON.parse(readFileSync(join(here, '.data/network.json'), 'utf8')) as {
	plc: string;
	pds: string;
	appPublicUrl: string;
	appHost: string;
	appPort: number;
	frontPort: number;
	helper?: string;
	groupHost: { url: string; did: string; handleDomain: string; inviteRequired: boolean };
	site: { did: string; didDocument: string };
	serviceAccount: { did: string; handle: string; password: string };
};
const APP = net.appPublicUrl;
const APP_HOST = new URL(APP).host;
const FRONT = `https://127.0.0.1:${net.frontPort}`;
const HELPER = net.helper ?? 'http://127.0.0.1:2584';
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('Set DATABASE_URL to the database the dev server should use.');
const sql = createSql(DATABASE_URL, { max: 2 });
const siteKeyD = (JSON.parse(readFileSync(join(here, '.data/site-did.jwk.json'), 'utf8')) as { d: string }).d;

const started = Date.now();
const suffix = Math.random().toString(36).slice(2, 7);

// ----- Reporting ----------------------------------------------------------------------------------

let step = 0;
let failed = 0;
function check(ok: unknown, what: string, detail?: unknown) {
	step += 1;
	if (ok) console.log(`ok ${step} - ${what}`);
	else {
		failed += 1;
		console.log(`not ok ${step} - ${what}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 600)}`}`);
	}
	return Boolean(ok);
}

/** A part of the run. One that throws is reported and the run goes on with the next. */
async function section(name: string, fn: () => Promise<void>) {
	console.log(`# ${name}`);
	try {
		await fn();
	} catch (e) {
		failed += 1;
		step += 1;
		console.log(`not ok ${step} - ${name} stopped: ${e instanceof Error ? e.message : String(e)}`);
		if (process.env.E2E_DEBUG && e instanceof Error) console.log(e.stack);
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether a sign-in came back to `path`. */
const arrived = (url: URL, path: string) => url.pathname === path;

/** Polls `probe` until it answers truthy, or `ms` passes. Answers the last result. */
async function until<T>(probe: () => Promise<T>, ms = 20_000, every = 400): Promise<T> {
	const deadline = Date.now() + ms;
	let last = await probe();
	while (!last && Date.now() < deadline) {
		await sleep(every);
		last = await probe();
	}
	return last;
}

// ----- The dev server -----------------------------------------------------------------------------

let app: ChildProcess | null = null;
const appLog: string[] = [];

async function healthz(): Promise<string> {
	try {
		const res = await fetch(`http://127.0.0.1:${net.appPort}/healthz`, { signal: AbortSignal.timeout(5000) });
		return res.ok ? await res.text() : '';
	} catch {
		return '';
	}
}

async function startApp(social: boolean) {
	if (await healthz()) throw new Error(`Something already answers on port ${net.appPort}. Stop that dev server first.`);
	app = spawn('sh', [join(here, 'app-dev.sh')], {
		env: { ...process.env, SOCIAL_ENABLED: social ? '1' : '0', DEV_AUTH: '0', DATABASE_URL },
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const keep = (chunk: Buffer) => {
		for (const line of chunk.toString().split('\n')) if (line.trim()) appLog.push(line);
	};
	app.stdout?.on('data', keep);
	app.stderr?.on('data', keep);
	const wanted = social ? 'social: ready' : 'social: off';
	const status = await until(async () => {
		const text = await healthz();
		if (text.includes('social: failed')) throw new Error(`The social space failed to start:\n${appLog.slice(-20).join('\n')}`);
		return text.includes(wanted) ? text : '';
	}, 90_000, 500);
	if (!status) throw new Error(`The dev server did not come up (${wanted}):\n${appLog.slice(-20).join('\n')}`);
}

async function stopApp() {
	const running = app;
	app = null;
	if (!running?.pid) return;
	try {
		process.kill(-running.pid, 'SIGTERM');
	} catch {
		return;
	}
	await until(async () => !(await healthz()), 10_000, 200);
	try {
		process.kill(-running.pid, 'SIGKILL');
	} catch {
		// Gone already.
	}
}

/** Lines the dev server logged since `from`. */
const logSince = (from: number) => appLog.slice(from);

// ----- HTTP to the site, as a member --------------------------------------------------------------

interface Member {
	name: string;
	handle: string;
	password: string;
	did: string;
	email: string;
	cookie: string;
	context?: BrowserContext;
	/** A password session at their PDS: "another app" writing for them, and reading what is there. */
	agent?: ActorAgent;
}

interface Answer {
	status: number;
	// The API's answers are checked field by field below; `any` keeps those checks short.
	body: any;
	text: string;
}

const insecure = { tls: { rejectUnauthorized: false } } as RequestInit;

/** A request to the site through the network's https front, as `who` (or signed out). */
async function site(who: Member | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Answer> {
	const headers: Record<string, string> = { host: APP_HOST, origin: APP, accept: 'application/json', ...extra };
	// https, so the host-only `__Host-` cookie (src/lib/server/core/cookie-rules.ts).
	if (who?.cookie) headers.cookie = `__Host-dp_session=${who.cookie}`;
	let payload: string | undefined;
	if (body !== undefined) {
		if (typeof body === 'string') payload = body;
		else {
			payload = JSON.stringify(body);
			headers['content-type'] = 'application/json';
		}
	}
	const res = await fetch(`${FRONT}${path}`, { method, headers, body: payload, redirect: 'manual', ...insecure });
	const text = await res.text();
	let parsed: unknown = null;
	try {
		parsed = text ? JSON.parse(text) : null;
	} catch {
		parsed = null;
	}
	return { status: res.status, body: parsed, text };
}

const api = (who: Member | null, method: string, path: string, body?: unknown) => site(who, method, path, body);
const q = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

// ----- The PDS and the group host, as they are ---------------------------------------------------

async function xrpc(nsid: string, body: unknown, token?: string) {
	const res = await fetch(`${net.pds}/xrpc/${nsid}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(body)
	});
	const json = (await res.json()) as Record<string, unknown>;
	if (!res.ok) throw new Error(`${nsid}: ${res.status} ${JSON.stringify(json)}`);
	return json;
}

async function newMember(name: string): Promise<Member> {
	const handle = `${name}${suffix}.test`;
	const email = `${name}${suffix}@dogpark.test`;
	const password = `e2e-${name}-${suffix}`;
	const made = await xrpc('com.atproto.server.createAccount', { handle, email, password });
	return { name, handle, password, did: String(made.did), email, cookie: '' };
}

async function agentOf(m: Member): Promise<ActorAgent> {
	m.agent ??= await passwordAgent(net.pds, m.handle, m.password);
	return m.agent;
}

/** A query to `m`'s own PDS with their password session. */
async function pdsQuery(m: Member, nsid: string, params: Record<string, string>) {
	const agent = await agentOf(m);
	const res = await agent.fetchHandler(`/xrpc/${nsid}${q(params)}`, { method: 'GET' });
	return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

/** A write to `m`'s own repo in a space, as another app would make it: straight to their PDS. */
async function pdsWrite(m: Member, nsid: string, body: Record<string, unknown>) {
	const agent = await agentOf(m);
	const res = await agent.fetchHandler(`/xrpc/${nsid}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const json = (await res.json().catch(() => ({}))) as Record<string, any>;
	if (!res.ok) throw new Error(`${nsid}: ${res.status} ${JSON.stringify(json)}`);
	return json;
}

/** The records `m` holds in a space, read from their PDS. */
async function recordsAt(m: Member, space: SpaceRef, collection: string): Promise<{ rkey: string; value: Record<string, any> }[]> {
	const out = await pdsQuery(m, 'com.atproto.space.listRecords', { space: spaceUri(space), repo: m.did, collection, limit: '100' });
	return Array.isArray(out.body.records) ? out.body.records : [];
}

let service: ActorAgent;
let reading: SpaceReading;
const host = new GroupHost(net.groupHost.url, net.groupHost.did, Date.now);
/** A group as the group host has it, read as the service account (the way the reconciler reads). */
const hostView = (groupDid: string) => readGroupView(host, service, reading, groupDid);

const boardOf = (g: string): SpaceRef => ({ authority: g, type: NSID.boardSpace, skey: SELF });
const eventsOf = (g: string): SpaceRef => ({ authority: g, type: NSID.eventsSpace, skey: SELF });
const membersOf = (g: string): SpaceRef => ({ authority: g, type: NSID.atgrpMembers, skey: SELF });
const metaOf = (g: string): SpaceRef => ({ authority: g, type: NSID.atgrpMeta, skey: SELF });

// ----- Signing in through the site, in a browser ---------------------------------------------------

let browser: Browser | undefined;

async function clickButton(page: Page, label: RegExp): Promise<boolean> {
	for (const button of await page.$$('button')) {
		const text = await button.evaluate((el) => (el.textContent ?? '').trim());
		if (label.test(text) && (await button.isVisible())) {
			await button.click();
			return true;
		}
	}
	return false;
}

/**
 * Signs `m` in from /login (already signed in or not) and waits until the browser is back on the
 * site. At the PDS: the password when it asks, then the consent screen. Answers the first page the
 * site sent the browser back to: where the callback redirected, before the social layout moves
 * someone who has not onboarded on to /onboarding (it brings them back afterwards).
 */
async function signIn(m: Member, returnTo: string): Promise<URL> {
	if (!browser) throw new Error('The browser is not running.');
	m.context ??= await browser.createBrowserContext();
	const page = await m.context.newPage();
	try {
		await page.setBypassServiceWorker(true);
		await page.goto(`${APP}/login?returnTo=${encodeURIComponent(returnTo)}`, { waitUntil: 'networkidle0' });
		await page.$eval('input[name="handle"]', (el) => ((el as HTMLInputElement).value = ''));
		await page.type('input[name="handle"]', m.handle);
		await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('form[action="?/signin"] button')]);
		if (page.url().startsWith(APP)) {
			const said = await page.evaluate(() => document.querySelector('[role="alert"]')?.textContent ?? document.body.innerText.slice(0, 300));
			throw new Error(`/login did not send ${m.handle} to the PDS: ${said}`);
		}
		let back: string | null = null;
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame() && back === null && frame.url().startsWith(APP)) back = frame.url();
		});
		const deadline = Date.now() + 45_000;
		let typed = false;
		while (!page.url().startsWith(APP)) {
			if (Date.now() > deadline) throw new Error(`Stuck at ${page.url()}: ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`);
			const password = await page.$('input[type="password"]');
			if (!typed && password && (await password.isVisible())) {
				await password.type(m.password);
				typed = true;
				await clickButton(page, /^(sign in|next|continue)$/i);
			} else if (!(await clickButton(page, /^(accept|authorize|allow)$/i))) {
				// An account chooser on a second sign-in: pick this account.
				const picked = await page.evaluate((handle) => {
					const el = [...document.querySelectorAll('button, [role="button"], a')].find((e) => (e.textContent ?? '').includes(handle));
					if (el) (el as HTMLElement).click();
					return Boolean(el);
				}, m.handle);
				if (!picked) await sleep(300);
			}
			await page.waitForNetworkIdle({ idleTime: 250, timeout: 5_000 }).catch(() => undefined);
		}
		await page.waitForNetworkIdle({ idleTime: 300, timeout: 15_000 }).catch(() => undefined);
		const cookie = (await m.context.cookies()).find((c) => c.name === '__Host-dp_session');
		if (!cookie) throw new Error(`${m.handle} came back with no session cookie (${page.url()})`);
		m.cookie = cookie.value;
		return new URL(back ?? page.url());
	} finally {
		await page.close();
	}
}

// ----- Database (the site's own tables, not the index) --------------------------------------------

const accountRow = async (did: string) =>
	(await sql<{ id: string; isSuspended: boolean }[]>`SELECT id, is_suspended FROM accounts WHERE did = ${did}`)[0];
const hasOAuth = async (did: string) => (await sql`SELECT 1 FROM oauth_sessions WHERE did = ${did}`).length > 0;
const refused = async (did: string) => (await sql`SELECT 1 FROM oauth_scope_refusals WHERE did = ${did}`).length > 0;

async function helper(path: string): Promise<Record<string, unknown>> {
	const res = await fetch(`${HELPER}${path}`, { method: 'POST' });
	const body = (await res.json()) as Record<string, unknown>;
	if (!res.ok) throw new Error(`helper ${path}: ${res.status} ${JSON.stringify(body)}`);
	return body;
}

// ===================================================================================================

const old = await newMember('old');
const stale = await newMember('stale');
const eve = await newMember('eve');
const ann = await newMember('ann');
const ben = await newMember('ben');
const cat = await newMember('cat');
const dan = await newMember('dan');

let open = '';
let closed = '';

try {
	service = await passwordAgent(net.pds, net.serviceAccount.handle, net.serviceAccount.password);
	reading = createSpaceReading(service, net.plc, true, fetch);
	browser = await puppeteer.launch({
		executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		headless: true,
		acceptInsecureCerts: true,
		args: [`--host-resolver-rules=MAP ${net.appHost} 127.0.0.1`]
	});

	// ── Before the social space: someone signs in the way everybody did ─────────────────────────────
	await section('the site with the social space off', async () => {
		await startApp(false);
		// The PDS caches client metadata for ten minutes. Have it hold this version, as it would have
		// on the day the switch is turned on.
		const cached = await helper('/client-metadata/refresh');
		const meta = await site(null, 'GET', '/oauth/client-metadata.json');
		check(meta.status === 200 && !String(meta.body?.scope).includes('include:') && cached.scope === meta.body?.scope, 'with it off, the client metadata declares no social scope, and the PDS holds that version', { meta: meta.body?.scope, cached });
		const landed = await signIn(old, '/account');
		check(landed.pathname === '/account', `${old.handle} signs in with the social space off`, landed.href);
		check(await hasOAuth(old.did), 'and the site keeps their OAuth session');
		check((await api(old, 'GET', '/api/me')).status === 404, 'the social API is not there at all (404)');
		await stopApp();
	});

	await section('the site with the social space on', async () => {
		await startApp(true);
		const meta = await site(null, 'GET', '/oauth/client-metadata.json');
		const declared = String(meta.body?.scope ?? '').split(' ');
		check(SOCIAL_SCOPES.every((s) => declared.includes(s)) && declared.includes('rpc:org.atgrp.internal.redeemAdmission?aud=*'), 'the client metadata declares the social scopes, redeemAdmission among them', meta.body?.scope);
		const did = await site(null, 'GET', '/.well-known/did.json');
		check(did.status === 200 && did.body?.id === net.site.did && did.body?.verificationMethod?.[0]?.id === `${net.site.did}#atproto`, `the site serves its DID document (${net.site.did}), no sign-in needed`, did.body);
		const head = await fetch(`${FRONT}/.well-known/did.json`, { headers: { host: APP_HOST, cookie: '' }, ...insecure });
		check(/public/.test(head.headers.get('cache-control') ?? '') && head.headers.get('content-type')?.startsWith('application/json'), 'as a public, cacheable JSON document', Object.fromEntries(head.headers));
	});

	// ── A PDS that still has the old client metadata ─────────────────────────────────────────────────
	await section('the PDS still holds the metadata from before the switch', async () => {
		const mark = appLog.length;
		const landed = await signIn(stale, '/account');
		check(landed.pathname === '/account', `${stale.handle} still signs in on the next rung`, landed.href);
		check(logSince(mark).some((l) => l.includes('holds old client metadata')), 'because the PDS refused the social scope as not declared in its cached copy of the metadata', logSince(mark).filter((l) => l.includes('[auth]')));
		check(!(await refused(stale.did)), 'and is not recorded as refused: their server never said no to the social permissions');
		const me = await api(stale, 'GET', '/api/me');
		check(me.status === 403 && me.body?.error === 'SocialConsentNeeded', 'so the API asks them to sign in again (403 SocialConsentNeeded), not "unsupported"', me.body);
		// Ten minutes pass at the PDS.
		const fresh = await helper('/client-metadata/refresh');
		check(String(fresh.scope).includes('include:space.dogpark.authFull'), 'the PDS fetches the metadata again (standing in for its ten-minute cache)', fresh);
		const again = await signIn(stale, '/home');
		check(arrived(again, '/home') && (await api(stale, 'GET', '/api/me')).status === 200, 'signing in again now grants the social space', again.href);
	});

	// ── Sign-in with the social scopes ───────────────────────────────────────────────────────────────
	await section('signing in with the social scopes', async () => {
		const landed = await signIn(ann, '/home');
		check(arrived(landed, '/home'), `${ann.handle} signs in and lands on returnTo (or on onboarding first, which sends them on)`, landed.href);
		check(!(await refused(ann.did)), 'nothing is recorded as refused');
		const me = await api(ann, 'GET', '/api/me');
		check(me.status === 200 && me.body?.did === ann.did && me.body?.handle === ann.handle, 'GET /api/me is 200: the PDS granted the first rung', me.body);
		const inbox = await until(async () => {
			const got = await pdsQuery(ann, 'com.atproto.space.getSpace', { space: spaceUri({ authority: ann.did, type: NSID.atgrpInbox, skey: SELF }) });
			return got.status === 200 ? got : null;
		}, 15_000);
		check(inbox?.status === 200, 'their group inbox exists at their PDS after that first request', inbox?.body);
		const onboard = await api(ann, 'POST', '/api/me/onboarding', {});
		check(onboard.status === 200 && onboard.body?.onboarded === true, 'onboarding finishes', onboard.body);
		for (const m of [ben, cat, dan]) {
			await signIn(m, '/home');
			const done = await api(m, 'POST', '/api/me/onboarding', {});
			check(done.status === 200, `${m.handle} signs in and onboards`, done.body);
		}
		check((await api(null, 'GET', '/api/me')).status === 401, 'signed out, the API answers 401');
	});

	// ── The upgrade path ─────────────────────────────────────────────────────────────────────────────
	await section('a member whose grant predates the social space', async () => {
		const before = await api(old, 'GET', '/api/me');
		check(before.status === 403 && before.body?.error === 'SocialConsentNeeded', `${old.handle}, signed in while it was off, gets 403 SocialConsentNeeded`, before.body);
		check((await site(old, 'GET', '/account', undefined, { accept: 'text/html' })).status === 200, 'and the rest of the site works for them');
		const landed = await signIn(old, '/groups');
		check(arrived(landed, '/groups'), 'they sign in again through /login?returnTo=… and come back where they were (by way of onboarding, which they have not done)', landed.href);
		const after = await api(old, 'GET', '/api/me');
		check(after.status === 200 && after.body?.did === old.did, 'and are granted: GET /api/me is 200', after.body);
	});

	// ── A PDS that refuses the permission sets ─────────────────────────────────────────────────────
	await section('a PDS that cannot resolve the social permissions', async () => {
		await helper('/lexicons/dogpark?state=withdrawn');
		try {
			const landed = await signIn(eve, '/account');
			check(landed.pathname === '/account', `${eve.handle} still signs in, on the next rung, while the space.dogpark lexicons are not published`, landed.href);
			check(await refused(eve.did), 'the refusal is recorded (oauth_scope_refusals)');
			const me = await api(eve, 'GET', '/api/me');
			check(me.status === 403 && me.body?.error === 'SocialUnsupported', 'the API answers 403 SocialUnsupported', me.body);
			const account = await site(eve, 'GET', '/account', undefined, { accept: 'text/html' });
			check(account.status === 200 && account.text.includes(eve.handle), 'and the rest of the site works: /account', { account: account.status });
		} finally {
			await helper('/lexicons/dogpark?state=published');
		}
		await signIn(eve, '/home');
		check(!(await refused(eve.did)) && (await api(eve, 'GET', '/api/me')).status === 200, 'once they are published, signing in again grants it and clears the refusal');
	});

	// ── Groups on a closed host ──────────────────────────────────────────────────────────────────────
	await section('starting groups on the closed host', async () => {
		check(net.groupHost.inviteRequired, 'the group host is closed (founders only)');
		const free = await api(ann, 'GET', `/api/groups/check-address${q({ address: `park${suffix}` })}`);
		check(free.status === 200 && free.body?.available === true && free.body?.handle === `park${suffix}${net.groupHost.handleDomain}`, 'the address is free', free.body);
		const mark = appLog.length;
		const made = await api(ann, 'POST', '/api/groups', { name: 'Bernal Onions', address: `park${suffix}`, description: 'Onions of Bernal Heights', visibility: 'public', joinPolicy: 'open', listed: true });
		check(made.status === 200 && made.body?.group?.did?.startsWith('did:'), `${ann.handle}, not yet a founder, starts a public open group`, made.body);
		open = made.body?.group?.did ?? '';
		const admitted = logSince(mark).filter((l) => l.includes('member admitted as a founder'));
		check(admitted.length === 1 && admitted[0]!.includes(ann.did) && admitted[0]!.includes(net.site.did), 'the site vouched for them once, through their PDS, and the host named the site as issuer', admitted);
		const mark2 = appLog.length;
		const second = await api(ann, 'POST', '/api/groups', { name: 'Secret Onions', address: `pack${suffix}`, visibility: 'private', joinPolicy: 'approval', listed: false });
		check(second.status === 200, 'a second group, private and by approval', second.body);
		closed = second.body?.group?.did ?? '';
		check(!logSince(mark2).some((l) => l.includes('member admitted as a founder') || l.includes('redeemAdmission')), 'and no vouching the second time: a founder stays one');
		const taken = await api(ann, 'GET', `/api/groups/check-address${q({ address: `park${suffix}` })}`);
		check(taken.body?.available === false, 'the address is now taken', taken.body);
		const bad = await api(ann, 'GET', `/api/groups/check-address${q({ address: 'No Spaces!' })}`);
		check(bad.status === 400, 'an address that is not a DNS label is refused (400)', bad.body);

		const v = await hostView(open);
		const uris = new Set(v ? [...v.policies.keys()] : []);
		check(
			[boardOf(open), eventsOf(open), membersOf(open), metaOf(open)].every((s) => uris.has(spaceUri(s))),
			'on the host it has the meta, members, space.dogpark.board and space.dogpark.events spaces',
			[...uris]
		);
		const svc = v?.state.members.find((m) => m.did === net.serviceAccount.did);
		check(svc?.roles.includes('dogpark-app') && svc.confirmed && v?.state.roles.find((r) => r.roleId === 'dogpark-app')?.isBot, 'the service account holds the dogpark-app bot role and has confirmed', svc);
		check(v?.state.members.find((m) => m.did === ann.did)?.roles.includes('admin'), `${ann.handle} is its admin`);
		const preview = await api(ann, 'GET', `/api/groups/${open}`);
		check(preview.status === 200 && preview.body?.group?.memberCount === 1 && preview.body?.viewer?.status === 'member', 'the API counts one member: the service account is not counted', preview.body);
		check((await api(ann, 'GET', `/api/groups/${encodeURIComponent(`park${suffix}${net.groupHost.handleDomain}`)}`)).body?.group?.did === open, 'the group opens by its handle too');

		const edited = await api(ann, 'PATCH', `/api/groups/${open}`, { name: 'Bernal Hill Onions', description: 'Now with a hill' });
		const afterEdit = await hostView(open);
		check(edited.status === 200 && afterEdit?.state.displayName === 'Bernal Hill Onions' && afterEdit.state.description === 'Now with a hill', 'editing its name and description reaches the host', { edited: edited.body, host: afterEdit?.state.displayName });
		check((await api(ann, 'GET', `/api/groups/${open}`)).body?.group?.name === 'Bernal Hill Onions', 'and the API');

		const priv = await api(ann, 'PATCH', `/api/groups/${open}`, { visibility: 'private', joinPolicy: 'invite' });
		const pv = await hostView(open);
		check(priv.status === 200 && pv?.state.boardPublic === false && pv.state.joinPolicy === 'invite', 'making it private and invite-only changes the board policy and the join policy on the host', { board: pv?.state.boardPublic, join: pv?.state.joinPolicy });
		const back = await api(ann, 'PATCH', `/api/groups/${open}`, { visibility: 'public', joinPolicy: 'open' });
		const bv = await hostView(open);
		check(back.status === 200 && bv?.state.boardPublic === true && bv.state.joinPolicy === 'open', 'and back to public and open', { board: bv?.state.boardPublic, join: bv?.state.joinPolicy });
		const preview2 = await api(ann, 'GET', `/api/groups/${open}`);
		check(preview2.body?.group?.visibility === 'public' && preview2.body?.group?.joinPolicy === 'open', 'the API agrees', preview2.body?.group);
	});

	// ── Joining ──────────────────────────────────────────────────────────────────────────────────────
	await section('joining', async () => {
		const join = await api(ben, 'POST', `/api/groups/${open}/join`, {});
		check(join.status === 200 && join.body?.status === 'admitted', `${ben.handle} joins the open group`, join.body);
		const hv = await hostView(open);
		check(hv?.state.members.find((m) => m.did === ben.did)?.confirmed, 'the host has the membership and their own confirmation');
		check((await recordsAt(ben, membersOf(open), NSID.atgrpConfirmation)).length === 1, 'the confirmation is in their own repo on their PDS');
		check((await api(ben, 'GET', `/api/groups/${open}`)).body?.viewer?.status === 'member', 'the API says member');

		const ask = await api(cat, 'POST', `/api/groups/${closed}/join`, { message: 'Let me in' });
		check(ask.status === 200 && ask.body?.status === 'pending', `${cat.handle} asks to join the approval group: pending`, ask.body);
		const waiting = await api(ann, 'GET', `/api/groups/${closed}/join-requests`);
		check(waiting.body?.requests?.some((r: any) => r.member?.did === cat.did && r.message === 'Let me in'), 'the admin sees the request, read from the host', waiting.body);
		const never = await api(ann, 'POST', `/api/groups/${closed}/join-requests/decide`, { memberDid: dan.did, approve: true });
		check(never.status === 404 && !(await hostView(closed))?.state.members.some((m) => m.did === dan.did), 'approving someone who never asked is refused (404) and makes no member', never.body);
		const approve = await api(ann, 'POST', `/api/groups/${closed}/join-requests/decide`, { memberDid: cat.did, approve: true });
		check(approve.status === 200, 'the admin approves', approve.body);
		const cv = await hostView(closed);
		check(cv?.state.members.find((m) => m.did === cat.did)?.confirmed, 'and the confirmation was written with the joiner’s stored session', cv?.state.members.find((m) => m.did === cat.did));
		check((await api(cat, 'GET', `/api/groups/${closed}`)).body?.viewer?.status === 'member', 'the joiner is a member');

		const invite = await api(ann, 'POST', `/api/groups/${closed}/invites`, { did: ben.did, message: 'Come along' });
		check(invite.status === 200 && (await api(ben, 'GET', `/api/groups/${closed}`)).body?.viewer?.status === 'invited', `inviting ${ben.handle}: invited`, invite.body);
		const accept = await api(ben, 'POST', '/api/invites/respond', { groupDid: closed, accept: true });
		check(accept.status === 200 && accept.body?.status === 'admitted' && (await hostView(closed))?.state.members.find((m) => m.did === ben.did)?.confirmed, 'they accept and are a confirmed member', accept.body);

		await api(ann, 'POST', `/api/groups/${closed}/invites`, { did: dan.did });
		const revoke = await api(ann, 'DELETE', `/api/groups/${closed}/invites${q({ did: dan.did })}`);
		const late = await api(dan, 'POST', '/api/invites/respond', { groupDid: closed, accept: true });
		check(revoke.status === 200 && late.status === 404, 'an invite taken back can no longer be accepted (404)', { revoke: revoke.body, late: late.body });
		await api(ann, 'POST', `/api/groups/${closed}/invites`, { did: dan.did });
		const decline = await api(dan, 'POST', '/api/invites/respond', { groupDid: closed, accept: false });
		// The group is private and unlisted: to someone with no invite it does not exist.
		check(decline.body?.status === 'declined' && (await api(dan, 'GET', `/api/groups/${closed}`)).status === 404, 'declining leaves them outside; the unlisted private group is a 404 to them', decline.body);

		const leave = await api(ben, 'POST', `/api/groups/${closed}/leave`, {});
		check(leave.status === 200 && !(await hostView(closed))?.state.members.some((m) => m.did === ben.did), `${ben.handle} leaves; the host no longer has them`, leave.body);
		check((await recordsAt(ben, membersOf(closed), NSID.atgrpConfirmation)).length === 0, 'and their confirmation is gone from their repo');

		for (const m of [cat, dan]) await api(m, 'POST', `/api/groups/${open}/join`, {});
		const removed = await api(ann, 'DELETE', `/api/groups/${open}/members${q({ memberDid: dan.did })}`);
		check(removed.status === 200 && !(await hostView(open))?.state.members.some((m) => m.did === dan.did), `removing ${dan.handle}`, removed.body);
		// They joined a moment ago, so the pass the host's notice of that join started may still be
		// reading: it must not put them back (it did, before the reconciler ran again after making a
		// row; see reconciler.test.ts). A pass takes well under the wait below.
		await sleep(2000);
		check((await api(dan, 'GET', `/api/groups/${open}`)).body?.viewer?.status === 'none', 'they are no longer a member, and are not put back by a pass that read before');
		const count = (await api(ann, 'GET', `/api/groups/${open}`)).body?.group?.memberCount;
		check(count === 3, 'the open group counts ann, ben and cat', count);
	});

	// ── Roles and powers ─────────────────────────────────────────────────────────────────────────────
	const roleIds: Partial<Record<Power, string>> = {};
	await section('roles and powers', async () => {
		const names: Record<Power, string> = { manageGroup: 'Runners', manageMembers: 'Doorkeepers', moderate: 'Moderators', manageChannels: 'Channel keepers', manageEvents: 'Event hosts' };
		for (const power of POWERS) {
			const made = await api(ann, 'PUT', `/api/groups/${open}/roles`, { name: names[power], color: 'mint', emoji: '🧅', powers: [power], canAssign: [] });
			if (made.status === 200) roleIds[power] = made.body.roleId;
			else check(false, `a role with ${power}`, made.body);
		}
		const hv = await hostView(open);
		check(
			POWERS.every((p) => {
				const role = hv?.state.roles.find((r) => r.roleId === roleIds[p]);
				return role && POWER_PERMISSIONS[p].every((perm) => role.permissions.includes(perm));
			}),
			'a role for each of the five powers, each carrying that power’s permissions on the host',
			hv?.state.roles.map((r) => [r.roleId, r.permissions.length])
		);
		const flair = new Map<string, unknown>();
		for await (const r of reading.records(boardOf(open))) if (r.ref.repo === open && r.ref.collection === NSID.flair) flair.set(r.ref.rkey, r.value);
		check(
			POWERS.every((p) => (flair.get(roleIds[p] ?? '') as { color?: string } | undefined)?.color === 'mint'),
			'each role’s flair is a record the group holds on its board',
			[...flair.keys()]
		);
		const assign = await api(ann, 'PUT', `/api/groups/${open}/members/roles`, { memberDid: ben.did, roles: [roleIds.manageEvents!] });
		check(assign.status === 200 && (await hostView(open))?.state.members.find((m) => m.did === ben.did)?.roles.includes(roleIds.manageEvents!), `giving ${ben.handle} the event hosts role reaches the host`, assign.body);
		const benView = await api(ben, 'GET', `/api/groups/${open}`);
		check(benView.body?.viewer?.powers?.includes('manageEvents'), 'and the API gives them that power', benView.body?.viewer);
		const ev = (await hostView(open))?.policies.get(spaceUri(eventsOf(open)));
		check(JSON.stringify(ev ?? {}).includes(roleIds.manageEvents!), 'the events space’s policy names the role, so its holders may write as the group', ev);
		const asGroup = await api(ben, 'POST', '/api/events', { groupDid: open, name: 'Onion walk', startsAt: new Date(Date.now() + 86_400_000).toISOString(), timezone: 'America/Los_Angeles', showAttendees: true, shareable: true });
		check(asGroup.status === 200 && asGroup.body?.uri?.includes(`/${open}/${NSID.event}/`), `${ben.handle} (manageEvents) writes an event as the group`, asGroup.body);
		const refusedEvent = await api(cat, 'POST', '/api/events', { groupDid: open, name: 'Not allowed', startsAt: new Date(Date.now() + 86_400_000).toISOString(), timezone: 'UTC', showAttendees: true, shareable: false });
		check(refusedEvent.status === 403, `${cat.handle} (no such power) cannot (403)`, refusedEvent.body);
		const mods = await api(ann, 'PUT', `/api/groups/${open}/members/roles`, { memberDid: cat.did, roles: [roleIds.moderate!] });
		check(mods.status === 200 && (await api(cat, 'GET', `/api/groups/${open}`)).body?.viewer?.powers?.includes('moderate'), `${cat.handle} is made a moderator`, mods.body);
	});

	// ── Content in members' own repos ────────────────────────────────────────────────────────────────
	let post = '';
	await section('posts, comments and polls', async () => {
		const made = await api(ben, 'POST', '/api/posts', { groupDid: open, text: 'Who is at the hill?' });
		post = made.body?.uri ?? '';
		check(made.status === 200 && post.includes(`/${ben.did}/${NSID.post}/`), `${ben.handle} posts; the record is in their repo`, made.body);
		const atPds = await recordsAt(ben, boardOf(open), NSID.post);
		check(atPds.some((r) => r.value?.text === 'Who is at the hill?'), 'and their PDS holds it in the board space', atPds.map((r) => r.value?.text));
		const profile = async () => (await api(ann, 'GET', `/api/users/${ben.did}/profile`)).body as { posts?: { uri: string; text: string; editedAt: number; commentCount: number }[] } | null;
		check((await profile())?.posts?.some((p) => p.uri === post), 'the API shows it on their profile');

		const edit = await api(ben, 'PATCH', '/api/posts', { uri: post, text: 'Who is at the hill today?' });
		const shown = (await profile())?.posts?.find((p) => p.uri === post);
		check(edit.status === 200 && shown?.text === 'Who is at the hill today?' && shown.editedAt > 0, 'editing it', shown);
		check((await recordsAt(ben, boardOf(open), NSID.post)).some((r) => r.value?.text === 'Who is at the hill today?'), 'the edit is in their repo');

		const comment = await api(cat, 'POST', '/api/comments', { postUri: post, text: 'Me and my onion' });
		check(comment.status === 200 && (await recordsAt(cat, boardOf(open), NSID.comment)).length === 1, `${cat.handle} comments; the comment is in their repo`, comment.body);
		check((await profile())?.posts?.find((p) => p.uri === post)?.commentCount === 1, 'the post counts one comment');
		const editComment = await api(cat, 'PATCH', '/api/comments', { uri: comment.body?.uri, text: 'Me and two onions' });
		check(editComment.status === 200, 'editing the comment', editComment.body);
		const delComment = await api(cat, 'DELETE', `/api/comments${q({ uri: comment.body?.uri })}`);
		check(delComment.status === 200 && (await recordsAt(cat, boardOf(open), NSID.comment)).length === 0 && (await profile())?.posts?.find((p) => p.uri === post)?.commentCount === 0, 'deleting it: gone from their repo and the count', delComment.body);

		const poll = await api(ann, 'POST', '/api/posts', { groupDid: open, text: 'Red or white?', poll: { options: ['Red', 'White'] } });
		check(poll.status === 200, 'a poll', poll.body);
		const pollRecord = (await recordsAt(ann, boardOf(open), NSID.post)).find((r) => r.rkey === String(poll.body?.uri).split('/').pop());
		check(Array.isArray(pollRecord?.value?.poll?.options) && pollRecord!.value.poll.options.length === 2, 'its options are in the record', pollRecord?.value);
		const votes = [await api(ben, 'POST', '/api/posts/vote', { uri: poll.body?.uri, option: 0 }), await api(cat, 'POST', '/api/posts/vote', { uri: poll.body?.uri, option: 1 }), await api(ben, 'POST', '/api/posts/vote', { uri: poll.body?.uri, option: 1 })];
		check(votes.every((v) => v.status === 200), 'members vote, and change their vote', votes.map((v) => v.body));
		check((await api(ben, 'POST', '/api/posts/vote', { uri: poll.body?.uri, option: 5 })).status === 400, 'an option the poll does not have is refused');
		check((await api(dan, 'POST', '/api/posts/vote', { uri: poll.body?.uri, option: 0 })).status === 403, 'someone outside the group cannot vote');
	});

	await section('channels', async () => {
		const made = await api(ann, 'POST', '/api/channels', { groupDid: open, name: 'general' });
		const channelId = made.body?.channelId ?? '';
		check(made.status === 200 && channelId.startsWith(`at:space/${open}/${NSID.channelSpace}/`), 'the admin makes a channel', made.body);
		const hv = await hostView(open);
		check(hv?.state.channels.some((c) => spaceUri(c.space) === channelId) && hv?.policies.has(channelId), 'the host has its space');
		const said = await api(ben, 'POST', '/api/channels/messages', { channelId, text: 'Hello hill' });
		const skey = channelId.split('/').pop()!;
		const space: SpaceRef = { authority: open, type: NSID.channelSpace, skey };
		check(said.status === 200 && (await recordsAt(ben, space, NSID.message)).some((r) => r.value?.text === 'Hello hill'), `${ben.handle} writes in it; the message is in their repo`, said.body);
		const report = await api(cat, 'POST', '/api/reports', { groupDid: open, subject: said.body?.uri, reason: 'spam' });
		const queue = await api(ann, 'GET', `/api/groups/${open}/moderation/queue`);
		check(report.status === 200 && queue.body?.subjects?.some((s: any) => s.subject === said.body?.uri && s.excerpt.includes('Hello hill')), 'a report on it shows in the queue with the message the index holds', queue.body);
		const mods = await api(ann, 'PATCH', '/api/channels', { channelId, readRoles: [roleIds.moderate!] });
		const after = (await hostView(open))?.state.channels.find((c) => spaceUri(c.space) === channelId);
		check(mods.status === 200 && after?.readRoles.join() === roleIds.moderate, 'limiting it to moderators changes its policy on the host', after);
		check((await api(ben, 'POST', '/api/channels/messages', { channelId, text: 'still here?' })).status === 403, 'and a non-moderator can no longer write in it');
		const del = await api(ann, 'DELETE', `/api/channels${q({ channelId })}`);
		check(del.status === 200 && !(await hostView(open))?.state.channels.some((c) => spaceUri(c.space) === channelId), 'deleting it removes the space', del.body);
	});

	await section('events, RSVPs, tickets and check-in', async () => {
		const made = await api(ann, 'POST', '/api/events', {
			groupDid: open,
			name: 'Harvest night',
			description: 'Bring a bulb',
			startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
			timezone: 'America/Los_Angeles',
			location: { name: 'Bernal Hill', latitude: 37.7436, longitude: -122.414 },
			showAttendees: true,
			shareable: true,
			requiresApproval: true
		});
		const uri = made.body?.uri ?? '';
		check(made.status === 200, 'an event that needs approval', made.body);
		const events = await (async () => {
			const out: { uri: string; value: unknown }[] = [];
			for await (const r of reading.records(eventsOf(open))) out.push({ uri: r.uri, value: r.value });
			return out;
		})();
		check(events.some((e) => e.uri === uri && (e.value as { name?: string }).name === 'Harvest night'), 'the group holds it in its events space', events.map((e) => e.uri));
		const asked = await api(cat, 'POST', '/api/events/rsvp', { eventUri: uri, status: 'going' });
		check(asked.body?.status === 'requested' && asked.body?.ticketCode === null, `${cat.handle} asks to go: requested, no ticket yet`, asked.body);
		const yes = await api(ann, 'POST', '/api/events/rsvp/decide', { eventUri: uri, attendeeDid: cat.did, accept: true });
		const going = await api(cat, 'POST', '/api/events/rsvp', { eventUri: uri, status: 'going' });
		check(yes.status === 200 && going.body?.status === 'going' && typeof going.body?.ticketCode === 'string', 'the host approves: going, with a ticket', going.body);
		const checkin = await api(ben, 'POST', '/api/events/checkin', { code: going.body?.ticketCode, eventUri: uri });
		check(checkin.status === 200 && checkin.body?.attendee?.did === cat.did && checkin.body?.alreadyCheckedInAt === null, `${ben.handle} (manageEvents) checks them in at the door`, checkin.body);
		const twice = await api(ann, 'POST', '/api/events/checkin', { code: going.body?.ticketCode, eventUri: uri });
		check(twice.body?.alreadyCheckedInAt === checkin.body?.checkedInAt, 'a second scan says when they first came', twice.body);
		check((await api(dan, 'POST', '/api/events/checkin', { code: going.body?.ticketCode, eventUri: uri })).status === 403, 'someone who is not a host cannot check people in');
		const link = await api(ann, 'GET', `/api/events/share-link${q({ uri })}`);
		const token = String(link.body?.url ?? '').split('/').pop() ?? '';
		const shared = await api(null, 'GET', `/api/events/shared/${token}`);
		check(link.status === 200 && shared.status === 200 && shared.body?.event?.name === 'Harvest night' && shared.body?.viewer === null && shared.body?.event?.goingCount === 1, 'its shared link reads signed out', shared.body);
		const guest = await api(dan, 'POST', '/api/events/rsvp', { shareToken: token, status: 'interested' });
		check(guest.status === 200 && guest.body?.status === 'interested', `${dan.handle}, outside the group, answers through the link`, guest.body);
		const editEvent = await api(ben, 'PATCH', '/api/events', { uri, name: 'Harvest night (moved)' });
		check(editEvent.status === 200 && (await api(null, 'GET', `/api/events/shared/${token}`)).body?.event?.name === 'Harvest night (moved)', `${ben.handle} (manageEvents) edits the admin’s event`, editEvent.body);
	});

	await section('moderation', async () => {
		const second = await api(ben, 'POST', '/api/posts', { groupDid: open, text: 'Selling leashes' });
		const uri = second.body?.uri ?? '';
		const visible = async () => (await api(ann, 'GET', `/api/users/${ben.did}/profile`)).body?.posts?.some((p: { uri: string }) => p.uri === uri);
		check(second.status === 200 && (await visible()), 'a post to moderate');
		const hide = await api(cat, 'POST', '/api/moderation/hide', { uri, hidden: true });
		const labels: string[] = [];
		for await (const r of reading.records(boardOf(open))) if (r.ref.collection === NSID.label) labels.push(String((r.value as { uri?: string }).uri));
		check(hide.status === 200 && labels.includes(uri) && !(await visible()), `${cat.handle} (moderator) hides it: the group’s label is on the host, and the profile leaves it out`, hide.body);
		check((await api(ben, 'POST', '/api/moderation/hide', { uri, hidden: false })).status === 403, 'a member without the power cannot restore it');
		const restore = await api(cat, 'POST', '/api/moderation/hide', { uri, hidden: false });
		check(restore.status === 200 && (await visible()), 'restoring it', restore.body);
		const report2 = await api(ann, 'POST', '/api/reports', { groupDid: open, subject: uri, reason: 'spam', text: 'leashes' });
		const queue = await api(ann, 'GET', `/api/groups/${open}/moderation/queue`);
		check(report2.status === 200 && queue.body?.subjects?.some((s: any) => s.subject === uri && s.status === 'open' && s.excerpt.includes('leashes')), 'a member’s report shows in the queue, from the host', queue.body);
		const resolve = await api(ann, 'POST', '/api/moderation/resolve', { groupDid: open, subject: uri });
		const queue2 = await api(ann, 'GET', `/api/groups/${open}/moderation/queue`);
		check(resolve.status === 200 && queue2.body?.subjects?.some((s: any) => s.subject === uri && s.status === 'resolved'), 'and resolving it', queue2.body);
		const del = await api(ben, 'DELETE', `/api/posts${q({ uri })}`);
		check(del.status === 200 && !(await visible()) && !(await recordsAt(ben, boardOf(open), NSID.post)).some((r) => r.rkey === uri.split('/').pop()), 'deleting a post: gone from the API and the repo', del.body);
	});

	// ── The reconciler ───────────────────────────────────────────────────────────────────────────────
	await section('the reconciler', async () => {
		const profileText = async (rkey: string) =>
			(((await api(ann, 'GET', `/api/users/${ben.did}/profile`)).body?.posts ?? []) as { uri: string; text: string }[]).find((p) => p.uri.endsWith(`/${rkey}`))?.text;
		const notices = (from: number) => logSince(from).filter((l) => l.includes('/xrpc/com.atproto.space.notifySpaceUpdate') && l.includes('"status":200')).length;

		const rkey = tid();
		const mark = appLog.length;
		await pdsWrite(ben, 'com.atproto.space.putRecord', { space: spaceUri(boardOf(open)), repo: ben.did, collection: NSID.post, rkey, record: { $type: NSID.post, text: 'Written elsewhere', createdAt: new Date().toISOString() } });
		const seen = await until(async () => (await profileText(rkey)) === 'Written elsewhere', 30_000);
		check(seen, 'a post written straight to their PDS by another app appears through the API');
		check(notices(mark) > 0, 'after the group host’s notifySpaceUpdate reached /xrpc on the dev server', logSince(mark).filter((l) => l.includes('/xrpc/')).slice(0, 5));

		await pdsWrite(ben, 'com.atproto.space.putRecord', { space: spaceUri(boardOf(open)), repo: ben.did, collection: NSID.post, rkey, record: { $type: NSID.post, text: 'Edited elsewhere', createdAt: new Date().toISOString() } });
		check(await until(async () => (await profileText(rkey)) === 'Edited elsewhere', 30_000), 'its edit there too');
		await pdsWrite(ben, 'com.atproto.space.deleteRecord', { space: spaceUri(boardOf(open)), repo: ben.did, collection: NSID.post, rkey });
		check(await until(async () => (await profileText(rkey)) === undefined, 30_000), 'and its deletion');

		// A role given on the host directly, as the admin, with a group token of their own.
		const annAgent = await agentOf(ann);
		const members = await host.asGroup(annAgent, open, spaceUri(membersOf(open)));
		const hv = await hostView(open);
		const catNow = hv?.state.members.find((m) => m.did === cat.did);
		await members.call('com.atproto.space.putRecord', {
			collection: NSID.atgrpMembership,
			rkey: cat.did,
			record: { $type: NSID.atgrpMembership, roles: [...(catNow?.roles ?? ['member']), roleIds.manageChannels!], createdAt: new Date(catNow?.joinedAt || Date.now()).toISOString() }
		});
		const picked = await until(async () => (await api(cat, 'GET', `/api/groups/${open}`)).body?.viewer?.powers?.includes('manageChannels'), 30_000);
		check(picked, 'a role given on the group host directly is picked up');

		// A route's own write races the pass its notice starts. Nothing it wrote may be undone.
		let lost = 0;
		const rounds = 5;
		for (let i = 0; i < rounds; i++) {
			const made = await api(ben, 'POST', '/api/posts', { groupDid: open, text: `race ${i}` });
			const edit = await api(ben, 'PATCH', '/api/posts', { uri: made.body?.uri, text: `race ${i} edited` });
			const c1 = await api(cat, 'POST', '/api/comments', { postUri: made.body?.uri, text: `reply ${i}` });
			await sleep(1500);
			const r = String(made.body?.uri).split('/').pop()!;
			const text = await profileText(r);
			const count = (((await api(ann, 'GET', `/api/users/${ben.did}/profile`)).body?.posts ?? []) as { uri: string; commentCount: number }[]).find((p) => p.uri === made.body?.uri)?.commentCount;
			if (made.status !== 200 || edit.status !== 200 || c1.status !== 200 || text !== `race ${i} edited` || count !== 1) {
				lost += 1;
				console.log(`#   round ${i}: ${JSON.stringify({ made: made.status, edit: edit.status, comment: c1.status, text, count })}`);
			}
		}
		check(lost === 0, `${rounds} rounds of a post, its edit and a comment, each racing the pass its own notice starts: nothing undone`, { lost });
	});

	// ── Signing out ──────────────────────────────────────────────────────────────────────────────────
	await section('signing out and bans', async () => {
		// Asked before signing out, approved after: the confirmation is theirs to write, with a session
		// the site no longer has.
		const ask = await api(ben, 'POST', `/api/groups/${closed}/join`, {});
		check(ask.body?.status === 'pending', `${ben.handle} asks to join the approval group again`, ask.body);
		const out = await site(ben, 'POST', '/logout', '', { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' });
		check(out.status === 200 && out.body?.ok === true, `${ben.handle} signs out of their last session`, out.text.slice(0, 200));
		check(!(await hasOAuth(ben.did)), 'their stored OAuth session is revoked and forgotten');
		check((await api(ben, 'GET', '/api/me')).status === 401, 'the API answers 401 to the old cookie');
		const mark = appLog.length;
		const approve = await api(ann, 'POST', `/api/groups/${closed}/join-requests/decide`, { memberDid: ben.did, approve: true });
		const after = (await hostView(closed))?.state.members.find((m) => m.did === ben.did);
		check(
			approve.status === 200 && after && !after.confirmed && logSince(mark).some((l) => l.includes('approved member not confirmed') && l.includes(ben.did)),
			'approving them still admits them, but the gateway cannot act for them: no confirmation is written',
			{ approve: approve.body, after }
		);

		await sql`UPDATE accounts SET is_site_admin = true WHERE did = ${ann.did}`;
		const target = await accountRow(cat.did);
		const ban = await site(ann, 'POST', `/admin/accounts/${target!.id}?/suspend`, new URLSearchParams({ reason: 'e2e: suspended to check the social space lets go' }).toString(), {
			'content-type': 'application/x-www-form-urlencoded',
			accept: 'text/html'
		});
		const banned = await accountRow(cat.did);
		check(banned?.isSuspended === true, `a site admin suspends ${cat.handle} with the site’s admin action`, { status: ban.status });
		check(!(await hasOAuth(cat.did)), 'their OAuth session is revoked and forgotten');
		check((await api(cat, 'GET', '/api/me')).status === 401, 'and the API answers 401 to their cookie');
		const still = await api(ann, 'POST', '/api/posts', { groupDid: open, text: 'Still here after the suspension' });
		check(still.status === 200, 'the group still works for everyone else: its admin posts', still.body);
	});

	await section('what the logs hold', async () => {
		const all = appLog.join('\n');
		check(!all.includes(siteKeyD), 'the site key never appears in the dev server’s log');
		check(!all.includes('eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9'), 'nor any admission or other JWT');
	});
} catch (err) {
	failed += 1;
	console.log(`not ok - ${err instanceof Error ? err.message : String(err)}`);
} finally {
	await browser?.close().catch(() => undefined);
	await stopApp();
	await sql.end({ timeout: 2 });
}

const seconds = Math.round((Date.now() - started) / 1000);
console.log(failed ? `\n${failed} failed of ${step} (${seconds} s)` : `\nall ${step} passed (${seconds} s)`);
// The dev server's whole log, for looking into a failure. It holds no secrets (checked above).
if (process.env.E2E_LOG_FILE) writeFileSync(process.env.E2E_LOG_FILE, appLog.join('\n') + '\n');
process.exit(failed ? 1 : 0);
