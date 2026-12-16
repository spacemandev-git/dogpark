/**
 * Groups across deployments (docs/federation.md) against real servers: two whole deployments on
 * this machine, each with its own PDS and group host, sharing only a PLC directory. A person of
 * each signs in through its pages in Chrome, starts a group at home, and adds and uses the other's.
 * Nothing is mocked.
 *
 *   ./scripts/atproto-dev/start.sh && ATPROTO_DEV_NET=2 ./scripts/atproto-dev/start.sh
 *   DATABASE_URL_1=postgres://… DATABASE_URL_2=postgres://… bun scripts/atproto-dev/federation-check.ts
 *
 * `--second <dir>` runs the second app from another checkout (`../oniondao-webapp`). `--keep` leaves
 * both apps running afterwards, to look at. Both databases must be the apps' own and migrated.
 * Prints `ok`/`not ok` per check and exits non-zero if any failed.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer-core';
import { NSID, SELF, parseRecordUri, type FederationService, type RemoteLookup } from '../../packages/shared/src/index.ts';
import { passwordAgent } from '../../packages/api/src/atproto/live/agents.ts';
import { createSpaceReading } from '../../packages/api/src/atproto/live/read.ts';
import { connectRealtime } from '../../packages/index/src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const secondDir = args.includes('--second') ? resolve(args[args.indexOf('--second') + 1] ?? '') : root;
const keep = args.includes('--keep');
const suffix = Math.random().toString(36).slice(2, 7);
const insecure = { tls: { rejectUnauthorized: false } } as RequestInit;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ----- Reporting ----------------------------------------------------------------------------------

let step = 0;
const failed: string[] = [];
function check(ok: unknown, what: string, detail?: unknown): boolean {
	step += 1;
	if (!ok) failed.push(what);
	console.log(`${ok ? 'ok' : 'not ok'} ${step} - ${what}${ok || detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 600)}`}`);
	return Boolean(ok);
}

async function until<T>(probe: () => Promise<T>, ms = 20_000, every = 250): Promise<T> {
	const deadline = Date.now() + ms;
	let last = await probe().catch(() => undefined as T);
	while (!last && Date.now() < deadline) {
		await sleep(every);
		last = await probe().catch(() => undefined as T);
	}
	return last;
}

// ----- A deployment ---------------------------------------------------------------------------------

interface Network {
	plc: string;
	pds: string;
	appPublicUrl: string;
	appHost: string;
	appPort: number;
	frontPort: number;
	frontCert: string;
	handleDomain: string;
	groupHost: { url: string };
	serviceAccount: { handle: string; password: string };
}

interface Side {
	name: string;
	net: Network;
	dir: string;
	env: Record<string, string>;
	/** `host:port`, as other deployments name it. */
	host: string;
	log: string[];
	app: ChildProcess | null;
	/** Whether the app is a platform of communities; Onion DAO's is one place. */
	platform: boolean;
}

function side(name: string, dataDir: string, dir: string, databaseUrl: string | undefined): Side {
	if (!databaseUrl) throw new Error('Set DATABASE_URL_1 and DATABASE_URL_2 to databases of the apps’ own.');
	const net = JSON.parse(readFileSync(join(dataDir, 'network.json'), 'utf8')) as Network;
	const env = Object.fromEntries(
		readFileSync(join(dataDir, 'app.env'), 'utf8')
			.split('\n')
			.filter((l) => /^[A-Z_]+=/.test(l))
			.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^'(.*)'$/, '$1')])
	) as Record<string, string>;
	return {
		name,
		net,
		dir,
		host: new URL(net.appPublicUrl).host,
		log: [],
		app: null,
		platform: dir === root,
		env: { ...env, DATABASE_URL: databaseUrl, SOCIAL_ENABLED: '1', DEV_AUTH: '0', NODE_EXTRA_CA_CERTS: net.frontCert, VITE_CACHE_DIR: join(dataDir, 'vite-cache'), SVELTE_KIT_DIR: join(dataDir, 'svelte-kit') }
	};
}

const one = side('dogpark', join(here, '.data'), root, process.env.DATABASE_URL_1);
const two = side('onion', join(here, '.data/onion'), secondDir, process.env.DATABASE_URL_2);
one.env.FEDERATION_PEERS = two.host;
two.env.FEDERATION_PEERS = one.host;

async function startApp(s: Side) {
	const health = async () => {
		const res = await fetch(`http://127.0.0.1:${s.net.appPort}/healthz`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
		return res?.ok ? res.text() : '';
	};
	if (await health()) throw new Error(`Something already answers on port ${s.net.appPort}.`);
	s.app = spawn('bun', ['--bun', 'vite', 'dev', '--port', String(s.net.appPort), '--strictPort'], {
		cwd: s.dir,
		env: { ...(process.env as Record<string, string>), ...s.env },
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const lines = (chunk: Buffer) => s.log.push(...chunk.toString().split('\n').filter((l) => l.trim()));
	s.app.stdout?.on('data', lines);
	s.app.stderr?.on('data', lines);
	const ready = await until(
		async () => {
			const text = await health();
			// The social space starts on the first request that needs it.
			if (text && !text.includes('social: ready')) await call(s, null, s.net.appHost, 'GET', '/api/me').catch(() => null);
			return text.includes('social: ready');
		},
		120_000,
		500
	);
	if (!ready) throw new Error(`${s.name} did not come up:\n${s.log.slice(-30).join('\n')}`);
}

function stopApp(s: Side) {
	if (!s.app?.pid) return;
	try {
		process.kill(-s.app.pid, 'SIGTERM');
	} catch {
		// Gone already.
	}
}

// ----- A person ---------------------------------------------------------------------------------------

interface Member {
	side: Side;
	name: string;
	handle: string;
	password: string;
	did: string;
	context: BrowserContext;
	/** The host of the app they use: their community's, or the site's own. */
	at: string;
	cookies: Map<string, string>;
}

interface Answer {
	status: number;
	// Checked field by field below; `any` keeps those checks short.
	body: any;
	text: string;
	headers: Headers;
}

async function call(s: Side, who: Member | null, host: string, method: string, path: string, body?: unknown): Promise<Answer> {
	const origin = `https://${host}:${s.net.frontPort}`;
	const headers: Record<string, string> = { host: `${host}:${s.net.frontPort}`, origin, accept: 'application/json' };
	const cookie = who?.cookies.get(host);
	if (cookie) headers.cookie = cookie;
	let payload: BodyInit | undefined;
	if (body instanceof FormData || body instanceof URLSearchParams) payload = body;
	else if (body !== undefined) {
		payload = JSON.stringify(body);
		headers['content-type'] = 'application/json';
	}
	const res = await fetch(`https://127.0.0.1:${s.net.frontPort}${path}`, { method, headers, body: payload, redirect: 'manual', ...insecure });
	const text = await res.text();
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(text);
	} catch {
		// A page or a file.
	}
	return { status: res.status, body: parsed, text, headers: res.headers };
}
const as = (m: Member, method: string, path: string, body?: unknown) => call(m.side, m, m.at, method, path, body);
/** The same, at the group's home, the way the member's browser asks: through their own app. */
const away = (m: Member, home: Side, method: string, path: string, body?: unknown) => as(m, method, `/remote/${home.host}${path}`, body);

async function newMember(s: Side, browser: Browser, name: string): Promise<Member> {
	const admin = `Basic ${Buffer.from(`admin:${s.env.PDS_ADMIN_PASSWORD}`).toString('base64')}`;
	const pds = async (nsid: string, body: unknown, authorization?: string) => {
		const res = await fetch(`${s.net.pds}/xrpc/${nsid}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
			body: JSON.stringify(body)
		});
		if (!res.ok) throw new Error(`${nsid}: ${res.status} ${await res.text()}`);
		return (await res.json()) as Record<string, string>;
	};
	const handle = `${name}${suffix}${s.net.handleDomain}`;
	const password = `check-${name}-${suffix}`;
	const { code } = await pds('com.atproto.server.createInviteCode', { useCount: 1 }, admin);
	const made = await pds('com.atproto.server.createAccount', { handle, email: `${name}${suffix}@dogpark.test`, password, inviteCode: code });
	return { side: s, name, handle, password, did: made.did!, context: await browser.createBrowserContext(), at: s.net.appHost, cookies: new Map() };
}

async function clickButton(page: Page, label: RegExp): Promise<boolean> {
	for (const button of await page.$$('button')) {
		const text = await button.evaluate((el) => (el.textContent ?? '').trim());
		if (!label.test(text) || !(await button.isVisible())) continue;
		await button.click().catch(() => button.evaluate((el) => (el as HTMLElement).click()));
		return true;
	}
	return false;
}

const settle = (page: Page) => page.waitForNetworkIdle({ idleTime: 300, timeout: 5_000 }).catch(() => undefined);

/** Through whatever stands between `page` and the app: the sign-in form, the PDS, the terms, "Continue". */
async function throughSignIn(page: Page, m: Member, arrived: (url: URL) => boolean) {
	const deadline = Date.now() + 90_000;
	let typed = false;
	while (!arrived(new URL(page.url()))) {
		if (Date.now() > deadline) throw new Error(`${m.handle} is stuck at ${page.url()}: ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`);
		if (page.url().startsWith(m.side.net.pds)) {
			const password = await page.$('input[type="password"]');
			if (!typed && password && (await password.isVisible())) {
				await password.type(m.password);
				typed = true;
				await clickButton(page, /^(sign in|next|continue)$/i);
			} else if (!(await clickButton(page, /^(accept|authorize|allow)$/i))) await sleep(300);
		} else if (new URL(page.url()).pathname.startsWith('/terms/accept')) {
			await page.click('input[type="checkbox"][name="agree"]').catch(() => undefined);
			await page.click('form[method="POST"]:not([action]) button[type="submit"]').catch(() => undefined);
		} else if (await page.$('form[action="?/continue"] button')) {
			await page.click('form[action="?/continue"] button').catch(() => undefined);
		} else {
			const field = await page.$('input[name="handle"]');
			if (field && !(await field.evaluate((el) => (el as HTMLInputElement).value))) await field.type(m.handle);
			if (field) await page.evaluate(() => (document.querySelector('input[name="handle"]') as HTMLInputElement).form?.requestSubmit()).catch(() => undefined);
		}
		await settle(page);
		await sleep(150);
	}
}

/** Signs in on `host`, lands in its app, finishes onboarding, and keeps the session for `call`. */
async function enter(m: Member, host: string) {
	const page = await m.context.newPage();
	try {
		await page.setBypassServiceWorker(true);
		const landing = host === m.side.net.appHost && m.side.platform ? '/account' : '/home';
		await page.goto(`https://${host}:${m.side.net.frontPort}/login?returnTo=${landing}`, { waitUntil: 'load' });
		await throughSignIn(page, m, (url) => url.hostname === host && (url.pathname.startsWith(landing) || url.pathname.startsWith('/onboarding')));
		await settle(page);
		for (const c of await m.context.cookies()) if (/session$/.test(c.name)) m.cookies.set(c.domain.replace(/^\./, ''), `${c.name}=${c.value}`);
		m.at = host;
		if (landing === '/account') return;
		const me = await as(m, 'GET', '/api/me');
		if (me.status !== 200) throw new Error(`/api/me for ${m.handle}: ${me.status} ${me.text.slice(0, 300)}`);
		if (!me.body.onboarded) await as(m, 'POST', '/api/me/onboarding', { displayName: m.name, bio: '' });
	} finally {
		await page.close();
	}
}

/** A place where this person may start groups: a community of their own, or the site itself. */
async function settleIn(m: Member, slug: string) {
	if (!m.side.platform) return enter(m, m.side.net.appHost);
	await enter(m, m.side.net.appHost);
	const form = new URLSearchParams({ name: `${m.name}’s place`, slug, description: 'Made by the two-deployment check', accent: '#2f8f65', listed: 'on' });
	const made = await call(m.side, m, m.at, 'POST', '/start', form);
	// A form action asked for JSON answers 200 and says where it would have gone.
	if (made.body?.status !== 303) throw new Error(`/start: ${made.status} ${made.text.slice(0, 300)}`);
	const page = await m.context.newPage();
	await page.setBypassServiceWorker(true);
	await page.goto(`${m.side.net.appPublicUrl}/manage/${slug}`, { waitUntil: 'domcontentloaded' });
	const host = `${slug}.${m.side.net.appHost}`;
	const active = await until(
		async () => {
			const found = await call(m.side, null, m.side.net.appHost, 'GET', `/xrpc/space.dogpark.federation.getCommunity?community=${host}:${m.side.net.frontPort}`);
			return found.status === 200;
		},
		90_000,
		500
	);
	await page.close();
	if (!active) throw new Error(`${host} did not open.`);
	await enter(m, host);
}

interface Group {
	did: string;
	handle: string;
}

async function startGroup(m: Member, name: string, options: { visibility?: string; joinPolicy?: string; listed?: boolean } = {}): Promise<Group> {
	const made = await as(m, 'POST', '/api/groups', { name, address: `${name.toLowerCase().replace(/\W+/g, '-')}-${suffix}`, description: `${name}, for the check`, visibility: 'public', joinPolicy: 'open', listed: true, ...options });
	if (made.status !== 200) throw new Error(`Starting ${name}: ${made.status} ${made.text.slice(0, 300)}`);
	return made.body.group as Group;
}

async function lookUp(m: Member, q: string): Promise<RemoteLookup> {
	const found = await as(m, 'GET', `/api/federation/lookup?${new URLSearchParams({ q })}`);
	if (found.status !== 200) throw new Error(`Looking up ${q}: ${found.status} ${found.text.slice(0, 300)}`);
	return found.body as RemoteLookup;
}

/** A group's posts at its home, live, through the member's own app, as their browser would watch them. */
function watchPosts(m: Member, home: Side, groupDid: string) {
	const origin = `https://${m.at}:${m.side.net.frontPort}`;
	const realtime = connectRealtime({
		baseUrl: `${origin}/remote/${home.host}`,
		fetch: (input, init) => {
			const url = new URL(input);
			const headers = new Headers(init.headers);
			headers.set('host', url.host);
			headers.set('origin', origin);
			headers.set('cookie', m.cookies.get(m.at) ?? '');
			return fetch(`https://127.0.0.1:${m.side.net.frontPort}${url.pathname}${url.search}`, { ...init, headers, ...insecure });
		}
	});
	let posts: string[] = [];
	realtime.subscribe('group_posts', [groupDid, 50], (rows) => (posts = rows.map((row) => row.text)));
	return {
		shows: (text: string) => until(async () => posts.includes(text), 10_000, 100),
		lost: (text: string) => until(async () => !posts.includes(text), 10_000, 100),
		close: () => realtime.close()
	};
}

// ----- One direction: `guest`, whose app is elsewhere, at `host`'s group ----------------------------

async function visit(guest: Member, owner: Member) {
	const home = owner.side;
	console.log(`\n# ${guest.name} of ${guest.side.name} visits ${home.name}`);
	const open = await startGroup(owner, `Walks ${home.name}`);
	const closed = await startGroup(owner, `Secret ${home.name}`, { visibility: 'private', joinPolicy: 'invite', listed: false });
	const asks = await startGroup(owner, `Ask ${home.name}`, { joinPolicy: 'approval' });

	const record = await fetch(`${home.net.groupHost.url}/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo: open.did, collection: NSID.groupHome, rkey: SELF })}`);
	const value = ((await record.json().catch(() => null)) as { value?: { service?: string } } | null)?.value;
	check(value?.service === `did:web:${home.host.replace(':', '%3A')}`, 'a new group’s own public record names its home', value);

	// Finding and adding
	const described = (await call(home, null, home.net.appHost, 'GET', '/xrpc/space.dogpark.federation.describe')).body as FederationService;
	check(described?.version === 1 && described.service === `did:web:${home.host.replace(':', '%3A')}`, 'the deployment describes itself', described);
	// A platform's community is at its own host; a site that is one community (Onion DAO) is at the site's.
	const community = await lookUp(guest, `${owner.at}:${home.net.frontPort}`);
	check(community.community && community.groups.some((g) => g.did === open.did), 'a community is found by its address, with its listed groups', community);
	check(!community.groups.some((g) => g.did === closed.did), 'its private group is not among them');
	const directory = await as(guest, 'GET', '/api/federation/directory');
	check(directory.status === 200 && (!home.platform || directory.body.communities.length > 0), 'the peers’ communities are listed', directory.body);
	const found = await lookUp(guest, open.handle);
	check(found.home === home.host && found.groups[0]?.did === open.did, 'a group is found by its handle', found);
	const added = await as(guest, 'POST', '/api/federation/groups', { home: home.host, did: open.did, terms: found.terms?.version ?? null });
	check(added.status === 200, 'the group is added', added.text);
	const mine = await as(guest, 'GET', '/api/federation/groups');
	check(mine.body?.groups?.some((g: { did: string }) => g.did === open.did), 'and stays in the person’s list', mine.body);
	const own = await as(owner, 'POST', '/api/federation/groups', { home: home.host, did: open.did, terms: null });
	check(own.status >= 400, 'a group cannot be added to its own home as a foreign one', own.body);

	// Reading
	const seen = await away(guest, home, 'GET', `/api/groups/${open.did}`);
	check(seen.status === 200, 'a public group is read before joining', seen.text);
	const hidden = await away(guest, home, 'GET', `/api/groups/${closed.did}`);
	check(hidden.status === 404 || hidden.status === 403, 'a private group is not', { status: hidden.status, text: hidden.text.slice(0, 200) });
	const early = await away(guest, home, 'POST', '/api/posts', { groupDid: open.did, text: 'too soon' });
	check(early.status === 403, 'nobody posts before joining', { status: early.status, text: early.text.slice(0, 200) });

	// Joining and posting
	const joined = await away(guest, home, 'POST', `/api/groups/${open.did}/join`, {});
	check(joined.body?.status === 'admitted', 'they join an open group', joined.text);
	const members = await as(owner, 'GET', `/api/groups/${open.did}/members`);
	check(JSON.stringify(members.body).includes(guest.did), 'the owner sees them as a member', members.text.slice(0, 300));
	check(JSON.stringify(members.body).includes(guest.handle), 'under their handle', members.text.slice(0, 300));

	const live = watchPosts(guest, home, open.did);
	const text = `hello from ${guest.side.name} ${suffix}`;
	const posted = await away(guest, home, 'POST', '/api/posts', { groupDid: open.did, text });
	const uri = String(posted.body?.uri ?? '');
	check(posted.status === 200 && parseRecordUri(uri)?.repo === guest.did, 'their post is written as theirs', posted.text);
	check(await live.shows(text), 'and arrives in their live view');
	const service = await passwordAgent(home.net.pds, home.net.serviceAccount.handle, home.net.serviceAccount.password);
	const reading = createSpaceReading(service, home.net.plc, true, fetch);
	let inSpace = false;
	for await (const r of reading.records({ authority: open.did, type: NSID.boardSpace, skey: SELF })) inSpace ||= r.uri === uri;
	check(inSpace, 'the record is in the group’s space, read from their own account server');

	const hostPost = await as(owner, 'POST', '/api/posts', { groupDid: open.did, text: `welcome ${suffix}` });
	check(await live.shows(`welcome ${suffix}`), 'the owner’s post reaches them live');
	const comment = await away(guest, home, 'POST', '/api/comments', { postUri: hostPost.body.uri, text: 'thank you' });
	check(comment.status === 200, 'they comment on it', comment.text);
	const edited = await away(guest, home, 'PATCH', '/api/posts', { uri, text: `${text}, edited` });
	check(edited.status === 200 && (await live.shows(`${text}, edited`)), 'they edit their post', edited.text);

	// A photo, there and back through their own app
	const form = new FormData();
	form.append('scopeKind', 'group');
	form.append('scopeId', open.did);
	form.append('file', new Blob([readFileSync(join(root, 'scripts/brand/dog.png'))], { type: 'image/png' }), 'dog.png');
	const uploaded = await away(guest, home, 'POST', '/api/media', form);
	const mediaId = String(uploaded.body?.id ?? '');
	check(uploaded.status === 200 && mediaId, 'a photo is uploaded', uploaded.text.slice(0, 300));
	const photo = mediaId ? await away(guest, home, 'POST', '/api/posts', { groupDid: open.did, text: 'a photo', mediaIds: [mediaId] }) : null;
	check(photo?.status === 200, 'and posted', photo?.text);
	const back = await away(guest, home, 'GET', `/media/${mediaId}`);
	check(back.status === 200 && /^image\//.test(back.headers.get('content-type') ?? '') && !back.headers.get('set-cookie'), 'and comes back as an image', [...back.headers]);

	// What is not for visitors
	const roles = await away(guest, home, 'PUT', `/api/groups/${open.did}/roles`, {});
	check(roles.status === 404, 'running a group is not offered across deployments', roles.status);
	const chats = await away(guest, home, 'GET', '/api/me/e2ee/backup');
	check(chats.status === 404, 'nor are encrypted chats', chats.status);
	const bare = await call(home, null, home.net.appHost, 'GET', `/federation/api/groups/${open.did}`);
	check(bare.status === 401, 'nobody gets in without a session', bare.status);

	// Asking to join, and being let in by the owner later
	await as(guest, 'POST', '/api/federation/groups', { home: home.host, did: asks.did, terms: found.terms?.version ?? null });
	const asked = await away(guest, home, 'POST', `/api/groups/${asks.did}/join`, { message: 'may I?' });
	check(asked.body?.status === 'pending', 'they ask to join a group that decides', asked.text);
	const requests = await as(owner, 'GET', `/api/groups/${asks.did}/join-requests`);
	check(JSON.stringify(requests.body).includes(guest.did), 'the owner sees the request', requests.text.slice(0, 300));
	const decided = await as(owner, 'POST', `/api/groups/${asks.did}/join-requests/decide`, { memberDid: guest.did, approve: true });
	check(decided.status === 200, 'and lets them in', decided.text);
	const inside = await until(async () => (await away(guest, home, 'POST', '/api/posts', { groupDid: asks.did, text: 'thanks' })).status === 200, 10_000, 500);
	check(inside, 'after which they can post there');

	// Leaving, and being removed
	const gone = await away(guest, home, 'DELETE', `/api/posts?uri=${encodeURIComponent(uri)}`);
	check(gone.status === 200 && (await live.lost(`${text}, edited`)), 'they delete their post', gone.text);
	const left = await away(guest, home, 'POST', `/api/groups/${open.did}/leave`, {});
	check(left.status === 200, 'they leave', left.text);
	const after = await away(guest, home, 'POST', '/api/posts', { groupDid: open.did, text: 'still here?' });
	check(after.status === 403, 'and can no longer post', after.status);
	const removed = await as(owner, 'DELETE', `/api/groups/${asks.did}/members?memberDid=${encodeURIComponent(guest.did)}`);
	const out = removed.status === 200 && (await until(async () => (await away(guest, home, 'POST', '/api/posts', { groupDid: asks.did, text: 'back' })).status === 403, 10_000));
	check(out, 'someone the owner removes is out at once', removed.text);
	live.close();
	await as(guest, 'DELETE', `/api/federation/groups?did=${encodeURIComponent(asks.did)}`);
	const list = await as(guest, 'GET', '/api/federation/groups');
	check(!list.body.groups.some((g: { did: string }) => g.did === asks.did), 'a group is taken off their list', list.body);
}

// =====================================================================================================

let browser: Browser | undefined;
let exitCode = 1;
try {
	browser = await puppeteer.launch({
		executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		headless: true,
		acceptInsecureCerts: true,
		args: ['--host-resolver-rules=MAP *.internal 127.0.0.1']
	});
	// One after the other: from one checkout, both write SvelteKit's tsconfig as they start.
	await startApp(one);
	await startApp(two);
	const ana = await newMember(one, browser, 'ana');
	const ivo = await newMember(two, browser, 'ivo');
	await settleIn(ana, `bonfire-${suffix}`);
	await settleIn(ivo, `layers-${suffix}`);
	console.log(`# ana uses ${ana.at}, ivo uses ${ivo.at}`);
	await visit(ana, ivo);
	await visit(ivo, ana);
	exitCode = failed.length === 0 ? 0 : 1;
	if (keep) {
		const people = [ana, ivo].map((m) => ({ name: m.name, at: `https://${m.at}:${m.side.net.frontPort}`, handle: m.handle, password: m.password, cookie: m.cookies.get(m.at) }));
		writeFileSync(join(here, '.data/federation-check.json'), JSON.stringify(people, null, 2), { mode: 0o600 });
		console.log('# Both apps are still running. Who to be: .data/federation-check.json. Ctrl-C stops them.');
		await new Promise((r) => process.once('SIGINT', r).once('SIGTERM', r));
	}
} catch (error) {
	console.log(`not ok - stopped: ${error instanceof Error ? (process.env.CHECK_DEBUG ? error.stack : error.message) : String(error)}`);
} finally {
	for (const s of [one, two]) {
		writeFileSync(join(here, `.data/${s.name}-app.log`), s.log.join('\n'));
		stopApp(s);
	}
	await browser?.close();
}
console.log(`\n${step - failed.length} of ${step} passed${failed.length ? `; failed:\n  ${failed.join('\n  ')}` : ''}`);
process.exit(exitCode);
