/**
 * A community's app in a real browser, on the real configuration (the Postgres index and the
 * realtime hub), at http://bonfire.localhost. It seeds its own database with `scripts/dev-db.ts`
 * (Bonfire and Meadow), starts its own dev server (DEV_AUTH: the present /dev/login and the
 * in-memory gateway, no atproto network needed), walks the journeys below as people would, and
 * stops the server and drops the database at the end, pass or fail.
 *
 *   bun scripts/social-check.ts            (bun run social:check)
 *   SOCIAL_CHECK_SHOTS=<dir>               where screenshots of failures go (default .data/shots/social)
 *   CHROME_PATH=<path>                     another Chrome
 *
 * The journeys:
 *   1. two new people sign in, onboard (encrypted chat included) and join Bonfire;
 *   2. one posts on Bonfire's board and the other sees it live, comments, and the first sees that;
 *   3. a channel: both join Saturday hikes and talk in #trail-chat, live both ways;
 *   4. an event: one says going to the hike, the other sees the count move;
 *   5. an encrypted chat between them; the database holds no plaintext;
 *   6. one adds Meadow's Garden plots to Bonfire's app, joins it and comments there;
 *   7. Bonfire's admin deletes a group with a reason; it leaves the list, enters the log, and its
 *      admin is told who deleted it and why; a group's own admin deletes theirs and lands on /groups;
 *   8. signing out lands on Bonfire's public front page.
 * Every page's console errors, page errors, failed requests, error responses and CSP violations
 * are collected; each journey ends with a check that there were none, apart from the few kinds
 * `expected()` names, each with its reason.
 *
 * Prints one line per check (`ok N - …` / `not ok N - …`) and exits non-zero if any failed.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer, { type Browser, type BrowserContext, type ElementHandle, type Page } from 'puppeteer-core';
import { createSql } from '../src/lib/server/db/client.ts';

const ROOT = resolve(import.meta.dir, '..');
const PORT = 5182;
const PLATFORM = `http://localhost:${PORT}`;
const ORIGIN = `http://bonfire.localhost:${PORT}`;
const DB_NAME = 'dogpark_dev_check';
const SHOTS = resolve(process.env.SOCIAL_CHECK_SHOTS ?? resolve(ROOT, '.data/shots/social'));
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The groups the seed makes (scripts/dev-db.ts).
const HOME = '/g/bonfire.localhost';
const HIKES = '/g/hikes.groups.dogpark.test';
const PLOTS_HANDLE = 'plots.groups.dogpark.test';

// On the same local Postgres as DATABASE_URL, never elsewhere.
const base = new URL(process.env.DATABASE_URL ?? 'postgres://dogpark:dogpark_dev@127.0.0.1:54339/dogpark_dev');
if (!['127.0.0.1', 'localhost', '::1'].includes(base.hostname)) {
	console.error(`Refusing to use ${base.hostname}: this check makes and drops a local database only.`);
	process.exit(1);
}
const dbUrl = new URL(base);
dbUrl.pathname = `/${DB_NAME}`;
const DATABASE_URL = dbUrl.toString();

const started = Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ----- Reporting ----------------------------------------------------------------------------------

let step = 0;
let failed = 0;
function check(ok: unknown, what: string, detail?: unknown): boolean {
	step += 1;
	if (ok) console.log(`ok ${step} - ${what}`);
	else {
		failed += 1;
		console.log(`not ok ${step} - ${what}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 700)}`}`);
	}
	return Boolean(ok);
}

/** A journey. One that throws is reported and the run goes on with the next. */
async function section(name: string, fn: () => Promise<void>) {
	console.log(`# ${name}`);
	try {
		await fn();
	} catch (e) {
		failed += 1;
		step += 1;
		console.log(`not ok ${step} - ${name} stopped: ${e instanceof Error ? e.message : String(e)}`);
		for (const p of people) {
			const file = resolve(SHOTS, `failed-${name.split('.')[0]}-${p.name}.png`);
			await p.page.screenshot({ path: file }).then(() => console.log(`# ${p.name} was on ${p.page.url()} (${file})`), () => undefined);
		}
	}
	await sleep(200);
	const found = problems.splice(0);
	check(found.length === 0, `${name}: no console errors, page errors, failed requests or CSP violations`, found);
}

/** Polls `probe` until it answers truthy, or `ms` passes. Answers the last result. */
async function until<T>(probe: () => Promise<T>, ms = 15_000, every = 250): Promise<T> {
	const deadline = Date.now() + ms;
	let last = await probe().catch(() => undefined as T);
	while (!last && Date.now() < deadline) {
		await sleep(every);
		last = await probe().catch(() => undefined as T);
	}
	return last;
}

// ----- The database and the dev server ------------------------------------------------------------

let server: ChildProcess | null = null;
const serverLog: string[] = [];

async function healthz(): Promise<string> {
	try {
		const res = await fetch(`${PLATFORM}/healthz`, { signal: AbortSignal.timeout(3000) });
		return res.ok ? await res.text() : '';
	} catch {
		return '';
	}
}

function seed() {
	const made = spawnSync('bun', ['scripts/dev-db.ts', DB_NAME, '--reset'], {
		cwd: ROOT,
		env: { ...process.env, DATABASE_URL: base.toString(), PUBLIC_URL: PLATFORM },
		encoding: 'utf8'
	});
	if (made.status !== 0) throw new Error(`Could not make ${DB_NAME}: ${made.stderr || made.stdout}`);
}

function dropDatabase() {
	const admin = new URL(base);
	admin.pathname = '/postgres';
	const sql = createSql(admin.toString(), { max: 1 });
	return sql.unsafe(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`).finally(() => sql.end());
}

async function startServer() {
	if (await healthz()) throw new Error(`Something already answers on ${PLATFORM}. Stop it first.`);
	server = spawn('bun', ['run', 'dev', '--port', String(PORT), '--strictPort'], {
		cwd: ROOT,
		env: {
			...process.env,
			SOCIAL_ENABLED: '1',
			DEV_AUTH: '1',
			DATABASE_URL,
			PUBLIC_URL: PLATFORM,
			APP_SECRET: randomBytes(32).toString('base64url'),
			MEDIA_DRIVER: 'fs',
			MEDIA_FS_DIR: resolve(ROOT, '.data/social-check/media'),
			// Its own dependency cache, so it never fights another dev server over one.
			VITE_CACHE_DIR: resolve(ROOT, '.data/social-check/vite')
		},
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	const keep = (chunk: Buffer) => {
		for (const line of chunk.toString().split('\n')) if (line.trim()) serverLog.push(line);
	};
	server.stdout?.on('data', keep);
	server.stderr?.on('data', keep);
	const ready = await until(async () => {
		const text = await healthz();
		if (text.includes('social: failed')) throw new Error(`The social space failed to start:\n${serverLog.slice(-20).join('\n')}`);
		return text.includes('social: ready');
	}, 90_000, 500);
	if (!ready) throw new Error(`The dev server did not report the social space ready:\n${serverLog.slice(-20).join('\n')}`);
}

async function stopServer() {
	const running = server;
	server = null;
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

// ----- People and their pages ---------------------------------------------------------------------

interface Person {
	name: string;
	email: string;
	passphrase: string;
	context: BrowserContext;
	page: Page;
}

interface Watched {
	who: string;
	lastNavigation: number;
	signedOutAt: number;
}

const problems: string[] = [];
const people: Person[] = [];
const watched = new WeakMap<Page, Watched>();

/** What the pages may report without it being a defect, and why. Anything else is a failed check. */
function expected(kind: string, detail: string, w: Watched): string | null {
	const now = Date.now();
	if (kind === 'CSP violation' && detail.includes('"worker-src"') && detail.includes('/@vite/client')) return 'Vite’s dev client (dev only)';
	if (kind === 'requestfailed' && detail.includes('net::ERR_ABORTED')) {
		if (detail.includes('/api/realtime/stream')) return 'the client closing its own realtime stream';
		if (now - w.lastNavigation < 3_000) return 'a page load cancelling the previous page’s requests';
	}
	if (w.signedOutAt && now - w.signedOutAt < 15_000 && /\b401\b/.test(detail) && /\/api\//.test(detail)) return 'the API answering 401 just after signing out';
	return null;
}

function note(w: Watched, kind: string, detail: string) {
	if (!expected(kind, detail, w)) problems.push(`${w.who}: ${kind}: ${detail}`.slice(0, 400));
}

let browser!: Browser;

async function newPerson(name: string, width = 390): Promise<Person> {
	const context = await browser.createBrowserContext();
	const page = await context.newPage();
	const w: Watched = { who: name, lastNavigation: 0, signedOutAt: 0 };
	watched.set(page, w);
	await page.evaluateOnNewDocument(`document.addEventListener('securitypolicyviolation', (e) => window.__csp?.(JSON.stringify({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile })));`);
	await page.exposeFunction('__csp', (json: string) => note(w, 'CSP violation', json));
	page.on('console', (m) => {
		if (m.type() === 'error') note(w, 'console error', `${m.text()} ${m.location()?.url ?? ''}`);
	});
	page.on('pageerror', (e) => note(w, 'page error', e instanceof Error ? e.message : String(e)));
	page.on('request', (r) => {
		if (r.isNavigationRequest() && r.frame() === page.mainFrame()) w.lastNavigation = Date.now();
	});
	page.on('requestfailed', (r) => note(w, 'requestfailed', `${r.method()} ${r.url()} ${r.failure()?.errorText ?? ''}`));
	page.on('response', (r) => {
		if (r.status() >= 400) note(w, 'response', `${r.status()} ${r.request().method()} ${r.url()}`);
	});
	await page.setViewport({ width, height: 844 });
	const person = { name, email: `${name}@example.com`, passphrase: `${name} kettle lantern meadow`, context, page };
	people.push(person);
	return person;
}

const mainText = (page: Page) => page.evaluate(() => (document.querySelector('main') ?? document.body).innerText);
const path = (page: Page) => new URL(page.url()).pathname;
const goto = (page: Page, to: string) => page.goto(`${ORIGIN}${to}`, { waitUntil: 'load' });
const waitText = (page: Page, pattern: RegExp, ms = 15_000) => until(async () => pattern.test(await mainText(page)), ms);

/** The first visible element matching `selector` whose text (or aria-label) matches `label`. */
async function findByText(page: Page, selector: string, label: RegExp, ms = 10_000): Promise<ElementHandle<Element>> {
	const found = await until(async () => {
		for (const el of await page.$$(selector)) {
			const text = await el.evaluate((e) => `${(e.textContent ?? '').trim()}\n${e.getAttribute('aria-label') ?? ''}`);
			if (text.split('\n').some((t) => label.test(t.trim())) && (await el.isVisible())) return el;
		}
		return null;
	}, ms);
	if (!found) throw new Error(`No ${selector} matching ${label} on ${page.url()}`);
	return found;
}

const click = async (page: Page, selector: string, label: RegExp) => (await findByText(page, selector, label)).click();

/** Types into the field whose <label> matches. */
async function fill(page: Page, label: RegExp, value: string) {
	const id = await until(() =>
		page.evaluate(
			(src, flags) => {
				const re = new RegExp(src, flags);
				const found = [...document.querySelectorAll('label')].find((l) => re.test((l.textContent ?? '').trim()) && (l as HTMLElement).offsetParent !== null);
				return found?.htmlFor || null;
			},
			label.source,
			label.flags
		)
	);
	if (!id) throw new Error(`No field labelled ${label} on ${page.url()}`);
	await page.click(`[id="${id}"]`, { count: 3 });
	await page.type(`[id="${id}"]`, value);
}

/** Types into a composer (by placeholder) and sends it with its button or Enter. */
async function compose(page: Page, placeholder: string, text: string, send: RegExp | 'enter') {
	const box = await until(() => page.$(`textarea[placeholder^="${placeholder}"]`));
	if (!box) throw new Error(`No composer "${placeholder}" on ${page.url()}`);
	await box.type(text);
	if (send === 'enter') await page.keyboard.press('Enter');
	else await click(page, 'button', send);
	if (!(await until(() => box.evaluate((b) => (b as HTMLTextAreaElement).value === '')))) throw new Error(`"${text}" was not sent on ${page.url()}`);
}

/** Signs in through the present dev sign-in on Bonfire's host (it goes by way of the platform and back). */
async function signIn(p: Person, returnTo = '/home') {
	await goto(p.page, `/dev/login?returnTo=${encodeURIComponent(returnTo)}`);
	await p.page.type('input[name=email]', p.email);
	await Promise.all([p.page.waitForNavigation(), p.page.click('form button[type=submit]')]);
	await until(async () => new URL(p.page.url()).host === new URL(ORIGIN).host && !path(p.page).startsWith('/dev/login') && !path(p.page).startsWith('/auth'), 30_000);
}

async function onboard(p: Person) {
	await click(p.page, 'button', /^Continue$/);
	if (!(await until(async () => p.page.url().includes('step=chat')))) throw new Error(`${p.name} did not reach the chat step`);
	await fill(p.page, /^Recovery passphrase/, p.passphrase);
	await fill(p.page, /^Type it again/, p.passphrase);
	await p.page.click('input[type=checkbox]');
	await click(p.page, 'button', /^Turn on encrypted chat$/);
	if (!(await until(async () => path(p.page) === '/home', 60_000))) throw new Error(`${p.name} did not land on /home after setting up chat`);
}

/** How many people a page says are going (0 when it says none). */
const goingCount = async (page: Page) => Number(/(\d+) (?:people|person) going/.exec(await mainText(page))?.[1] ?? 0);

// ----- The journeys -------------------------------------------------------------------------------

let db: ReturnType<typeof createSql> | null = null;

try {
	mkdirSync(SHOTS, { recursive: true });
	seed();
	db = createSql(DATABASE_URL, { max: 2 });
	console.log(`# ${DB_NAME} seeded; dev server on ${ORIGIN}`);
	await startServer();
	check(true, 'the dev server reports the social space ready');
	browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars'] });

	// Vite optimises dependencies the first time a page asks for them and reloads open pages when
	// it does; one throwaway visit first keeps that out of the journeys.
	{
		const warm = await browser.createBrowserContext();
		const page = await warm.newPage();
		await page.goto(`${ORIGIN}/welcome`, { waitUntil: 'load' });
		await page.goto(`${ORIGIN}/dev/login?returnTo=/home`, { waitUntil: 'load' });
		await page.type('input[name=email]', 'warmup@example.com');
		await Promise.all([page.waitForNavigation(), page.click('form button[type=submit]')]);
		await until(async () => new URL(page.url()).pathname === '/onboarding', 30_000);
		await sleep(3000);
		for (const to of ['/groups', '/chats', '/community']) {
			await page.goto(`${ORIGIN}${to}`, { waitUntil: 'load' });
			await sleep(1500);
		}
		await warm.close();
	}

	const A = await newPerson('rowan');
	const B = await newPerson('sage', 1280);
	const DM_A = `Kettle on at six ${randomBytes(4).toString('hex')}`;
	const DM_B = `Bringing the blue mugs ${randomBytes(4).toString('hex')}`;
	const POST = `Who is coming to the fire tonight ${randomBytes(2).toString('hex')}?`;

	await section('1. signing in, onboarding and joining Bonfire', async () => {
		for (const p of [A, B]) {
			await signIn(p);
			check(await until(async () => path(p.page) === '/onboarding'), `${p.name} signs in on bonfire.localhost and is sent to onboarding`, p.page.url());
			check(/Bonfire/.test(await p.page.title()), 'the page is titled with the community’s name', await p.page.title());
			await onboard(p);
			const joinScreen = async () => Boolean(await p.page.$('main.join'));
			check((await until(joinScreen)) && (await waitText(p.page, /Welcome to Bonfire/)), `${p.name} is offered to join Bonfire`);
			await click(p.page, 'main button', /^Join Bonfire$/);
			check(await until(async () => !(await joinScreen()) && /What's new/.test(await mainText(p.page))), `${p.name} joins and is in the app`, (await mainText(p.page)).slice(0, 300));
		}
		const header = await A.page.evaluate(() => document.querySelector('header')?.textContent ?? '');
		check(/Bonfire/.test(header) && !/Dog Park|Onion/i.test(header), 'the app’s header carries Bonfire’s name and nothing else’s', header.trim().slice(0, 120));
	});

	await section('2. a post and a comment on Bonfire’s board, live', async () => {
		await goto(A.page, HOME);
		await goto(B.page, HOME);
		await compose(A.page, 'Write something', POST, /^Post$/);
		check(await waitText(B.page, new RegExp(POST.replace(/[?]/g, '\\?'))), 'rowan posts; it appears on sage’s open board without a reload');
		const link = await until(async () => {
			for (const a of await B.page.$$('main article')) if ((await a.evaluate((e) => (e as HTMLElement).innerText)).includes(POST)) return a.$('a[href*="/posts/"]');
			return null;
		});
		if (!link) throw new Error('No link to the post');
		const postPath = new URL(await link.evaluate((a) => (a as HTMLAnchorElement).href)).pathname;
		await goto(B.page, postPath);
		await goto(A.page, postPath);
		await compose(B.page, 'Write a comment', 'Count me in', /^Comment$/);
		check(await waitText(A.page, /Count me in/), 'sage comments; rowan sees it arrive on the post');
	});

	await section('3. a channel, both ways, live', async () => {
		for (const p of [A, B]) {
			await goto(p.page, HIKES);
			await click(p.page, 'main button', /^Join group$/);
			check(await waitText(p.page, /\bMember\b/), `${p.name} joins Saturday hikes`);
		}
		for (const p of [A, B]) {
			await goto(p.page, `${HIKES}/channels`);
			await click(p.page, 'main a', /trail-chat/);
			await until(async () => /\/channels\/[^/]+$/.test(path(p.page)));
		}
		await compose(A.page, 'Message #trail-chat', 'Meeting at the gate', 'enter');
		check(await waitText(B.page, /Meeting at the gate/), 'rowan’s message reaches sage live');
		await compose(B.page, 'Message #trail-chat', 'On my way', 'enter');
		check(await waitText(A.page, /On my way/), 'and sage’s reply reaches rowan live');
	});

	await section('4. an event, and an answer to it', async () => {
		for (const p of [A, B]) {
			await goto(p.page, `${HIKES}/events`);
			await click(p.page, 'main a', /Ridge loop walk/);
			await until(async () => /\/events\/[^/]+$/.test(path(p.page)));
		}
		await waitText(A.page, /going/);
		const before = await goingCount(A.page);
		await click(B.page, 'main button', /^Going$/);
		check(await waitText(B.page, /Show this at the door/), 'sage says going and gets a ticket for the door');
		check(await until(async () => (await goingCount(A.page)) === before + 1), `rowan sees the count go from ${before} to ${before + 1} without a reload`, await goingCount(A.page));
	});

	await section('5. an encrypted chat; the database holds no plaintext', async () => {
		await goto(B.page, '/chats');
		await goto(A.page, '/chats/new');
		const who = await until(() => A.page.$('main input[type=search]'));
		await who!.type('sage');
		await click(A.page, 'main li button', /sage/);
		await click(A.page, 'button', /^Start chat$/);
		check(await until(async () => /^\/chats\/dm-/.test(path(A.page))), 'rowan starts a direct message with sage', A.page.url());
		const dm = path(A.page);
		await compose(A.page, 'Message', DM_A, 'enter');
		check(await waitText(B.page, new RegExp(DM_A)), 'sage’s open chat list shows it, decrypted, without a reload');
		await goto(B.page, dm);
		await compose(B.page, 'Message', DM_B, 'enter');
		check(await waitText(A.page, new RegExp(DM_B)), 'sage replies; rowan reads it live');
		const tables = await db!<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'`;
		const anywhere: string[] = [];
		for (const { name } of tables) {
			for (const plain of [DM_A, DM_B]) {
				const [hit] = await db!.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${name}" t WHERE strpos(t::text, $1) > 0`, [plain]);
				if (hit!.n > 0) anywhere.push(`${name}: ${plain}`);
			}
		}
		check(anywhere.length === 0, `none of the ${tables.length} tables holds the chat’s plaintext`, anywhere);
		check(![DM_A, DM_B].some((p) => serverLog.some((l) => l.includes(p))), 'nor does the server’s log');
	});

	await section('6. a group from Meadow, added to Bonfire’s app', async () => {
		await goto(A.page, '/groups');
		await click(A.page, 'main button', /^Add a group from another community$/);
		await fill(A.page, /^Group address, link or domain/, PLOTS_HANDLE);
		await click(A.page, 'dialog[open] button', /^Find$/);
		check(await until(async () => /Garden plots[\s\S]*From Meadow/.test(await A.page.$eval('dialog[open]', (d) => (d as HTMLElement).innerText))), 'it finds Garden plots, from Meadow');
		await click(A.page, 'dialog[open] button', /^Add to Bonfire$/);
		check(await waitText(A.page, /From other communities[\s\S]*Garden plots/), 'Garden plots shows on Bonfire’s groups, apart, with where it is from');
		await click(A.page, 'main a', /Garden plots/);
		await until(async () => path(A.page) === `/g/${PLOTS_HANDLE}`);
		await click(A.page, 'main button', /^Join group$/);
		check(await waitText(A.page, /\bMember\b/), 'rowan joins it from Bonfire’s app');
		const post = await until(async () => {
			for (const a of await A.page.$$('main article')) if ((await a.evaluate((e) => (e as HTMLElement).innerText)).includes('Tomatoes')) return a.$('a[href*="/posts/"]');
			return null;
		});
		if (!post) throw new Error('No Tomatoes post on Garden plots');
		await goto(A.page, new URL(await post.evaluate((a) => (a as HTMLAnchorElement).href)).pathname);
		await compose(A.page, 'Write a comment', 'Thank you from Bonfire', /^Comment$/);
		check(await waitText(A.page, /Thank you from Bonfire/), 'and comments on a Meadow post there');
	});

	await section('7. Bonfire’s admin deletes a group', async () => {
		const avery = await newPerson('avery', 1280);
		await signIn(avery, '/community');
		await goto(avery.page, '/community');
		check(await waitText(avery.page, /Run Bonfire[\s\S]*Night market/), 'Avery, who runs Bonfire, sees every group, Night market among them');
		check(/Bonfire organizers/.test(await mainText(avery.page)), 'private ones included');
		check(/cannot be deleted/.test(await mainText(avery.page)), 'the home group says it cannot be deleted');
		await click(avery.page, 'main button', /^Delete Night market$/);
		await fill(avery.page, /^Reason, told to its members/, 'It moved to the Friday fire.');
		const confirm = await findByText(avery.page, 'dialog[open] button', /^Delete group$/);
		check(await confirm.evaluate((b) => (b as HTMLButtonElement).disabled), 'deleting waits for the name to be typed');
		await fill(avery.page, /^Type the group’s name/, 'Night market');
		await confirm.click();
		check(await until(async () => !(await avery.page.$('dialog[open]'))), 'the group is deleted');
		check(await waitText(avery.page, /Night market was deleted by Avery Quill as one who runs Bonfire[\s\S]*It moved to the Friday fire/), 'the log says who deleted it, as what, and why');
		const elio = await newPerson('elio');
		await signIn(elio, '/notifications');
		await goto(elio.page, '/notifications');
		check(await waitText(elio.page, /Night market was deleted by Avery Quill\. Their reason: “It moved to the Friday fire\.”/), 'its admin is told, in a sentence that reads well');
		const gil = await newPerson('gil');
		await signIn(gil, '/groups');
		await goto(gil.page, '/g/books.groups.dogpark.test/admin/settings');
		await click(gil.page, 'main button', /^Delete group$/);
		await click(gil.page, 'dialog[open] button', /^Delete group$/);
		check(await until(async () => path(gil.page) === '/groups', 20_000), 'Book swap’s own admin deletes it from its settings and lands on the groups list', gil.page.url());
		check(await until(async () => !/Book swap/.test(await mainText(gil.page))), 'which no longer lists it');
		for (const p of [gil, elio, avery]) {
			await p.context.close();
			people.splice(people.indexOf(p), 1);
		}
	});

	await section('8. signing out', async () => {
		await goto(B.page, '/settings');
		await click(B.page, 'main button', /^Sign out$/);
		watched.get(B.page)!.signedOutAt = Date.now();
		await click(B.page, 'dialog[open] button', /^Sign out$/);
		check(await until(async () => path(B.page) === '/welcome', 20_000), 'sage lands on Bonfire’s front page', B.page.url());
		check(await waitText(B.page, /Bonfire[\s\S]*Sign in[\s\S]*Create an account/), 'which offers to sign in or make an account');
		check(!/Night market/.test(await mainText(B.page)), 'and no longer lists the deleted group');
		check(!(await B.context.cookies()).some((c) => c.domain.includes('bonfire.localhost') && /session/.test(c.name)), 'sage’s browser has no session for Bonfire');
	});
} catch (e) {
	failed += 1;
	console.log(`not ok - the check stopped: ${e instanceof Error ? e.message : String(e)}`);
} finally {
	await browser?.close().catch(() => undefined);
	await stopServer();
	await db?.end().catch(() => undefined);
	await dropDatabase().catch((e) => console.log(`# could not drop ${DB_NAME}: ${e instanceof Error ? e.message : e}`));
	console.log(`# ${step} checks, ${failed} failed, ${Math.round((Date.now() - started) / 1000)} s`);
	process.exit(failed > 0 ? 1 : 0);
}
