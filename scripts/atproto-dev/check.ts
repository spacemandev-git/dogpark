/**
 * Dog Park against real servers: the local network (start.sh: a PLC directory, the reference PDS
 * at the version infra/pds pins, the group host at the version infra/groups pins), and the app
 * itself, which this script starts, stops, kills and restarts. People sign in through the site's
 * own pages in Chrome (the PDS's sign-in and consent screens included); after that, requests are
 * made over HTTP with their session cookies, the way the pages make them. Results are read back
 * through the API, the database, the PDS and the group host. Nothing is mocked.
 *
 *   ./scripts/atproto-dev/start.sh
 *   DATABASE_URL=postgres://…/a_database_of_its_own bun scripts/atproto-dev/check.ts
 *   ./scripts/atproto-dev/stop.sh
 *
 * Options:
 *   --build <dir>   run a production build (`bun <dir>`) instead of the dev server. A build
 *                   refuses `.test` handles and an http PDS, so it runs parts 0 and 1 only
 *   --only 1,3      run only these parts (1 sign-up, 2 sign-in, 3 starting a community, 4 two
 *                   people in a community, 5 another community's group, 6 deleting, 7 the reconciler)
 *   --short         parts 1 to 4 only, briefly (for a build)
 *   CHECK_SKIP_EXPIRY=1   leave out the last part of 7, which waits eleven minutes
 *
 * The app listens on the network's app port (network.json); a notice relay on the next port sits
 * between the group host and the app, so the check can lose notices on purpose. Every account
 * is new each run. The database must be the app's own and may be new (`bun scripts/dev-db.ts
 * <name> --no-seed`); the script reads and writes it.
 *
 * Prints `ok`/`not ok` per check and a pass/fail line per part, and exits non-zero if any failed.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer-core';
import { createChatCrypto, createSocialClient, waitFor, type ChatMessageView, type Platform, type SocialClient } from '../../packages/client/src/index.ts';
import { createFakePlatform } from '../../packages/client/src/testing/index.ts';
import { connectRealtime } from '../../packages/index/src/index.ts';
import { NSID, POWERS, POWER_PERMISSIONS, SELF, spaceUri, tid, type Power, type SpaceRef } from '../../packages/shared/src/index.ts';
import { passwordAgent, type ActorAgent } from '../../packages/api/src/atproto/live/agents.ts';
import { GroupHost } from '../../packages/api/src/atproto/live/host.ts';
import { createSpaceReading, readGroupView, type SpaceReading } from '../../packages/api/src/atproto/live/read.ts';
import { createSql } from '../../src/lib/server/db/client.ts';
import { ONION_DAO } from '../../src/lib/platform/operator.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.env.ATPROTO_DEV_DATA || join(here, '.data'));
const net = JSON.parse(readFileSync(join(dataDir, 'network.json'), 'utf8')) as {
	plc: string;
	pds: string;
	/** Where the network keeps the codes the PDS would have emailed. */
	mail: string;
	appPublicUrl: string;
	appHost: string;
	appPort: number;
	frontPort: number;
	groupHost: {
		url: string;
		did: string;
		handleDomain: string;
		inviteRequired: boolean;
		image: string;
	};
	site: { did: string };
	serviceAccount: { did: string; handle: string; password: string };
	handleDomain: string;
	lexicons: { authority: string; atgrp: string[] };
};
const appEnv = Object.fromEntries(
	readFileSync(join(dataDir, 'app.env'), 'utf8')
		.split('\n')
		.filter((l) => /^[A-Z_]+=/.test(l))
		.map((l) => {
			const i = l.indexOf('=');
			return [l.slice(0, i), l.slice(i + 1).replace(/^'(.*)'$/, '$1')];
		})
) as Record<string, string>;

const args = process.argv.slice(2);
const buildDir = args.includes('--build') ? resolve(args[args.indexOf('--build') + 1] ?? '') : null;
const short = args.includes('--short');
const only = args.includes('--only') ? new Set((args[args.indexOf('--only') + 1] ?? '').split(',').map(Number)) : null;
// A build refuses `.test` handles and an http PDS (`atproto/client.ts`, `input.ts`): nobody can
// sign in to one on this network, so a build runs the network and sign-up only.
const signInHere = !buildDir;
const wanted = (part: number) => (only ? only.has(part) : !short || part <= 4) && (signInHere || part <= 1);

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('Set DATABASE_URL to a database of the app’s own.');
const sql = createSql(DATABASE_URL, { max: 4 });

const PLATFORM_HOST = net.appHost;
const PORT = net.frontPort;
const RELAY_PORT = net.appPort + 1;
const FRONT = `https://127.0.0.1:${PORT}`;
const originOf = (host: string) => `https://${host}:${PORT}`;
const PLATFORM = originOf(PLATFORM_HOST);
const communityHost = (slug: string) => `${slug}.${PLATFORM_HOST}`;
const suffix = Math.random().toString(36).slice(2, 7);
const insecure = { tls: { rejectUnauthorized: false } } as RequestInit;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mediaDir = join(dataDir, '..', 'check-media');
mkdirSync(mediaDir, { recursive: true });

// ----- Reporting ----------------------------------------------------------------------------------

const PARTS: Record<number, string> = {
	0: 'the network',
	1: 'sign-up',
	2: 'sign-in, hand-off, sign-out',
	3: 'starting a community',
	4: 'two people in one community',
	5: 'a group of another community',
	6: 'deleting',
	7: 'the reconciler'
};
const tally = new Map<number, { ok: number; failed: string[] }>();
let part = 0;
let step = 0;

function check(ok: unknown, what: string, detail?: unknown): boolean {
	step += 1;
	const t = tally.get(part) ?? { ok: 0, failed: [] };
	tally.set(part, t);
	if (ok) {
		t.ok += 1;
		console.log(`ok ${step} - [${part}] ${what}`);
	} else {
		t.failed.push(what);
		console.log(`not ok ${step} - [${part}] ${what}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 700)}`}`);
	}
	return Boolean(ok);
}

async function section(n: number, name: string, fn: () => Promise<void>) {
	part = n;
	console.log(`\n# ${n}. ${name}`);
	try {
		await fn();
	} catch (e) {
		check(false, `${name} stopped: ${e instanceof Error ? e.message : String(e)}`);
		if (process.env.CHECK_DEBUG && e instanceof Error) console.log(e.stack);
	}
}

async function until<T>(probe: () => Promise<T>, ms = 20_000, every = 400): Promise<T> {
	const deadline = Date.now() + ms;
	let last = await probe().catch(() => undefined as T);
	while (!last && Date.now() < deadline) {
		await sleep(every);
		last = await probe().catch(() => undefined as T);
	}
	return last;
}

// ----- The app ------------------------------------------------------------------------------------

let app: ChildProcess | null = null;
const appLog: string[] = [];
const logSince = (from: number) => appLog.slice(from);

async function healthz(): Promise<string> {
	try {
		const res = await fetch(`http://127.0.0.1:${net.appPort}/healthz`, {
			signal: AbortSignal.timeout(3000)
		});
		return res.ok ? await res.text() : '';
	} catch {
		return '';
	}
}

const devTurnstile = {
	TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
	TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA'
};

async function startApp() {
	if (await healthz()) throw new Error(`Something already answers on port ${net.appPort}.`);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		...appEnv,
		DATABASE_URL: DATABASE_URL!,
		SOCIAL_ENABLED: '1',
		DEV_AUTH: '0',
		// The group host's notices come through the relay below.
		SYNC_NOTIFY_URL: `http://localhost:${RELAY_PORT}`,
		// Turnstile's always-pass test keys work only in development; a build refuses them.
		...(buildDir ? {} : devTurnstile),
		VITE_CACHE_DIR: join(dataDir, '..', 'vite-cache')
	};
	app = buildDir
		? spawn('bun', [buildDir], {
				env: { ...env, PORT: String(net.appPort), HOST: '127.0.0.1' },
				detached: true,
				stdio: ['ignore', 'pipe', 'pipe']
			})
		: spawn('bun', ['--bun', 'vite', 'dev', '--port', String(net.appPort), '--strictPort'], {
				cwd: resolve(here, '../..'),
				env,
				detached: true,
				stdio: ['ignore', 'pipe', 'pipe']
			});
	const keep = (chunk: Buffer) => {
		for (const line of chunk.toString().split('\n')) if (line.trim()) appLog.push(line);
	};
	app.stdout?.on('data', keep);
	app.stderr?.on('data', keep);
	// The social space starts on the first request that needs it.
	const ready = await until(
		async () => {
			const text = await healthz();
			if (text.includes('social: failed')) throw new Error(`The social space failed to start:\n${appLog.slice(-20).join('\n')}`);
			if (text && !text.includes('social: ready'))
				await fetch(`${FRONT}/api/me`, {
					headers: { host: `${PLATFORM_HOST}:${PORT}` },
					...insecure
				}).catch(() => null);
			return text.includes('social: ready') ? text : '';
		},
		120_000,
		500
	);
	if (!ready) throw new Error(`The app did not come up:\n${appLog.slice(-30).join('\n')}`);
}

async function stopApp(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') {
	const running = app;
	app = null;
	if (!running?.pid) return;
	try {
		process.kill(-running.pid, signal);
	} catch {
		return;
	}
	await until(async () => !(await healthz()), 15_000, 200);
	try {
		process.kill(-running.pid, 'SIGKILL');
	} catch {
		// Gone already.
	}
}

// ----- The notice relay: the group host -> the app, which the check can make lose notices -------

let dropNotices = false;
const notices: { kind: string; dropped: boolean; at: number }[] = [];
const relay = Bun.serve({
	port: RELAY_PORT,
	hostname: '0.0.0.0',
	async fetch(req) {
		const url = new URL(req.url);
		const body = req.method === 'POST' ? await req.text() : undefined;
		if (url.pathname.endsWith('notifySpaceUpdate')) {
			let kind = '';
			try {
				kind = String((JSON.parse(body ?? '{}') as { update?: { $type?: string } }).update?.$type ?? '');
			} catch {
				kind = '?';
			}
			notices.push({ kind, dropped: dropNotices, at: Date.now() });
			// The host treats a failure as "try again later"; a 200 with nothing done is a notice lost for good.
			if (dropNotices) return Response.json({});
		}
		// Under the platform's name, as the host reaches PUBLIC_URL in production.
		const headers = new Headers(req.headers);
		headers.set('host', `${PLATFORM_HOST}:${PORT}`);
		const res = await fetch(`http://127.0.0.1:${net.appPort}${url.pathname}${url.search}`, { method: req.method, headers, body }).catch(() => null);
		return res ?? new Response('app down', { status: 502 });
	}
});

// ----- HTTP to the site, as a member ---------------------------------------------------------------

interface Member {
	name: string;
	handle: string;
	password: string;
	did: string;
	email: string;
	/** Session cookie per host. */
	cookies: Map<string, string>;
	context?: BrowserContext;
	agent?: ActorAgent;
	/** Set when their first sign-in went through /terms/accept. */
	agreedOnFirstSignIn?: boolean;
}

interface Answer {
	status: number;
	// Checked field by field below; `any` keeps those checks short.
	body: any;
	text: string;
	headers: Headers;
}

async function site(who: Member | null, host: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Answer> {
	const headers: Record<string, string> = {
		host: `${host}:${PORT}`,
		origin: originOf(host),
		accept: 'application/json',
		...extra
	};
	const cookie = who?.cookies.get(host);
	if (cookie) headers.cookie = `__Host-dp_session=${cookie}`;
	let payload: BodyInit | undefined;
	if (body instanceof FormData || body instanceof URLSearchParams) payload = body;
	else if (typeof body === 'string') payload = body;
	else if (body !== undefined) {
		payload = JSON.stringify(body);
		headers['content-type'] = 'application/json';
	}
	const res = await fetch(`${FRONT}${path}`, {
		method,
		headers,
		body: payload,
		redirect: 'manual',
		...insecure
	});
	const text = await res.text();
	let parsed: unknown = null;
	try {
		parsed = text ? JSON.parse(text) : null;
	} catch {
		parsed = null;
	}
	return { status: res.status, body: parsed, text, headers: res.headers };
}

/** A SvelteKit form action, posted as the page's own <form> would be. */
const action = (who: Member | null, host: string, path: string, fields: Record<string, string>) =>
	site(who, host, 'POST', path, new URLSearchParams(fields), {
		accept: 'text/html',
		'content-type': 'application/x-www-form-urlencoded'
	});

const q = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

// ----- The PDS and the group host as they are --------------------------------------------------------

const ADMIN = `Basic ${Buffer.from(`admin:${appEnv.PDS_ADMIN_PASSWORD}`).toString('base64')}`;

async function pds(nsid: string, body?: unknown, auth?: string): Promise<{ status: number; body: any }> {
	const res = await fetch(`${net.pds}/xrpc/${nsid}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(auth ? { authorization: auth } : {})
		},
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	return { status: res.status, body: await res.json().catch(() => ({})) };
}
const inviteCode = async () => String((await pds('com.atproto.server.createInviteCode', { useCount: 1 }, ADMIN)).body.code);
const resolveAtPds = async (handle: string) => (await pds(`com.atproto.identity.resolveHandle?handle=${handle}`)).body.did as string | undefined;

async function newMember(name: string): Promise<Member> {
	const handle = `${name}${suffix}${net.handleDomain}`;
	const email = `${name}${suffix}@dogpark.test`;
	const password = `check-${name}-${suffix}`;
	const made = await pds('com.atproto.server.createAccount', {
		handle,
		email,
		password,
		inviteCode: await inviteCode()
	});
	if (made.status !== 200) throw new Error(`createAccount ${handle}: ${JSON.stringify(made.body)}`);
	return {
		name,
		handle,
		password,
		did: String(made.body.did),
		email,
		cookies: new Map()
	};
}

async function agentOf(m: Member): Promise<ActorAgent> {
	m.agent ??= await passwordAgent(net.pds, m.handle, m.password);
	return m.agent;
}

async function pdsWrite(m: Member, nsid: string, body: Record<string, unknown>) {
	const agent = await agentOf(m);
	const res = await agent.fetchHandler(`/xrpc/${nsid}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	const json = (await res.json().catch(() => ({}))) as Record<string, any>;
	if (!res.ok) throw new Error(`${nsid}: ${res.status} ${JSON.stringify(json)}`);
	return json;
}

let service: ActorAgent;
let reading: SpaceReading;
const host = new GroupHost(net.groupHost.url, net.groupHost.did, Date.now);
const hostView = (groupDid: string) => readGroupView(host, service, reading, groupDid).catch(() => null);
const boardOf = (g: string): SpaceRef => ({
	authority: g,
	type: NSID.boardSpace,
	skey: SELF
});
const eventsOf = (g: string): SpaceRef => ({
	authority: g,
	type: NSID.eventsSpace,
	skey: SELF
});
async function hostResolve(handle: string): Promise<string | null> {
	const res = await fetch(`${net.groupHost.url}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`);
	return res.ok ? (((await res.json()) as { did?: string }).did ?? null) : null;
}
/** Whether the group host still has the group's repo. */
async function hostHasRepo(did: string): Promise<boolean> {
	const res = await fetch(`${net.groupHost.url}/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`);
	return res.ok;
}
async function recordsIn(space: SpaceRef) {
	const out: { uri: string; collection: string; value: any }[] = [];
	for await (const r of reading.records(space)) out.push({ uri: r.uri, collection: r.ref.collection, value: r.value });
	return out;
}

// ----- The browser -------------------------------------------------------------------------------

let browser: Browser | undefined;

async function clickButton(page: Page, label: RegExp): Promise<boolean> {
	for (const button of await page.$$('button')) {
		const text = await button.evaluate((el) => (el.textContent ?? '').trim());
		if (label.test(text) && (await button.isVisible())) {
			// A dialog's backdrop can sit over the point puppeteer would click; the DOM click is what a tap does.
			await button.click().catch(() => button.evaluate((el) => (el as HTMLElement).click()));
			return true;
		}
	}
	return false;
}

async function contextOf(m: Member): Promise<BrowserContext> {
	m.context ??= await browser!.createBrowserContext();
	return m.context;
}

/** At the PDS: the password when asked, then consent, until the browser is back on one of our hosts (or `done`). */
async function throughPds(page: Page, m: Member, done = () => false) {
	const deadline = Date.now() + 45_000;
	let typed = false;
	while (page.url().startsWith(net.pds) && !done()) {
		if (Date.now() > deadline) throw new Error(`Stuck at ${page.url()}: ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`);
		const password = await page.$('input[type="password"]');
		if (!typed && password && (await password.isVisible())) {
			await password.type(m.password);
			typed = true;
			await clickButton(page, /^(sign in|next|continue)$/i);
		} else if (!(await clickButton(page, /^(accept|authorize|allow)$/i))) {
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
}

/**
 * /terms/accept, where an account made elsewhere lands on its first sign-in: ticks the box and goes
 * on, as a person would. Answers whether the page asked.
 */
async function acceptTermsIfAsked(page: Page): Promise<boolean> {
	if (!new URL(page.url()).pathname.startsWith('/terms/accept')) return false;
	await page.click('input[type="checkbox"][name="agree"]');
	await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[method="POST"]:not([action]) button[type="submit"]')]);
	await page.waitForNetworkIdle({ idleTime: 300, timeout: 15_000 }).catch(() => undefined);
	termsAsked.add(page.url());
	return true;
}
const termsAsked = new Set<string>();

/** A page of a community keeps its live stream open, so "no network for a while" never comes. */
const settle = (page: Page) => page.waitForNetworkIdle({ idleTime: 300, timeout: 5_000 }).catch(() => undefined);

/** Drops the browser's session cookie for one host, as signing out there leaves it. */
async function forgetCookie(m: Member, host: string) {
	const ctx = await contextOf(m);
	const gone = (await ctx.cookies()).filter((c) => c.name === '__Host-dp_session' && c.domain.replace(/^\./, '') === host);
	if (gone.length) await ctx.deleteCookie(...gone);
	m.cookies.delete(host);
}

async function keepCookies(m: Member) {
	for (const c of await (await contextOf(m)).cookies()) {
		if (c.name === '__Host-dp_session') m.cookies.set(c.domain.replace(/^\./, ''), c.value);
	}
	for (const h of [...m.cookies.keys()]) {
		if (!(await (await contextOf(m)).cookies()).some((c) => c.name === '__Host-dp_session' && c.domain.replace(/^\./, '') === h)) m.cookies.delete(h);
	}
}

/** Signs `m` in on the platform's /login. Answers where the browser ended. */
async function signInOnPlatform(m: Member, returnTo = '/account'): Promise<URL> {
	const page = await (await contextOf(m)).newPage();
	try {
		await page.setBypassServiceWorker(true);
		await page.goto(`${PLATFORM}/login?returnTo=${encodeURIComponent(returnTo)}`, { waitUntil: 'networkidle0' });
		await page.type('form[action="?/signin"] input[name="handle"]', m.handle);
		const typed = await page.$eval('form[action="?/signin"] input[name="handle"]', (el) => (el as HTMLInputElement).value);
		await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="?/signin"] button')]);
		if (!page.url().startsWith(net.pds))
			throw new Error(
				`/login did not send ${m.handle} (typed "${typed}") to the PDS: ${page.url()} ${(await page.evaluate(() => document.querySelector('[role="alert"]')?.textContent ?? '')).slice(0, 300)}`
			);
		await throughPds(page, m);
		if (await acceptTermsIfAsked(page)) m.agreedOnFirstSignIn = true;
		await keepCookies(m);
		return new URL(page.url());
	} finally {
		await page.close();
	}
}

/**
 * A community's /login for someone signed in on the platform: the community sends them to the
 * platform, which offers "Continue", and the hand-off brings them back. Answers where they landed.
 */
async function enterCommunity(m: Member, slug: string, returnTo = '/home'): Promise<URL> {
	const page = await (await contextOf(m)).newPage();
	try {
		await page.setBypassServiceWorker(true);
		await page.goto(`${originOf(communityHost(slug))}/login?returnTo=${encodeURIComponent(returnTo)}`, { waitUntil: 'load' }).then(() => settle(page));
		if (page.url().startsWith(PLATFORM)) {
			const cont = await page.$('form[action="?/continue"] button');
			if (cont) await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), cont.click()]);
			else {
				await page.type('input[name="handle"]', m.handle);
				await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="?/signin"] button')]);
				await throughPds(page, m);
			}
			await acceptTermsIfAsked(page);
		}
		await page.waitForNetworkIdle({ idleTime: 300, timeout: 15_000 }).catch(() => undefined);
		await keepCookies(m);
		return new URL(page.url());
	} finally {
		await page.close();
	}
}

/** Signs in on the platform, enters the community and finishes onboarding there. */
async function joinApp(m: Member, slug: string) {
	if (!m.cookies.get(PLATFORM_HOST)) await signInOnPlatform(m);
	await enterCommunity(m, slug);
	const h = communityHost(slug);
	const me = await site(m, h, 'GET', '/api/me');
	if (me.status !== 200) throw new Error(`${m.handle} in ${slug}: /api/me ${me.status} ${me.text.slice(0, 200)}`);
	if (!me.body?.onboarded) {
		const done = await site(m, h, 'POST', '/api/me/onboarding', {
			displayName: m.name,
			bio: ''
		});
		if (done.status !== 200) throw new Error(`onboarding ${m.handle}: ${done.status} ${done.text.slice(0, 200)}`);
	}
}

// ----- Starting a community ----------------------------------------------------------------------

interface Community {
	slug: string;
	name: string;
	host: string;
	id: string;
	home: string;
}

/**
 * A run that was killed keeps its claim on the community for five minutes, so that two runs never
 * work on it at once. This is those five minutes passing.
 */
const lapseLease = (slug: string) => sql`UPDATE communities SET provision_lease = now() - interval '1 second' WHERE slug = ${slug} AND provision_lease IS NOT NULL`;

const communityRow = async (slug: string) =>
	(
		await sql<
			{
				id: string;
				status: string;
				provisionStep: string;
				provisionError: string;
				homeGroupDid: string | null;
			}[]
		>`
		SELECT id, status, provision_step, provision_error, home_group_did FROM communities WHERE slug = ${slug}`
	)[0];

/** /start, as its form posts it, then /manage/<slug> in the browser, which runs the provisioner. */
async function startCommunity(m: Member, slug: string, name: string, opts: { listed?: boolean; open?: boolean } = {}): Promise<Page> {
	const made = await action(m, PLATFORM_HOST, '/start', {
		name,
		slug,
		description: `${name}, made by the live check`,
		accent: '#2f8f65',
		...(opts.listed === false ? {} : { listed: 'on' })
	});
	if (made.status !== 303 || !String(made.headers.get('location')).includes(`/manage/${slug}`))
		throw new Error(`/start answered ${made.status} ${made.headers.get('location')} ${made.text.slice(0, 300)}`);
	const page = await (await contextOf(m)).newPage();
	await page.setBypassServiceWorker(true);
	if (opts.open !== false)
		await page.goto(`${PLATFORM}/manage/${slug}`, {
			waitUntil: 'domcontentloaded'
		});
	return page;
}

async function untilActive(slug: string, ms = 90_000) {
	return until(async () => (await communityRow(slug))?.status === 'active', ms, 500);
}

// ----- An encrypted-chat device, the real client against the real hub ----------------------------

interface Device {
	member: Member;
	social: SocialClient;
}

async function device(m: Member, h: string): Promise<Device> {
	const fake = createFakePlatform({ handler: () => ({ status: 500 }) });
	const cookieHeader = () => `__Host-dp_session=${m.cookies.get(h) ?? ''}`;
	const toFront = (url: string) => {
		const u = new URL(url);
		return `${FRONT}${u.pathname}${u.search}`;
	};
	const platform: Platform = {
		...fake,
		async http(request) {
			const headers: Record<string, string> = {
				...request.headers,
				host: `${h}:${PORT}`,
				origin: originOf(h),
				cookie: cookieHeader()
			};
			let body: BodyInit | undefined;
			if (typeof request.body === 'string' || request.body instanceof Uint8Array) body = request.body as BodyInit;
			else if (request.body && 'kind' in request.body) {
				const form = new FormData();
				for (const [k, v] of Object.entries(request.body.fields)) form.append(k, v);
				const f = request.body.file.file;
				form.append(request.body.file.field, new Blob([(await f.bytes()) as Uint8Array<ArrayBuffer>], { type: f.type }), f.name);
				body = form;
			}
			const res = await fetch(toFront(request.url), {
				method: request.method,
				headers,
				body,
				...insecure
			});
			const bytes = new Uint8Array(await res.arrayBuffer());
			return {
				status: res.status,
				header: (n: string) => res.headers.get(n),
				text: () => Promise.resolve(new TextDecoder().decode(bytes)),
				bytes: () => Promise.resolve(bytes)
			};
		}
	};
	const social = createSocialClient({
		platform,
		apiBaseUrl: originOf(h),
		crypto: createChatCrypto(),
		connectRealtime: (o) =>
			connectRealtime({
				...o,
				fetch: (input: string, init: RequestInit) => {
					const headers = new Headers(init.headers);
					headers.set('host', `${h}:${PORT}`);
					headers.set('cookie', cookieHeader());
					headers.set('origin', originOf(h));
					return fetch(toFront(input), { ...init, headers, ...insecure });
				}
			})
	});
	await social.init();
	const state = await waitFor(social.e2ee.state, (x) => x.status !== 'loading', 20_000);
	if (state.status === 'needsSetup') await social.e2ee.setup(`passphrase for ${m.name} ${suffix}`);
	await waitFor(social.e2ee.state, (x) => x.status === 'ready', 20_000);
	return { member: m, social };
}

const texts = (messages: ChatMessageView[]) => messages.map((x) => (x.body.kind === 'message' ? x.body.payload.text : `(${x.body.kind})`));

// ----- Test media ----------------------------------------------------------------------------------

function ffmpeg(args: string[]) {
	const out = Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', ...args]);
	if (out.exitCode !== 0) throw new Error(`ffmpeg: ${out.stderr.toString()}`);
}
const photoFile = join(mediaDir, 'photo.jpg');
const videoFile = join(mediaDir, 'video.mp4');
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=2400x1800:rate=1', '-frames:v', '1', '-q:v', '2', photoFile]);
// Ten seconds of 1080p at a high bitrate, so the server has a reason to make it smaller.
ffmpeg([
	'-f',
	'lavfi',
	'-i',
	'testsrc2=size=1920x1080:rate=30',
	'-f',
	'lavfi',
	'-i',
	'sine=frequency=440',
	'-t',
	'10',
	'-c:v',
	'libx264',
	'-b:v',
	'12M',
	'-pix_fmt',
	'yuv420p',
	'-c:a',
	'aac',
	videoFile
]);

async function upload(m: Member, h: string, groupDid: string, file: string, type: string) {
	const form = new FormData();
	form.append('scopeKind', 'group');
	form.append('scopeId', groupDid);
	form.append('file', new Blob([readFileSync(file)], { type }), file.split('/').pop());
	return site(m, h, 'POST', '/api/media', form);
}

// =====================================================================================================

const people: Record<string, Member> = {};
const communitiesMade: Record<string, Community> = {};
let exitCode = 0;

try {
	service = await passwordAgent(net.pds, net.serviceAccount.handle, net.serviceAccount.password);
	reading = createSpaceReading(service, net.plc, true, fetch);
	browser = await puppeteer.launch({
		executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		headless: true,
		acceptInsecureCerts: true,
		args: [`--host-resolver-rules=MAP *.dogpark.internal 127.0.0.1`]
	});
	await startApp();
	console.log(`# the app: ${buildDir ? `the build at ${buildDir}` : 'the dev server'}, ${(await healthz()).replace(/\n/g, ', ')}`);

	await section(0, PARTS[0]!, async () => {
		const pdsHealth = (await (await fetch(`${net.pds}/xrpc/_health`)).json()) as { version?: string };
		const pinnedPds = /@atproto\/pds (\d+\.\d+\.\d+)/.exec(readFileSync(resolve(here, '../../infra/pds/Dockerfile'), 'utf8'))?.[1];
		check(pdsHealth.version === pinnedPds, `the PDS is ${pdsHealth.version}, the version infra/pds pins (${pinnedPds})`);
		const hostHealth = (await (await fetch(`${net.groupHost.url}/xrpc/_health`)).json()) as { version?: string };
		check(net.groupHost.image.includes(`:${hostHealth.version}@`), `the group host is ${hostHealth.version}, the version infra/groups pins`);
		const described = (await (await fetch(`${net.groupHost.url}/xrpc/com.atproto.server.describeServer`)).json()) as { inviteCodeRequired?: boolean };
		check(described.inviteCodeRequired === true, 'the group host is closed, as production’s');
		const pdsDescribed = (await pds('com.atproto.server.describeServer')).body;
		check(pdsDescribed.inviteCodeRequired === true, 'the PDS needs an invite code, as production’s');
	});

	// ── 1. Sign-up ──────────────────────────────────────────────────────────────────────────────────
	if (wanted(1))
		await section(1, PARTS[1]!, async () => {
			const name = `new${suffix}`;
			const handle = `${name}${net.handleDomain}`;
			const password = `signup-${suffix}-password`;
			const signup = await (await browser!.createBrowserContext()).newPage();
			const ours: string[] = [];
			signup.on('request', (r) => {
				if (!r.url().startsWith(net.pds) && (r.postData() ?? '').includes(password)) ours.push(r.url());
			});
			await signup.goto(`${PLATFORM}/signup`, { waitUntil: 'networkidle0' });
			const mode = buildDir ? 'invite' : 'turnstile';
			const field = (sel: string) => signup.$(`form ${sel}`);
			await (await field('input[autocomplete="username"]'))!.type(name);
			await (await field('input[type="email"]'))!.type(`${name}@dogpark.test`);
			await (await field('input[type="password"]'))!.type(password);
			if (mode === 'invite') {
				check(Boolean(await field('input[autocomplete="off"]')), 'with no Turnstile keys the form asks for an invite code');
				await (await field('input[autocomplete="off"]'))!.type(await inviteCode());
			} else {
				// Cloudflare's always-pass test key: the widget fills its hidden field by itself.
				const token = await until(() => signup.$eval('input[name="cf-turnstile-response"]', (el) => (el as HTMLInputElement).value).catch(() => ''), 30_000, 500);
				check(Boolean(token), 'the Turnstile widget loads and passes with Cloudflare’s test key');
			}
			// The box is checked by the page before anyone is asked: unticked, nothing is sent.
			await clickButton(signup, /^create account$/i);
			check((await signup.evaluate(() => document.body.innerText)).includes('Check this box'), 'with the terms box unticked the page says "Check this box" and sends nothing');
			await signup.click('form input[type="checkbox"]');
			const codeCalls: number[] = [];
			signup.on('response', (r) => {
				if (r.url().endsWith('/signup/code')) codeCalls.push(r.status());
			});
			await clickButton(signup, /^create account$/i);
			await signup.waitForSelector('form[action="/login?/signin"]', { timeout: 30_000 }).catch(() => undefined);
			const said = await signup.evaluate(() => document.body.innerText);
			check(said.includes('Your account is ready') && said.includes(handle), `the page says the account ${handle} is ready`, said.slice(0, 300));
			if (mode === 'turnstile') check(codeCalls.length === 1 && codeCalls[0] === 200, 'our server minted exactly one code (POST /signup/code 200)', codeCalls);
			check(ours.length === 0, 'the password went to the PDS only, to no URL of ours', ours);
			const did = await resolveAtPds(handle);
			check(did?.startsWith('did:plc:'), `the PDS made ${handle} (${did})`);
			const inPlc = await fetch(`${net.plc}/${did}`)
				.then((r) => r.json() as Promise<{ alsoKnownAs?: string[] }>)
				.catch(() => ({}) as { alsoKnownAs?: string[] });
			check(inPlc.alsoKnownAs?.[0] === `at://${handle}`, 'and the local PLC directory has its DID');

			// "Sign in with your new password": the ordinary sign-in, with the handle filled in.
			if (!signInHere) console.log('# a build refuses .test handles at /login, by design: signing in is checked on the dev server');
			if (signInHere) {
				await Promise.all([signup.waitForNavigation({ waitUntil: 'load' }), clickButton(signup, /sign in with your new password/i)]);
				const hinted = await signup.evaluate((h) => document.body.innerText.includes(h) || [...document.querySelectorAll('input')].some((i) => i.value === h), handle);
				check(signup.url().startsWith(net.pds) && hinted, 'then the sign-in goes to the PDS with the new handle filled in', signup.url());
				const newcomer: Member = {
					name,
					handle,
					password,
					did: did ?? '',
					email: `${name}@dogpark.test`,
					cookies: new Map(),
					context: signup.browserContext()
				};
				await throughPds(signup, newcomer);
				await keepCookies(newcomer);
				check(
					newcomer.cookies.has(PLATFORM_HOST) && new URL(signup.url()).host === `${PLATFORM_HOST}:${PORT}` && !signup.url().includes('/terms/accept'),
					'and back on the platform, signed in, not asked about the terms again',
					signup.url()
				);
				const agreed = await sql<{ termsVersion: string | null }[]>`SELECT terms_version FROM accounts WHERE did = ${newcomer.did}`;
				check(agreed[0]?.termsVersion === ONION_DAO.terms, `the box on /signup is recorded as agreeing to the terms of ${ONION_DAO.terms}`, agreed[0]);

				// A new account is offered to confirm its email, with a code from our PDS.
				const confirmed = async () => (await sql<{ ok: boolean }[]>`SELECT email_verified AS ok FROM accounts WHERE did = ${newcomer.did}`)[0]?.ok;
				check(new URL(signup.url()).pathname === '/auth/verify-email' && (await confirmed()) === false, 'a new account is offered to confirm its email', signup.url());
				await clickButton(signup, /email me a code/i);
				const token = await until(async () => ((await (await fetch(`${net.mail}?to=${encodeURIComponent(newcomer.email)}`)).json()) as { token?: string }).token, 15_000);
				await signup.waitForSelector('[role="status"]', { timeout: 15_000 });
				await signup.type('input[name="code"]', token ?? '');
				await Promise.all([signup.waitForNavigation({ waitUntil: 'load' }), clickButton(signup, /^confirm$/i)]);
				check((await confirmed()) === true, 'and the code the PDS sent confirms it', signup.url());
				people.newcomer = newcomer;
			}

			// The refusals, shown by the page.
			const again = await (await browser!.createBrowserContext()).newPage();
			await again.goto(`${PLATFORM}/signup`, { waitUntil: 'networkidle0' });
			await (await again.$('form input[autocomplete="username"]'))!.type(name);
			await (await again.$('form input[type="email"]'))!.type(`other${suffix}@dogpark.test`);
			await (await again.$('form input[type="password"]'))!.type('another-long-password');
			if (mode === 'invite') await (await again.$('form input[autocomplete="off"]'))!.type(await inviteCode());
			else await until(() => again.$eval('input[name="cf-turnstile-response"]', (el) => (el as HTMLInputElement).value).catch(() => ''), 30_000, 500);
			await again.click('form input[type="checkbox"]');
			await clickButton(again, /^create account$/i);
			const takenSaid = await until(async () => {
				const t = await again.evaluate(() => document.body.innerText);
				return t.includes('That name is taken') ? t : '';
			}, 15_000);
			check(takenSaid, 'a name already taken: the page says "That name is taken"');
			await again.$eval('form input[autocomplete="username"]', (el) => ((el as HTMLInputElement).value = ''));
			await (await again.$('form input[autocomplete="username"]'))!.type('-x');
			await clickButton(again, /^create account$/i);
			check((await again.evaluate(() => document.body.innerText)).includes('Use 3 to 18 letters'), 'a bad name: the page refuses it before asking anyone');
			await again.browserContext().close();

			// The refusals at their source: our /signup/code and the PDS, called as the page calls them.
			if (mode === 'turnstile') {
				const code = (n: string, terms: string | null = ONION_DAO.terms) =>
					site(null, PLATFORM_HOST, 'POST', '/signup/code', {
						name: n,
						token: 'XXXX.DUMMY.TOKEN.XXXX',
						...(terms ? { terms } : {})
					});
				const noTerms = await code(`x${suffix}`, null);
				check(noTerms.status >= 400 && noTerms.body?.error === 'terms', '/signup/code: no agreement to the terms is refused before Turnstile is asked', noTerms.body);
				const taken = await code(name);
				check(taken.status === 409 && taken.body?.error === 'name-taken', '/signup/code: a taken name is 409 name-taken, before Turnstile is asked', taken.body);
				const bad = await code('a');
				check(bad.status === 400 && bad.body?.error === 'invalid-name', '/signup/code: a bad name is 400 invalid-name', bad.body);
				const withPassword = await site(null, PLATFORM_HOST, 'POST', '/signup/code', { name: `x${suffix}`, token: 't', password: 'hunter22' });
				check(withPassword.status === 400 && withPassword.body?.error === 'password', '/signup/code: a body with a password is refused outright', withPassword.body);
			}
			const fresh = await inviteCode();
			const create = (h: string, pw: string, c: string) =>
				pds('com.atproto.server.createAccount', {
					handle: h,
					email: `${h.split('.')[0]}@dogpark.test`,
					password: pw,
					inviteCode: c
				});
			const pdsTaken = await create(handle, 'a-long-password', fresh);
			check(
				pdsTaken.status === 400 && /already taken/i.test(pdsTaken.body.message),
				`the PDS refuses a taken handle (${pdsTaken.body.error}: ${pdsTaken.body.message}), which the page shows as "That name is taken"`,
				pdsTaken.body
			);
			const reserved = await create(`admin${net.handleDomain}`, 'a-long-password', fresh);
			check(reserved.status === 400, `the PDS refuses a reserved handle, admin (${reserved.body.error}: ${reserved.body.message})`, reserved.body);
			const tooLong = await create(`a${'b'.repeat(30)}${net.handleDomain}`, 'a-long-password', fresh);
			check(tooLong.status === 400, `the PDS refuses a handle past 18 characters (${tooLong.body.error})`, tooLong.body);
			const weak = await create(`weak${suffix}${net.handleDomain}`, 'a', await inviteCode());
			// The PDS has no password rule of its own; only our page asks for 8 characters.
			check(weak.status === 200, `a one-letter password: the PDS takes it (${weak.status}); only our page asks for 8 characters`, weak.body?.error);
			const used = await create(`used${suffix}${net.handleDomain}`, 'a-long-password', fresh);
			check(used.status === 200, 'a fresh code makes an account', used.body);
			const twice = await create(`twice${suffix}${net.handleDomain}`, 'a-long-password', fresh);
			check(twice.status === 400 && twice.body.error === 'InvalidInviteCode', 'and is refused the second time (InvalidInviteCode)', twice.body);
			const none = await pds('com.atproto.server.createAccount', {
				handle: `nocode${suffix}${net.handleDomain}`,
				email: `nocode${suffix}@dogpark.test`,
				password: 'a-long-password'
			});
			check(none.status === 400 && none.body.error === 'InvalidInviteCode', 'with no code the PDS refuses (InvalidInviteCode)', none.body);
			const cors = await fetch(`${net.pds}/xrpc/com.atproto.server.createAccount`, {
				method: 'OPTIONS',
				headers: {
					origin: PLATFORM,
					'access-control-request-method': 'POST',
					'access-control-request-headers': 'content-type'
				}
			});
			check(cors.status === 204 && cors.headers.get('access-control-allow-origin') === '*', 'the PDS answers the browser’s cross-origin preflight', cors.status);
		});

	// The people for parts 2 to 7.
	for (const n of ['ann', 'ben', 'cat', 'dan']) people[n] = await newMember(n);
	const { ann, ben, cat, dan } = people as Record<'ann' | 'ben' | 'cat' | 'dan', Member>;
	const A = `a${suffix}`;
	const B = `b${suffix}`;

	// ── 2 and 3. Signing in, and starting communities ────────────────────────────────────────────────
	if (wanted(2) || wanted(3) || wanted(4) || wanted(5) || wanted(6) || wanted(7))
		await section(2, PARTS[2]!, async () => {
			const landed = await signInOnPlatform(ann);
			check(landed.host === `${PLATFORM_HOST}:${PORT}` && landed.pathname === '/account', `${ann.handle} signs in on the platform and lands on /account`, landed.href);
			const [row] = await sql<{ id: string; handle: string }[]>`SELECT id, handle FROM accounts WHERE did = ${ann.did}`;
			check(row?.handle === ann.handle, 'an account row with their handle');
			const [s] = await sql<{ host: string }[]>`SELECT host FROM sessions WHERE account_id = ${row?.id ?? null}`;
			check(s?.host === PLATFORM_HOST, 'and a session for the platform host', s);
			const [o] = await sql<{ value: string }[]>`SELECT value FROM oauth_sessions WHERE did = ${ann.did}`;
			check(o?.value.startsWith('v1.') && !o.value.includes('eyJ'), 'the OAuth session is stored sealed');
			const [t] = await sql<{ termsVersion: string | null }[]>`SELECT terms_version FROM accounts WHERE did = ${ann.did}`;
			check(ann.agreedOnFirstSignIn && t?.termsVersion === ONION_DAO.terms, 'an account made elsewhere is asked at /terms/accept on its first sign-in, and the answer is kept', t);
		});

	if (wanted(3) || wanted(2) || wanted(4) || wanted(5) || wanted(6) || wanted(7))
		await section(3, PARTS[3]!, async () => {
			const page = await startCommunity(ann, A, `Alder ${suffix}`);
			const active = await untilActive(A);
			const row = await communityRow(A);
			check(active, `/start then /manage/${A}: the community is active`, row);
			check(row?.homeGroupDid?.startsWith('did:'), `its home group is ${row?.homeGroupDid}`);
			const home = row!.homeGroupDid!;
			communitiesMade.A = {
				slug: A,
				name: `Alder ${suffix}`,
				host: communityHost(A),
				id: row!.id,
				home
			};
			check(Boolean(home) && (await hostResolve(communityHost(A))) === home, `the group host resolves ${communityHost(A)} to the home group: its handle is the community’s host`);
			const view = await hostView(home);
			check(view?.state.members.find((x) => x.did === ann.did)?.roles.includes('admin'), `${ann.handle} is the home group’s admin on the host`);
			check(view?.state.members.find((x) => x.did === net.serviceAccount.did)?.confirmed, 'our service account is in it, confirmed');
			check(view?.state.joinPolicy === 'approval' && view.state.boardPublic === true, 'public board, join by approval', { join: view?.state.joinPolicy, board: view?.state.boardPublic });
			// The record is public, in the home group's own repo, where other deployments read it.
			const rec = await fetch(`${net.groupHost.url}/xrpc/com.atproto.repo.getRecord${q({ repo: home, collection: 'space.dogpark.community', rkey: 'self' })}`).then(
				(r) => r.json() as Promise<{ value?: { name?: string; home?: string } }>
			);
			check(rec.value?.name === `Alder ${suffix}` && rec.value.home === home, 'the community record is published in its home group’s repo', rec);
			const did = await fetch(`${FRONT}/.well-known/atproto-did`, {
				headers: { host: `${communityHost(A)}:${PORT}` },
				...insecure
			}).then((r) => r.text());
			check(did.trim() === home, `${communityHost(A)}/.well-known/atproto-did answers the home group`, did);
			const pageOpen = await fetch(`${FRONT}/home`, {
				headers: { host: `${communityHost(A)}:${PORT}`, accept: 'text/html' },
				redirect: 'manual',
				...insecure
			});
			// The app's page is drawn in the browser; the server's HTML carries no name, the manifest does.
			const manifest = await fetch(`${FRONT}/manifest.webmanifest`, {
				headers: { host: `${communityHost(A)}:${PORT}` },
				...insecure
			}).then((r) => r.json() as Promise<{ name?: string }>);
			check(pageOpen.status === 200 && manifest.name === `Alder ${suffix}`, `its app opens at ${originOf(communityHost(A))}/home, with its own name in the manifest`, {
				status: pageOpen.status,
				name: manifest.name
			});
			await page.close();

			// A second community, by another person.
			await signInOnPlatform(ben);
			await (await startCommunity(ben, B, `Birch ${suffix}`)).close();
			const bActive = await untilActive(B);
			const bRow = await communityRow(B);
			check(bActive, `${ben.handle} starts a second community, ${B}: active`, bRow);
			communitiesMade.B = {
				slug: B,
				name: `Birch ${suffix}`,
				host: communityHost(B),
				id: bRow!.id,
				home: bRow!.homeGroupDid!
			};
		});

	if (wanted(2) && communitiesMade.A && communitiesMade.B)
		await section(2, PARTS[2]!, async () => {
			const into = await enterCommunity(ann, A);
			check(into.host === `${communityHost(A)}:${PORT}`, `${ann.handle} goes to ${A}’s /login and comes back signed in, through the platform’s "Continue"`, into.href);
			check(ann.cookies.has(communityHost(A)), 'with a session cookie of that host’s own');
			const [s] = await sql<{ host: string }[]>`SELECT s.host FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE a.did = ${ann.did} AND s.host = ${communityHost(A)}`;
			check(s?.host === communityHost(A), 'and a session row for that host');
			const me = await site(ann, communityHost(A), 'GET', '/api/me');
			check(me.status === 200 && me.body?.did === ann.did, 'the community’s API knows them (GET /api/me)', me.body);
			const otherHost = await site(
				{
					...ann,
					cookies: new Map([[communityHost(B), ann.cookies.get(communityHost(A))!]])
				},
				communityHost(B),
				'GET',
				'/api/me'
			);
			check(otherHost.status === 401, 'that cookie means nothing at the other community’s host', otherHost.status);

			// A hand-off code is single-use and bound to the browser that started.
			const ctx = await contextOf(ann);
			const p = await ctx.newPage();
			await p.setBypassServiceWorker(true);
			await p.setRequestInterception(true);
			let code: string | null = null;
			p.on('request', (r) => {
				if (r.url().includes('/auth/handoff?code=') && !code) {
					code = r.url();
					void r.abort();
				} else void r.continue();
			});
			await p
				.goto(`${originOf(communityHost(B))}/login?returnTo=%2Fhome`, {
					waitUntil: 'load'
				})
				.then(() => settle(p));
			const cont = await p.$('form[action="?/continue"] button');
			if (cont) await cont.click();
			await until(async () => code, 10_000, 100);
			await p.close();
			const stranger = await (await browser!.createBrowserContext()).newPage();
			await stranger.goto(code!, { waitUntil: 'load' }).then(() => settle(stranger));
			check(
				(await stranger.evaluate(() => document.body.innerText)).length > 0 && !(await stranger.browserContext().cookies()).some((c) => c.name === '__Host-dp_session'),
				'a hand-off code opened in another browser signs nobody in',
				stranger.url()
			);
			await stranger.browserContext().close();

			const intoB = await enterCommunity(ann, B);
			check(intoB.host === `${communityHost(B)}:${PORT}` && ann.cookies.has(communityHost(B)), `then into a second community, ${B}`, intoB.href);

			// Signing out of one host.
			const out = await site(ann, communityHost(B), 'POST', '/logout', undefined, { accept: 'text/html' });
			const after = await site(ann, communityHost(B), 'GET', '/api/me');
			check(out.status === 303 && after.status === 401, `signing out of ${B}: its session ends`, { out: out.status, after: after.status });
			const stillA = await site(ann, communityHost(A), 'GET', '/api/me');
			const stillPlatform = await site(ann, PLATFORM_HOST, 'GET', '/account', undefined, { accept: 'text/html' });
			check(stillA.status === 200 && stillPlatform.status === 200, `and only there: ${A} and the platform keep theirs`, { a: stillA.status, platform: stillPlatform.status });
			check((await sql`SELECT 1 FROM oauth_sessions WHERE did = ${ann.did}`).length === 1, 'the OAuth session stays while other sessions remain');
			ann.cookies.delete(communityHost(B));
			await forgetCookie(ann, communityHost(B));
		});

	// ── 2, continued: the terms on the way into a community ─────────────────────────────────────────
	if (wanted(2) && communitiesMade.A)
		await section(2, `${PARTS[2]} (the terms)`, async () => {
			const asked = () => termsAsked.size;
			if (people.newcomer) {
				const before = asked();
				const into = await enterCommunity(people.newcomer, A);
				check(into.host === `${communityHost(A)}:${PORT}` && asked() === before, `${people.newcomer.handle}, made on /signup, goes into ${A} with no second question about the terms`, into.href);
			}

			// Made elsewhere, and starting at a community: asked once, then on into that community.
			const dan = await newMember('dee');
			let before = asked();
			const first = await enterCommunity(dan, A);
			check(
				asked() === before + 1 && first.host === `${communityHost(A)}:${PORT}` && dan.cookies.has(communityHost(A)),
				`${dan.handle}, made elsewhere, is asked once at /terms/accept and lands in ${A}, where they started`,
				first.href
			);
			await site(dan, communityHost(A), 'POST', '/logout', undefined, {
				accept: 'text/html'
			});
			dan.cookies.delete(communityHost(A));
			await forgetCookie(dan, communityHost(A));
			before = asked();
			const again = await enterCommunity(dan, A);
			check(asked() === before && again.host === `${communityHost(A)}:${PORT}`, 'and is not asked the next time', again.href);

			// Signed in, never agreed: no way into a community, by the callback or by "Continue".
			const eve = await newMember('eve');
			const page = await (await contextOf(eve)).newPage();
			await page.setBypassServiceWorker(true);
			await page
				.goto(`${originOf(communityHost(A))}/login?returnTo=%2Fhome`, {
					waitUntil: 'load'
				})
				.then(() => settle(page));
			await page.type('form[action="?/signin"] input[name="handle"]', eve.handle);
			await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="?/signin"] button')]);
			await throughPds(page, eve);
			await keepCookies(eve);
			const stopped = new URL(page.url());
			check(
				stopped.host === `${PLATFORM_HOST}:${PORT}` && stopped.pathname === '/terms/accept' && stopped.searchParams.get('host') === communityHost(A),
				'without agreeing, the callback stops at /terms/accept, holding where they were going',
				stopped.pathname
			);
			const eveRow = (await sql<{ id: string }[]>`SELECT id FROM accounts WHERE did = ${eve.did}`)[0];
			const noEntry = async () => ({
				codes: (await sql`SELECT 1 FROM handoff_codes WHERE account_id = ${eveRow?.id ?? null}`).length,
				sessions: (await sql`SELECT 1 FROM sessions WHERE account_id = ${eveRow?.id ?? null} AND host <> ${PLATFORM_HOST}`).length
			});
			const afterCallback = await noEntry();
			check(Boolean(eveRow) && afterCallback.codes === 0 && afterCallback.sessions === 0, 'no hand-off code was made and no community session exists', afterCallback);
			await page
				.goto(`${originOf(communityHost(A))}/login?returnTo=%2Fhome`, {
					waitUntil: 'load'
				})
				.then(() => settle(page));
			const cont = await page.$('form[action="?/continue"] button');
			if (cont) await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), cont.click()]);
			const afterContinue = await noEntry();
			check(
				Boolean(cont) && new URL(page.url()).pathname === '/terms/accept' && afterContinue.codes === 0 && afterContinue.sessions === 0,
				'"Continue" on the platform’s /login also goes to /terms/accept, with no code and no session',
				{ url: page.url(), ...afterContinue }
			);
			for (const path of ['/start', `/manage/${A}`]) {
				const r = await site(eve, PLATFORM_HOST, 'GET', path, undefined, {
					accept: 'text/html'
				});
				check(r.status === 303 && (r.headers.get('location') ?? '').startsWith('/terms/accept'), `${path} sends them to /terms/accept`, { status: r.status, location: r.headers.get('location') });
			}
			const account = await site(eve, PLATFORM_HOST, 'GET', '/account', undefined, { accept: 'text/html' });
			check(account.status === 200, '/account stays open without agreeing, so they can delete their data', account.status);
			await page.close();
		});

	// ── 2, continued: changing a handle on the real PDS ─────────────────────────────────────────────
	if (wanted(2))
		await section(2, `${PARTS[2]} (a handle change)`, async () => {
			const fay = await newMember('fay');
			await signInOnPlatform(fay);
			const name = `fay2${suffix}`;
			const target = `${name}${net.handleDomain}`;
			const page = await (await contextOf(fay)).newPage();
			await page.setBypassServiceWorker(true);
			await page.goto(`${PLATFORM}/account`, { waitUntil: 'networkidle0' });
			// The form the page shows for a name on the account's own server, posted as it posts it.
			await Promise.all([
				page.waitForNavigation({ waitUntil: 'load' }),
				page.evaluate(
					(fields) => {
						const f = document.createElement('form');
						f.method = 'POST';
						f.action = '?/changeHandle';
						for (const [k, v] of Object.entries(fields)) {
							const i = document.createElement('input');
							i.type = 'hidden';
							i.name = k;
							i.value = v;
							f.append(i);
						}
						document.body.append(f);
						f.submit();
					},
					{ name, domain: net.handleDomain }
				)
			]);
			check(page.url().startsWith(net.pds), 'asking for the change sends them to their PDS to allow it', page.url());
			await throughPds(page, fay);
			const back = new URL(page.url());
			const said = await page.evaluate(() => document.querySelector('#handle')?.textContent ?? document.body.innerText);
			const resolved = await resolveAtPds(target);
			const [row] = await sql<{ handle: string }[]>`SELECT handle FROM accounts WHERE did = ${fay.did}`;
			check(back.pathname === '/account' && resolved === fay.did, `the PDS now resolves ${target} to them (identity:handle, then updateHandle)`, {
				back: back.pathname,
				resolved,
				said: said.replace(/\s+/g, ' ').slice(0, 200)
			});
			check(row?.handle === target, 'and the account row has the new handle at once', row);
			const plc = await fetch(`${net.plc}/${fay.did}`).then((r) => r.json() as Promise<{ alsoKnownAs?: string[] }>);
			check(plc.alsoKnownAs?.[0] === `at://${target}`, 'and the PLC directory says so', plc.alsoKnownAs);
			fay.handle = target;
			await page.close();

			const out = await site(fay, PLATFORM_HOST, 'POST', '/logout', undefined, { accept: 'text/html' });
			check(out.status === 303 && (await sql`SELECT 1 FROM oauth_sessions WHERE did = ${fay.did}`).length === 0, 'signing out of the last session also ends the OAuth session', out.status);
		});

	// ── 2, continued: someone else's sign-in link ───────────────────────────────────────────────────
	if (wanted(2))
		await section(2, `${PARTS[2]} (a sign-in finished in another browser)`, async () => {
			// Gil signs in but keeps the link that would finish it, and gets somebody else to open it.
			const gil = await newMember('gil');
			const page = await (await contextOf(gil)).newPage();
			await page.setBypassServiceWorker(true);
			await page.goto(`${PLATFORM}/login`, { waitUntil: 'networkidle0' });
			await page.type('form[action="?/signin"] input[name="handle"]', gil.handle);
			await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="?/signin"] button')]);
			let link = '';
			await page.setRequestInterception(true);
			page.on('request', (r) => {
				if (!r.url().startsWith(`${PLATFORM}/auth/callback`)) return void r.continue();
				link = r.url();
				void r.abort();
			});
			await throughPds(page, gil, () => link !== '');
			const errorAt = async (p: Page) => {
				await p.goto(link, { waitUntil: 'load' });
				return new URL(p.url()).searchParams.get('error');
			};
			const other = await browser!.createBrowserContext();
			const refused = await errorAt(await other.newPage());
			check(link && refused === 'other-browser', 'a sign-in link opened in another browser is refused', refused);
			const kept = (await sql`SELECT did FROM accounts WHERE did = ${gil.did} UNION ALL SELECT did FROM oauth_sessions WHERE did = ${gil.did}`).length;
			check(kept === 0, 'it made no account and swapped no tokens', kept);
			page.removeAllListeners('request');
			await page.setRequestInterception(false);
			const spent = await errorAt(page);
			check(spent === 'expired', 'and the link is spent, for the browser that started it too', spent);
			await other.close();
			await page.close();
		});

	if (process.env.CHECK_STOP_AFTER === '3') throw new Error('stopped after 3 (CHECK_STOP_AFTER)');

	// ── 3, continued: a crash in the middle ─────────────────────────────────────────────────────────
	if (wanted(3) && !short)
		await section(3, `${PARTS[3]} (a crash between "group made" and "stored")`, async () => {
			const C = `c${suffix}`;
			// The step writes the home group's DID and its claim in one transaction; holding the
			// claims table keeps that transaction waiting, so the app is killed exactly there.
			const holder = createSql(DATABASE_URL!, { max: 1 });
			const held = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const tx = holder.begin(async (t) => {
				await t`LOCK TABLE community_groups IN EXCLUSIVE MODE`;
				held.resolve();
				await release.promise;
			});
			await held.promise;
			const mark = appLog.length;
			const page = await startCommunity(ann, C, `Cedar ${suffix}`);
			const made = await until(async () => logSince(mark).some((l) => l.includes('communities: home group made')), 60_000, 100);
			await sleep(1000);
			const before = await communityRow(C);
			await stopApp('SIGKILL');
			release.resolve();
			await tx.catch(() => undefined);
			await holder.end({ timeout: 2 });
			await page.close().catch(() => undefined);
			check(made && before?.provisionStep === 'made' && before.homeGroupDid === null, 'the app was killed after the group host made the group and before our database stored it', before);
			const [{ key }] = await sql<{ key: string }[]>`SELECT provision_key AS key FROM communities WHERE slug = ${C}`;
			const onHost = await hostResolve(`home-${key.toLowerCase()}${net.groupHost.handleDomain}`);
			check(onHost?.startsWith('did:'), `the group exists on the host under home-<key> (${onHost})`);
			await startApp();
			await lapseLease(C);
			const p2 = await (await contextOf(ann)).newPage();
			await p2.setBypassServiceWorker(true);
			const done = await until(
				async () => {
					if ((await communityRow(C))?.status === 'active') return true;
					await p2.goto(`${PLATFORM}/manage/${C}`, { waitUntil: 'networkidle0' }).catch(() => undefined);
					return (await communityRow(C))?.status === 'active';
				},
				2 * 60_000,
				2_000
			);
			await p2.close();
			const after = await communityRow(C);
			check(done, 'after a restart it finishes: active', after);
			check(after?.homeGroupDid === onHost, 'with the group the host had already made, not a second one', { stored: after?.homeGroupDid, onHost });
			const groups = await sql`SELECT group_did FROM community_groups WHERE community_id = ${after?.id ?? null}`;
			check(groups.length === 1, 'and exactly one group claimed', groups);
			communitiesMade.C = {
				slug: C,
				name: `Cedar ${suffix}`,
				host: communityHost(C),
				id: after!.id,
				home: after!.homeGroupDid!
			};
		});

	if (wanted(3) && !short)
		await section(3, `${PARTS[3]} (a crash inside the gateway's group creation)`, async () => {
			const D = `d${suffix}`;
			await signInOnPlatform(cat);
			const mark = appLog.length;
			const page = await startCommunity(cat, D, `Dogwood ${suffix}`);
			// 'group created' is logged the moment the host answers, before our service account asks to join.
			const seen = await until(async () => logSince(mark).some((l) => l.includes('"group created"')), 60_000, 20);
			await stopApp('SIGKILL');
			await page.close().catch(() => undefined);
			const [{ key }] = await sql<{ key: string }[]>`SELECT provision_key AS key FROM communities WHERE slug = ${D}`;
			const onHost = await hostResolve(`home-${key.toLowerCase()}${net.groupHost.handleDomain}`);
			const view = onHost ? await hostView(onHost) : null;
			check(seen && onHost && !view, 'killed inside createGroup: the group exists on the host, and our service account cannot read it', { onHost, readable: Boolean(view) });
			await startApp();
			await lapseLease(D);
			const p2 = await (await contextOf(cat)).newPage();
			await p2.setBypassServiceWorker(true);
			const done = await until(
				async () => {
					if ((await communityRow(D))?.status === 'active') return true;
					await p2.goto(`${PLATFORM}/manage/${D}`, { waitUntil: 'networkidle0' }).catch(() => undefined);
					return (await communityRow(D))?.status === 'active';
				},
				2 * 60_000,
				2_000
			);
			await p2.close();
			const after = await communityRow(D);
			const home = after?.homeGroupDid ?? null;
			check(done && home && home !== onHost, 'after a restart it finishes, with a new group', after);
			const fixed = home ? await hostView(home) : null;
			check(fixed?.state.members.find((x) => x.did === net.serviceAccount.did)?.confirmed, 'and our service account is in it, confirmed', fixed?.state.members);
			check(!(await hostResolve(`home-${key.toLowerCase()}${net.groupHost.handleDomain}`)), 'the half-made group is gone from the host');
		});

	// ── 4. Two people in one community ──────────────────────────────────────────────────────────────
	let group = '';
	let post = '';
	let eventUri = '';
	if (wanted(4) && communitiesMade.A)
		await section(4, PARTS[4]!, async () => {
			const h = communitiesMade.A!.host;
			await joinApp(ann, A);
			await joinApp(dan, A);
			const homeJoin = await site(dan, h, 'POST', `/api/groups/${communitiesMade.A!.home}/join`, { message: 'hello' });
			check(homeJoin.status === 200 && homeJoin.body?.status === 'pending', `${dan.handle} asks to join ${A} (approval): pending`, homeJoin.body);
			const ok = await site(ann, h, 'POST', `/api/groups/${communitiesMade.A!.home}/join-requests/decide`, { memberDid: dan.did, approve: true });
			check(ok.status === 200 && (await site(dan, h, 'GET', `/api/groups/${communitiesMade.A!.home}`)).body?.viewer?.status === 'member', 'the community’s admin approves: member', ok.body);

			const made = await site(ann, h, 'POST', '/api/groups', {
				name: `Trail ${suffix}`,
				address: `trail${suffix}`,
				description: 'Walks',
				visibility: 'public',
				joinPolicy: 'open',
				listed: true
			});
			group = made.body?.group?.did ?? '';
			check(made.status === 200 && group.startsWith('did:'), `${ann.handle} starts a group in ${A}`, made.body);
			check((await sql`SELECT 1 FROM community_groups WHERE group_did = ${group} AND community_id = ${communitiesMade.A!.id}`).length === 1, `and it belongs to ${A}`);
			const join = await site(dan, h, 'POST', `/api/groups/${group}/join`, {});
			check(join.status === 200 && join.body?.status === 'admitted', `${dan.handle} joins it`, join.body);
			check((await hostView(group))?.state.members.find((x) => x.did === dan.did)?.confirmed, 'the host has the membership, confirmed');

			const p = await site(dan, h, 'POST', '/api/posts', {
				groupDid: group,
				text: 'Who is walking Saturday?'
			});
			post = p.body?.uri ?? '';
			check(p.status === 200 && post.includes(dan.did), `${dan.handle} posts; the record is in their repo`, p.body);
			const c = await site(ann, h, 'POST', '/api/comments', {
				postUri: post,
				text: 'Me'
			});
			check(c.status === 200, `${ann.handle} comments`, c.body);
			const feed = await site(ann, h, 'GET', `/api/users/${dan.did}/profile`);
			check(feed.body?.posts?.find((x: any) => x.uri === post)?.commentCount === 1, 'the post shows one comment');
			const poll = await site(ann, h, 'POST', '/api/posts', {
				groupDid: group,
				text: 'Morning or evening?',
				poll: { options: ['Morning', 'Evening'] }
			});
			const vote = await site(dan, h, 'POST', '/api/posts/vote', {
				uri: poll.body?.uri,
				option: 1
			});
			check(poll.status === 200 && vote.status === 200, 'a poll, and a vote', {
				poll: poll.body,
				vote: vote.body
			});
			const ch = await site(ann, h, 'POST', '/api/channels', {
				groupDid: group,
				name: 'general'
			});
			const said = await site(dan, h, 'POST', '/api/channels/messages', {
				channelId: ch.body?.channelId,
				text: 'Hello channel'
			});
			check(ch.status === 200 && said.status === 200, 'a channel, and a message in it', { ch: ch.body, said: said.body });
			const ev = await site(ann, h, 'POST', '/api/events', {
				groupDid: group,
				name: 'Saturday walk',
				startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
				timezone: 'America/Chicago',
				showAttendees: true,
				shareable: true,
				requiresApproval: false
			});
			eventUri = ev.body?.uri ?? '';
			const rsvp = await site(dan, h, 'POST', '/api/events/rsvp', {
				eventUri,
				status: 'going'
			});
			check(ev.status === 200 && rsvp.body?.status === 'going' && typeof rsvp.body?.ticketCode === 'string', 'an event, and an RSVP with a ticket', rsvp.body);
			const ci = await site(ann, h, 'POST', '/api/events/checkin', {
				code: rsvp.body?.ticketCode,
				eventUri
			});
			check(ci.status === 200 && ci.body?.attendee?.did === dan.did, 'checked in with the ticket', ci.body);

			const photo = await upload(dan, h, group, photoFile, 'image/jpeg');
			check(
				photo.status === 200 && photo.body?.status === 'ready' && photo.body?.mime === 'image/webp',
				`a photo upload is stored as WebP (${photo.body?.mime}, ${photo.body?.width}x${photo.body?.height}, ${photo.body?.size} bytes from ${readFileSync(photoFile).length})`,
				photo.body
			);
			const video = await upload(dan, h, group, videoFile, 'video/mp4');
			check(
				video.status === 200 && video.body?.status === 'ready' && video.body?.mime === 'video/mp4' && video.body?.size < readFileSync(videoFile).length,
				`a video upload is a smaller MP4 (${video.body?.size} bytes from ${readFileSync(videoFile).length}, ${video.body?.width}x${video.body?.height})`,
				video.body
			);
			const withMedia = await site(dan, h, 'POST', '/api/posts', {
				groupDid: group,
				text: 'Pictures from the trail',
				mediaIds: [photo.body?.id, video.body?.id].filter(Boolean)
			});
			check(withMedia.status === 200, 'a post with both', withMedia.body);
			const served = await site(ann, h, 'GET', new URL(photo.body?.url ?? '/x', 'https://x').pathname);
			check(served.status === 200 && served.headers.get('content-type') === 'image/webp', 'the photo is served to another member as image/webp', served.status);

			// Encrypted chat: the real client on both sides, over the hub's realtime connection.
			const a = await device(ann, h);
			const d = await device(dan, h);
			const chatId = await a.social.chats.openDm(dan.did);
			await a.social.chats.send(chatId, { text: 'meet at the trailhead?' });
			const got = await waitFor(d.social.chats.messages(chatId).messages, (x) => x.status === 'ready' && x.data.messages.some((y) => y.body.kind === 'message'), 20_000).catch(() => null);
			check(got && texts(got.data.messages).includes('meet at the trailhead?'), `encrypted chat: ${dan.handle} reads ${ann.handle}’s message`, got && texts(got.data.messages));
			await d.social.chats.send(chatId, { text: 'yes at nine' });
			const back = await waitFor(a.social.chats.messages(chatId).messages, (x) => x.status === 'ready' && texts(x.data.messages).includes('yes at nine'), 20_000).catch(() => null);
			check(back, 'and the answer back');
			const stored = await sql<{ ciphertext: string }[]>`SELECT ciphertext FROM social_chat_messages WHERE chat_id = ${chatId}`;
			check(stored.length === 2 && stored.every((r) => !String(r.ciphertext).includes('trailhead') && !String(r.ciphertext).includes('nine')), 'the server holds two ciphertexts, no plaintext');
			a.social.dispose();
			d.social.dispose();
		});

	// ── 4, continued: running a group ───────────────────────────────────────────────────────────────
	if (wanted(4) && !short && communitiesMade.A)
		await section(4, `${PARTS[4]} (running a group)`, async () => {
			const h = communitiesMade.A!.host;
			const as = (m: Member, method: string, path: string, body?: unknown) => site(m, h, method, path, body);
			for (const m of [ann, ben, cat]) await joinApp(m, A);
			const start = async (body: Record<string, unknown>) => {
				const made = await as(ann, 'POST', '/api/groups', { description: '', ...body });
				if (made.status !== 200) throw new Error(`starting ${String(body.name)}: ${made.text.slice(0, 200)}`);
				return String(made.body.group.did);
			};
			const open = await start({ name: `Garden ${suffix}`, address: `garden${suffix}`, visibility: 'public', joinPolicy: 'open', listed: true });
			const closed = await start({ name: `Shed ${suffix}`, address: `shed${suffix}`, visibility: 'private', joinPolicy: 'approval', listed: false });
			const onHost = async (g: string, m: Member) => (await hostView(g))?.state.members.find((x) => x.did === m.did);
			const viewer = async (m: Member, g: string) => (await as(m, 'GET', `/api/groups/${g}`)).body?.viewer;

			// Its settings.
			const renamed = await as(ann, 'PATCH', `/api/groups/${open}`, { name: `Orchard ${suffix}`, description: 'Now with trees' });
			let state = (await hostView(open))?.state;
			check(renamed.status === 200 && state?.displayName === `Orchard ${suffix}` && state.description === 'Now with trees', 'a new name and description reach the group host', renamed.body);
			await as(ann, 'PATCH', `/api/groups/${open}`, { visibility: 'private', joinPolicy: 'invite' });
			state = (await hostView(open))?.state;
			check(state?.boardPublic === false && state.joinPolicy === 'invite', 'making it private and invite-only changes both policies there', { board: state?.boardPublic, join: state?.joinPolicy });
			await as(ann, 'PATCH', `/api/groups/${open}`, { visibility: 'public', joinPolicy: 'open' });
			state = (await hostView(open))?.state;
			check(state?.boardPublic === true && state.joinPolicy === 'open', 'and back to public and open', { board: state?.boardPublic, join: state?.joinPolicy });

			// Invites, leaving and being removed.
			const invite = (m: Member) => as(ann, 'POST', `/api/groups/${closed}/invites`, { did: m.did });
			const respond = (m: Member, accept: boolean) => as(m, 'POST', '/api/invites/respond', { groupDid: closed, accept });
			await invite(ben);
			check((await viewer(ben, closed))?.status === 'invited', `${ben.handle} is invited to the private group and can see it`);
			const accepted = await respond(ben, true);
			check(accepted.body?.status === 'admitted' && (await onHost(closed, ben))?.confirmed, 'they accept: a confirmed member on the host', accepted.body);
			await invite(cat);
			const revoked = await as(ann, 'DELETE', `/api/groups/${closed}/invites${q({ did: cat.did })}`);
			const late = await respond(cat, true);
			check(revoked.status === 200 && late.status === 404 && !(await onHost(closed, cat)), 'an invite taken back can no longer be accepted', { revoked: revoked.status, late: late.status });
			await invite(cat);
			const declined = await respond(cat, false);
			check(declined.body?.status === 'declined' && (await as(cat, 'GET', `/api/groups/${closed}`)).status === 404, 'declining one leaves the group a 404 to them', declined.body);
			const left = await as(ben, 'POST', `/api/groups/${closed}/leave`, {});
			check(left.status === 200 && !(await onHost(closed, ben)), `${ben.handle} leaves, and the host no longer has them`, left.body);
			for (const m of [ben, cat, dan]) await as(m, 'POST', `/api/groups/${open}/join`, {});
			const removed = await as(ann, 'DELETE', `/api/groups/${open}/members${q({ memberDid: dan.did })}`);
			check(removed.status === 200 && !(await onHost(open, dan)), `the admin removes ${dan.handle}, who had just joined`, removed.body);
			// The host's notice of that join may still have a pass reading; it must not put them back.
			await sleep(2000);
			check((await viewer(dan, open))?.status === 'none', 'and no pass that read before puts them back');

			// Roles and what they let someone do.
			const roles = {} as Record<Power, string>;
			for (const power of POWERS) roles[power] = (await as(ann, 'PUT', `/api/groups/${open}/roles`, { name: power, color: 'mint', emoji: '🌱', powers: [power], canAssign: [] })).body?.roleId;
			const hostRoles = (await hostView(open))?.state.roles ?? [];
			check(
				POWERS.every((p) => POWER_PERMISSIONS[p].every((permission) => hostRoles.find((r) => r.roleId === roles[p])?.permissions.includes(permission))),
				'a role for each power, with that power’s permissions on the host',
				hostRoles.map((r) => [r.roleId, r.permissions.length])
			);
			const give = (m: Member, power: Power) => as(ann, 'PUT', `/api/groups/${open}/members/roles`, { memberDid: m.did, roles: [roles[power]] });
			await give(ben, 'manageEvents');
			await give(cat, 'moderate');
			check((await onHost(open, ben))?.roles.includes(roles.manageEvents) && (await viewer(ben, open))?.powers?.includes('manageEvents'), `${ben.handle} is given the events role, on the host and in the API`);
			const party = (m: Member) =>
				as(m, 'POST', '/api/events', {
					groupDid: open,
					name: 'Harvest night',
					startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
					timezone: 'America/Chicago',
					showAttendees: true,
					shareable: true,
					requiresApproval: true
				});
			const event = await party(ben);
			const uri = String(event.body?.uri);
			check(event.status === 200 && uri.includes(`/${open}/${NSID.event}/`), 'so they can write an event as the group', event.body);
			check((await party(cat)).status === 403, `${cat.handle}, without it, cannot`);

			// An event whose host says who comes.
			const rsvp = () => as(cat, 'POST', '/api/events/rsvp', { eventUri: uri, status: 'going' });
			const asked = await rsvp();
			check(asked.body?.status === 'requested' && asked.body?.ticketCode === null, `${cat.handle} asks to go: requested, with no ticket yet`, asked.body);
			const letIn = await as(ben, 'POST', '/api/events/rsvp/decide', { eventUri: uri, attendeeDid: cat.did, accept: true });
			const going = await rsvp();
			check(letIn.status === 200 && going.body?.status === 'going' && typeof going.body?.ticketCode === 'string', 'the host says yes: going, with a ticket', going.body);
			const token = String((await as(ben, 'GET', `/api/events/share-link${q({ uri })}`)).body?.url ?? '').split('/').pop();
			const shared = await site(null, h, 'GET', `/api/events/shared/${token}`);
			check(shared.status === 200 && shared.body?.event?.name === 'Harvest night' && shared.body?.viewer === null, 'its shared link reads signed out', shared.body);

			// Moderation.
			const bad = String((await as(ben, 'POST', '/api/posts', { groupDid: open, text: 'Selling leashes' })).body?.uri);
			const visible = async () => Boolean((await as(ann, 'GET', `/api/users/${ben.did}/profile`)).body?.posts?.some((p: any) => p.uri === bad));
			const shownFirst = await visible();
			const hide = (m: Member, hidden: boolean) => as(m, 'POST', '/api/moderation/hide', { uri: bad, hidden });
			const hidden = await hide(cat, true);
			const labelled = (await recordsIn(boardOf(open))).some((r) => r.collection === NSID.label && r.value?.uri === bad);
			check(shownFirst && hidden.status === 200 && labelled && !(await visible()), `${cat.handle}, a moderator, hides a post: the group’s label is on the host and the post is gone from view`, hidden.body);
			check((await hide(ben, false)).status === 403, 'its author cannot bring it back');
			check((await hide(cat, false)).status === 200 && (await visible()), 'the moderator can');
			const queue = async () => (await as(ann, 'GET', `/api/groups/${open}/moderation/queue`)).body?.subjects?.find((x: any) => x.subject === bad);
			await as(ann, 'POST', '/api/reports', { groupDid: open, subject: bad, reason: 'spam' });
			const reported = await queue();
			await as(ann, 'POST', '/api/moderation/resolve', { groupDid: open, subject: bad });
			const resolved = await queue();
			check(reported?.status === 'open' && resolved?.status === 'resolved', 'a report waits in the queue until someone resolves it', { reported: reported?.status, resolved: resolved?.status });
		});

	// ── 5. Someone from B adds a group of A ─────────────────────────────────────────────────────────
	if (wanted(5) && group && communitiesMade.B)
		await section(5, PARTS[5]!, async () => {
			const hb = communitiesMade.B!.host;
			await joinApp(ben, B);
			const preview = await site(ben, hb, 'GET', `/api/groups/${group}`);
			check(preview.status === 200 && preview.body?.group?.did === group, `${ben.handle}, in ${B}’s app, opens a direct link to ${A}’s group`, preview.body);
			const add = await site(ben, hb, 'POST', '/api/community/added-groups', {
				groupDid: group
			});
			check(add.status === 200, `they add it to ${B}’s app`, add.body);
			const list = await site(ben, hb, 'GET', '/api/community/added-groups');
			check(
				list.body?.groups?.some((g: any) => g.did === group),
				'it is listed among their added groups',
				list.body
			);
			check((await sql`SELECT 1 FROM community_groups WHERE group_did = ${group} AND community_id = ${communitiesMade.A!.id}`).length === 1, `and still belongs to ${A}`);
			const join = await site(ben, hb, 'POST', `/api/groups/${group}/join`, {});
			check(join.status === 200 && join.body?.status === 'admitted', 'they join it from there', join.body);
			const c = await site(ben, hb, 'POST', '/api/comments', {
				postUri: post,
				text: 'From Birch'
			});
			check(c.status === 200, 'they comment on a post', c.body);
			const r = await site(ben, hb, 'POST', '/api/events/rsvp', {
				eventUri,
				status: 'going'
			});
			check(r.status === 200 && r.body?.status === 'going', 'they RSVP to its event', r.body);
			const seenInA = await site(ann, communitiesMade.A!.host, 'GET', `/api/users/${dan.did}/profile`);
			check(seenInA.body?.posts?.find((x: any) => x.uri === post)?.commentCount === 2, `${A}’s people see the comment`);
			const inB = await site(ben, hb, 'GET', '/api/community/groups');
			check(!inB.body?.groups?.some((g: any) => g.did === group), `it is not one of ${B}’s own groups`, inB.body);
		});

	// ── 7. The reconciler ─────────────────────────────────────────────────────────────────────────
	if (wanted(7) && group)
		await section(7, PARTS[7]!, async () => {
			const h = communitiesMade.A!.host;
			const board = boardOf(group);
			const rev1 = await reading.revision(board, null);
			const rev1b = await reading.revision(board, rev1);
			check(typeof rev1 === 'string' && rev1.length > 0, `spaceRevision on the real host answers a revision (${rev1})`);
			check(rev1b === rev1, 'asked again after that revision, with nothing new: the same', rev1b);
			const marks = await sql<{ key: string; rev: string }[]>`SELECT key, rev FROM social_sync_marks WHERE group_did = ${group}`;
			check(marks.length > 0, `the app keeps its marks in social_sync_marks (${marks.length} for the group)`, marks);

			// Another client writes a post on the PDS; the notice reaches the app.
			const profileText = async (rkey: string) =>
				(((await site(ann, h, 'GET', `/api/users/${dan.did}/profile`)).body?.posts ?? []) as { uri: string; text: string }[]).find((p) => p.uri.endsWith(`/${rkey}`))?.text;
			const k1 = tid();
			const n0 = notices.length;
			await pdsWrite(dan, 'com.atproto.space.putRecord', {
				space: spaceUri(board),
				repo: dan.did,
				collection: NSID.post,
				rkey: k1,
				record: {
					$type: NSID.post,
					text: 'Written by another app',
					createdAt: new Date().toISOString()
				}
			});
			check(await until(async () => (await profileText(k1)) === 'Written by another app', 30_000), 'a post written on the PDS by another client shows in the app');
			check(
				notices.slice(n0).some((n) => n.kind.endsWith('notifySpaceUpdate') || n.kind === '' || n.kind.includes('#')),
				'by way of a notice from the group host',
				notices.slice(n0)
			);
			const rev2 = await reading.revision(board, rev1);
			check(rev2 && rev2 !== rev1, 'and the space’s revision moved', {
				rev1,
				rev2
			});

			// A notice lost: the relay answers the host and drops it. Then a restart, whose first sweep
			// (sweepOnce, five seconds after start) resumes from the marks and reads what moved.
			dropNotices = true;
			const k2 = tid();
			const n1 = notices.length;
			await pdsWrite(dan, 'com.atproto.space.putRecord', {
				space: spaceUri(board),
				repo: dan.did,
				collection: NSID.post,
				rkey: k2,
				record: {
					$type: NSID.post,
					text: 'Notice lost',
					createdAt: new Date().toISOString()
				}
			});
			await until(async () => notices.length > n1, 15_000, 200);
			await sleep(3000);
			check(notices.slice(n1).some((n) => n.dropped) && (await profileText(k2)) === undefined, 'with its notice dropped, the post is not in the app', notices.slice(n1));
			dropNotices = false;
			const marksBefore = await sql<{ key: string; rev: string; at: Date }[]>`SELECT key, rev, at FROM social_sync_marks WHERE group_did = ${group} ORDER BY key`;
			await stopApp();
			await startApp();
			const mark = appLog.length;
			check(await until(async () => (await profileText(k2)) === 'Notice lost', 60_000, 1000), 'after a restart the first sweep picks it up');
			const marksAfter = await sql<{ key: string; rev: string; at: Date }[]>`SELECT key, rev, at FROM social_sync_marks WHERE group_did = ${group} ORDER BY key`;
			// A mark the app held before the restart moves only where the space changed. A key it did not
			// hold (the group's own repo, read by a sweep for the first time) is a first read, not a re-read.
			const short = (key: string) => key.split('/').slice(-2).join('/');
			const moved = marksAfter
				.filter((m) => {
					const b = marksBefore.find((x) => x.key === m.key);
					return b && b.rev !== m.rev;
				})
				.map((m) => short(m.key));
			const kept = marksBefore.filter((b) => marksAfter.find((m) => m.key === b.key)?.rev === b.rev).map((b) => short(b.key));
			const first = marksAfter.filter((m) => !marksBefore.some((b) => b.key === m.key)).map((m) => short(m.key));
			check(
				moved.includes('space.dogpark.board/self') && moved.every((k) => k.includes('board') || k.includes('members') || k.includes('meta')) && kept.length > 0,
				`resuming from social_sync_marks: the board moved (${moved.join(', ')}), the rest kept their marks (${kept.join(', ')})${first.length ? `; read for the first time: ${first.join(', ')}` : ''}`,
				{ moved, kept, first }
			);
			void mark;
			(globalThis as Record<string, unknown>).__expiryGroup = group;
		});

	// ── 6. Deleting ───────────────────────────────────────────────────────────────────────────────
	if (wanted(6) && communitiesMade.A && communitiesMade.B)
		await section(6, PARTS[6]!, async () => {
			const h = communitiesMade.A!.host;
			await joinApp(ann, A);
			await joinApp(dan, A);
			// By its own admin.
			const own = await site(dan, h, 'POST', '/api/groups', {
				name: `Doomed ${suffix}`,
				address: `doomed${suffix}`,
				visibility: 'private',
				joinPolicy: 'invite',
				listed: false
			});
			const g1 = own.body?.group?.did ?? '';
			check(own.status === 200, `${dan.handle} starts a private group in ${A}`, own.body);
			const del1 = await site(dan, h, 'DELETE', `/api/groups/${g1}`);
			check(del1.status === 200, 'and deletes it', del1.body);
			check(!(await hostHasRepo(g1)) && !(await hostResolve(`doomed${suffix}${net.groupHost.handleDomain}`)), 'the group host has it no more', g1);
			check(
				(await sql`SELECT 1 FROM social_groups WHERE did = ${g1}`).length === 0 && (await sql`SELECT 1 FROM community_groups WHERE group_did = ${g1}`).length === 0,
				'and neither has our database'
			);
			const plc = await fetch(`${net.plc}/${g1}`);
			check(plc.status === 404 || plc.status === 410, `its DID is tombstoned in the PLC directory (${plc.status})`);

			// By a community admin who is not in it.
			const other = await site(dan, h, 'POST', '/api/groups', {
				name: `Secret ${suffix}`,
				address: `secret${suffix}`,
				visibility: 'private',
				joinPolicy: 'invite',
				listed: false
			});
			const g2 = other.body?.group?.did ?? '';
			const p = await site(dan, h, 'POST', '/api/posts', {
				groupDid: g2,
				text: 'Private words'
			});
			const listed = await site(ann, h, 'GET', '/api/community/groups');
			const row = listed.body?.groups?.find((g: any) => g.did === g2);
			check(row && !JSON.stringify(row).includes('Private words'), `${ann.handle} (runs ${A}) sees the private group in the community’s list, and nothing inside it`, row);
			check((await site(ann, h, 'GET', `/api/groups/${g2}`)).body?.viewer?.status !== 'member', 'they are not a member of it');
			const stranger = await site(ben, communitiesMade.B!.host, 'DELETE', `/api/groups/${g2}`);
			check(stranger.status === 403 || stranger.status === 404, `someone who runs another community cannot delete it (${stranger.status})`);
			const del2 = await site(ann, h, 'DELETE', `/api/groups/${g2}${q({ reason: 'Not for this community' })}`);
			check(del2.status === 200 && p.status === 200, `${ann.handle} deletes it for the community (deleteGroupForCommunity)`, del2.body);
			check(!(await hostHasRepo(g2)), 'the group host has it no more');
			check(
				(await sql`SELECT 1 FROM social_groups WHERE did = ${g2}`).length === 0 && (await sql`SELECT 1 FROM social_posts WHERE group_did = ${g2}`).length === 0,
				'its rows and posts are gone from our database'
			);
			const deletions = await site(ann, h, 'GET', '/api/community/deletions');
			check(
				deletions.body?.deletions?.some((d: any) => d.groupDid === g2 || d.did === g2),
				'the community’s list of deletions names it',
				deletions.body
			);
			const posts = await (async () => {
				const res = await (
					await agentOf(dan)
				).fetchHandler(`/xrpc/com.atproto.space.listRecords?${new URLSearchParams({ space: spaceUri(boardOf(g2)), repo: dan.did, collection: NSID.post })}`, { method: 'GET' });
				return { status: res.status, body: await res.text() };
			})();
			console.log(`# after the delete, ${dan.handle}'s own PDS answers ${posts.status} for their post in that space`);

			// A community. Its page promises: the groups stay, people's accounts and chats stay.
			const homeB = communitiesMade.B!.home;
			const del = await action(ben, PLATFORM_HOST, `/manage/${B}?/delete`, {
				confirm: B
			});
			check(del.status === 303, `${ben.handle} deletes ${B}`, del.status);
			check(!(await communityRow(B)), 'its row is gone');
			check((await sql`SELECT 1 FROM community_slugs WHERE slug = ${B}`).length === 1, 'its address stays taken');
			const gone = await fetch(`${FRONT}/`, {
				headers: { host: `${communityHost(B)}:${PORT}`, accept: 'text/html' },
				redirect: 'manual',
				...insecure
			});
			check(gone.status === 404, `${communityHost(B)} answers 404`, gone.status);
			check(await hostHasRepo(homeB), 'its home group is still on the group host, as the page promises');
			const recs = await recordsIn(boardOf(homeB)).catch(() => []);
			check(
				!recs.some((r) => r.collection === 'space.dogpark.community'),
				'and no longer publishes the community record',
				recs.map((r) => r.collection)
			);
			const stillHandle = await hostResolve(communityHost(B));
			console.log(`# after the delete, the group host still resolves ${communityHost(B)} to ${stillHandle}`);
			check((await sql`SELECT 1 FROM community_added_groups WHERE group_did = ${group}`).length === 0, `${ben.handle}’s added group in ${B} is forgotten`);
			check((await site(ben, communitiesMade.A!.host, 'GET', `/api/groups/${group}`)).status !== 500, 'their membership of A’s group is untouched');

			// An account.
			await signInOnPlatform(dan);
			const [acc] = await sql<{ id: string }[]>`SELECT id FROM accounts WHERE did = ${dan.did}`;
			const gone2 = await action(dan, PLATFORM_HOST, '/account?/delete', {
				confirm: dan.handle
			});
			check(gone2.status === 303, `${dan.handle} deletes their data`, gone2.status);
			check(
				(await sql`SELECT 1 FROM accounts WHERE did = ${dan.did}`).length === 0 && (await sql`SELECT 1 FROM sessions WHERE account_id = ${acc?.id ?? null}`).length === 0,
				'their account row and every session are gone'
			);
			check((await sql`SELECT 1 FROM oauth_sessions WHERE did = ${dan.did}`).length === 0, 'their OAuth session is gone');
			check((await sql`SELECT 1 FROM social_users WHERE did = ${dan.did}`).length === 0, 'their social profile row is gone');
			check((await site(dan, h, 'GET', '/api/me')).status === 401, `their session at ${A} no longer works`);
			check(Boolean(await resolveAtPds(dan.handle)), 'their atproto account stays on the PDS, as the page says');
			const stillMember = (await hostView(group))?.state.members.some((x) => x.did === dan.did);
			check(stillMember, 'their group memberships stay on the group host, as the page says');
			const left = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM social_memberships WHERE member_did = ${dan.did}`;
			const posts2 = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM social_posts WHERE author_did = ${dan.did}`;
			console.log(`# after deleting their data, the index still has ${left[0]?.n} memberships and ${posts2[0]?.n} posts by ${dan.handle}`);
		});

	// ── 7, last: a registration that lapsed ───────────────────────────────────────────────────────
	const expiryGroup = (globalThis as Record<string, unknown>).__expiryGroup as string | undefined;
	if (wanted(7) && expiryGroup && !process.env.CHECK_SKIP_EXPIRY)
		await section(7, `${PARTS[7]} (registrationExpired)`, async () => {
			// The app registered for the board when the group was made; that registration lapses with
			// its credential. A change after that comes as registrationExpired, which renews and reads.
			const [made] = await sql<{ createdAt: Date }[]>`SELECT created_at FROM social_groups WHERE did = ${expiryGroup}`;
			const age = Date.now() - new Date(made?.createdAt ?? Date.now()).getTime();
			const wait = Math.max(0, 11 * 60_000 - age);
			console.log(`# waiting ${Math.round(wait / 1000)} s for the board's registration to lapse`);
			await sleep(wait);
			const h = communitiesMade.A!.host;
			const n0 = notices.length;
			const k = tid();
			await pdsWrite(ann, 'com.atproto.space.putRecord', {
				space: spaceUri(boardOf(expiryGroup)),
				repo: ann.did,
				collection: NSID.post,
				rkey: k,
				record: {
					$type: NSID.post,
					text: 'After the lapse',
					createdAt: new Date().toISOString()
				}
			});
			const seen = await until(async () => ((await site(ann, h, 'GET', `/api/users/${ann.did}/profile`)).body?.posts ?? []).some((p: any) => p.uri.endsWith(`/${k}`)), 60_000, 1000);
			const kinds = notices.slice(n0).map((n) => n.kind);
			check(
				kinds.some((x) => x.endsWith('#registrationExpired')),
				'the host sends registrationExpired after the registration lapsed',
				kinds
			);
			check(seen, 'and the app reads the space and shows the post');
			const n1 = notices.length;
			const k2 = tid();
			await pdsWrite(ann, 'com.atproto.space.putRecord', {
				space: spaceUri(boardOf(expiryGroup)),
				repo: ann.did,
				collection: NSID.post,
				rkey: k2,
				record: {
					$type: NSID.post,
					text: 'After renewing',
					createdAt: new Date().toISOString()
				}
			});
			const seen2 = await until(async () => ((await site(ann, h, 'GET', `/api/users/${ann.did}/profile`)).body?.posts ?? []).some((p: any) => p.uri.endsWith(`/${k2}`)), 30_000, 1000);
			check(seen2 && notices.slice(n1).some((n) => !n.kind.endsWith('#registrationExpired')), 'the next change comes as an ordinary notice again: the registration was renewed', notices.slice(n1));
		});
	await section(0, `${PARTS[0]} (what the app logged)`, async () => {
		const all = appLog.join('\n');
		const siteKey = (JSON.parse(readFileSync(join(dataDir, 'site-did.jwk.json'), 'utf8')) as { d: string }).d;
		check(!all.includes(siteKey) && !/eyJ[\w-]{20,}\.eyJ/.test(all), 'no site key and no JWT in the app’s log');
		check(!Object.values(people).some((m) => all.includes(m.email) || all.includes(m.password)), 'and nobody’s email or password');
	});
} catch (e) {
	check(false, `the run stopped: ${e instanceof Error ? e.message : String(e)}`);
	if (e instanceof Error) console.log(e.stack);
} finally {
	await browser?.close().catch(() => undefined);
	await stopApp();
	relay.stop(true);
	await sql.end({ timeout: 2 });
	writeFileSync(join(dataDir, '..', 'app-last.log'), appLog.join('\n'));
}

console.log('\n# summary');
for (const [n, name] of Object.entries(PARTS)) {
	const t = tally.get(Number(n));
	if (!t) continue;
	const passed = t.failed.length === 0;
	if (!passed) exitCode = 1;
	console.log(`${passed ? 'PASS' : 'FAIL'}  ${n}. ${name}: ${t.ok} of ${t.ok + t.failed.length} checks${passed ? '' : `; failed: ${t.failed.join('; ')}`}`);
}
process.exit(exitCode);
