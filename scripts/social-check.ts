/**
 * The social space in a real browser, on the real configuration: the Postgres index and the
 * realtime hub, with several people at once, each in their own browser context. It makes its own
 * dev database, starts its own dev server (social space on, DEV_AUTH for /dev/login, which also
 * means the in-memory gateway: no atproto network needed), drives the screens as people would, and
 * stops the server at the end, pass or fail.
 *
 *   bun scripts/social-check.ts            (bun run social:check)
 *   SOCIAL_CHECK_SHOTS=<dir>               where the screenshots go (default .data/shots/social)
 *   CHROME_PATH=<path>                     another Chrome
 *
 * The journeys, each as what a person does and sees, with no reload unless the step says so:
 *   1. two people sign in and onboard, encrypted chat (the passphrase) included;
 *   2. A starts a group, B finds and joins it, both see the member count change;
 *   3. A posts and B sees it arrive; B comments and A sees it; B votes in A's poll, A sees the tally;
 *   4. a channel: messages both ways, live, and the unread markers move;
 *   5. an event: A makes it, B says going, A sees that;
 *   6. a direct message, end-to-end encrypted, read in the other browser; the database holds no
 *      plaintext; a group chat where someone added later cannot read what came before;
 *   7. B's notifications list and badge move as A acts;
 *   8. A signs out: lands signed out, their stream is ended by the server; B carries on;
 *   9. B reloads: everything is still there (read from Postgres);
 *  10. the server restarts: nothing is lost, and A, signing in again, unlocks their chats;
 *  11. widths 390, 360 and 1280, on every screen visited (the chats, /groups/new, onboarding, and
 *      the blocked and unavailable screens shown instead of the shell), with the update card forced
 *      up: the site's nav is at the top and the page starts under it, no sideways scroll, the tab
 *      bar covers no primary button, no card covers a primary button, a composer or the tab bar,
 *      the install card is not offered in the social space, and the update card sits just under
 *      the nav (on the right, on a wide screen); on the site's own pages both cards still sit
 *      bottom right; screenshots at 390 and 1280;
 *  12. installing goes through Settings: the browser's prompt (made up here, as headless Chrome
 *      does not offer one) shows "Install app", which opens it; the site's card shares the prompt;
 *  13. one header: the site's nav is on the social pages as on every other, with Community as the
 *      current link and Profile leading to the member's own profile; the shell has no second logo
 *      or profile link; on a phone "Find people" and Settings are in the nav bar and Profile is in
 *      its menu; the bar fits at 360.
 * Every page's console errors, page errors, failed requests, error responses and CSP violations
 * are collected; each journey ends with a check that its pages had none, apart from the few kinds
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
const PORT = 5181;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DB_NAME = 'dogpark_dev_browser';
const SHOTS = resolve(process.env.SOCIAL_CHECK_SHOTS ?? resolve(ROOT, '.data/shots/social'));
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const IPHONE_UA =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

// The dev database: on the same local Postgres as DATABASE_URL (or the default one), never elsewhere.
const base = new URL(process.env.DATABASE_URL ?? 'postgres://dogpark:dogpark_dev@127.0.0.1:54339/dogpark_dev');
if (!['127.0.0.1', 'localhost', '::1'].includes(base.hostname)) {
	console.error(`Refusing to use ${base.hostname}: this check makes and drops a local database only.`);
	process.exit(1);
}
const dbUrl = new URL(base);
dbUrl.pathname = `/${DB_NAME}`;
const DATABASE_URL = dbUrl.toString();
// One secret for the whole run, so sessions outlive the restart in journey 10.
const APP_SECRET = randomBytes(32).toString('base64url');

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
		if (process.env.SOCIAL_CHECK_DEBUG && e instanceof Error) console.log(e.stack);
		// What each person was looking at when it stopped.
		for (const p of people) {
			const file = resolve(SHOTS, `failed-${name.split('.')[0]}-${p.name}.png`);
			await p.page.screenshot({ path: file }).then(() => console.log(`# ${p.name} was on ${p.page.url()} (${file})`), () => undefined);
		}
	}
	await quietCheck(name);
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

// ----- The dev server -----------------------------------------------------------------------------

let server: ChildProcess | null = null;
const serverLog: string[] = [];
/** While the server is deliberately down (journey 10), failed requests are expected. */
let serverDownSince = 0;
let serverUpAt = 0;

async function healthz(): Promise<string> {
	try {
		const res = await fetch(`${ORIGIN}/healthz`, { signal: AbortSignal.timeout(3000) });
		return res.ok ? await res.text() : '';
	} catch {
		return '';
	}
}

async function startServer() {
	if (await healthz()) throw new Error(`Something already answers on ${ORIGIN}. Stop it first.`);
	server = spawn('bun', ['run', 'dev', '--port', String(PORT), '--strictPort'], {
		cwd: ROOT,
		env: {
			...process.env,
			SOCIAL_ENABLED: '1',
			DEV_AUTH: '1',
			DATABASE_URL,
			PUBLIC_URL: ORIGIN,
			APP_SECRET,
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
	serverUpAt = Date.now();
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

interface StreamRecord {
	opened: number;
	status: number;
	events: string[];
	ended: number | null;
	how: string | null;
}

interface Person {
	name: string;
	email: string;
	handle: string;
	passphrase: string;
	context: BrowserContext;
	page: Page;
}

interface Watched {
	who: string;
	loads: number;
	lastNavigation: number;
	signedOutAt: number;
	/** The check answers this page's /api/me itself (journey 11: the blocked and unavailable screens). */
	forging?: boolean;
	/** When the check closed this page: closing cancels whatever it still had in flight. */
	closedAt?: number;
}

const problems: string[] = [];
const people: Person[] = [];
const expectedSeen = new Map<string, number>();
const watched = new WeakMap<Page, Watched>();

/**
 * What the pages may report without it being a defect, and why. Anything else is a failed check.
 */
function expected(kind: string, detail: string, w: Watched): string | null {
	const now = Date.now();
	const restarting = serverDownSince > 0 && (serverUpAt < serverDownSince || now - serverUpAt < 8_000);
	if (restarting) return 'the server is being restarted on purpose (journey 10)';
	if (kind === 'CSP violation' && detail.includes('"worker-src"') && detail.includes('/@vite/client')) {
		// Vite's own dev client (absent from a production build) tries a blob: worker to wait for a
		// dev server that went away; the policy refuses it and Vite falls back to polling.
		return 'Vite’s dev client trying a blob: worker while its server is away (dev only)';
	}
	if (kind === 'requestfailed' && detail.includes('net::ERR_ABORTED')) {
		// The client aborts its own stream when it closes it (leaving the space, signing out, a
		// stream it replaces); a document load cancels the requests of the page it replaces.
		if (detail.includes('/api/realtime/stream')) return 'the client closing its own realtime stream';
		if (now - w.lastNavigation < 3_000) return 'a page load cancelling the previous page’s requests';
	}
	if (w.forging && /\/api\/me\b/.test(detail)) return 'an /api/me answer the check made up, to show the blocked and unavailable screens';
	if (w.signedOutAt && now - w.signedOutAt < 15_000 && /\b401\b/.test(detail) && /\/api\//.test(detail)) {
		return 'the API answering 401 to a page that has just signed out (that is how the client learns it)';
	}
	return null;
}

function note(w: Watched, kind: string, detail: string) {
	const why = expected(kind, detail, w);
	if (why) {
		expectedSeen.set(why, (expectedSeen.get(why) ?? 0) + 1);
		return;
	}
	problems.push(`${w.who}: ${kind}: ${detail}`.slice(0, 400));
}

/** A check that no page reported anything unexpected since the last one. */
async function quietCheck(name: string) {
	await sleep(200);
	const found = problems.splice(0);
	check(found.length === 0, `${name}: no console errors, page errors, failed requests or CSP violations`, found);
}

// Runs in every page before its own scripts: records each realtime stream the client opens (its
// events and how it ended) by teeing the response, and reports CSP violations. A test harness
// only; the app's code is untouched.
const INSTRUMENT = `(() => {
	if (window.__socialCheck) return;
	window.__socialCheck = true;
	window.__streams = [];
	// Whether Chrome itself offers to install the app (only noted; the app keeps the event).
	window.__realInstallPrompts = 0;
	addEventListener('beforeinstallprompt', (e) => { if (e.isTrusted) window.__realInstallPrompts += 1; }, true);
	document.addEventListener('securitypolicyviolation', (e) => {
		window.__cspViolation?.(JSON.stringify({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber }));
	});
	const original = window.fetch;
	window.fetch = async function (input, init) {
		const response = await original.call(this, input, init);
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (!url.includes('/api/realtime/stream') || !response.body) return response;
		const rec = { opened: Date.now(), status: response.status, events: [], ended: null, how: null };
		window.__streams.push(rec);
		const [mine, theirs] = response.body.tee();
		(async () => {
			const reader = theirs.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) { rec.ended = Date.now(); rec.how = 'server'; return; }
					buffer += decoder.decode(value, { stream: true });
					let at;
					while ((at = buffer.indexOf('\\n\\n')) >= 0) {
						const block = buffer.slice(0, at);
						buffer = buffer.slice(at + 2);
						if (block.startsWith(':')) { rec.events.push('hb'); continue; }
						const name = /^event: (\\w+)/m.exec(block)?.[1];
						if (!name) continue;
						rec.events.push(name === 'end' ? 'end:' + (/"reason":"(\\w+)"/.exec(block)?.[1] ?? '?') : name);
					}
				}
			} catch (error) {
				rec.ended = Date.now();
				rec.how = 'client:' + (error && error.name);
			}
		})();
		return new Response(mine, { status: response.status, statusText: response.statusText, headers: response.headers });
	};
})();`;

let browser: Browser;

async function watch(page: Page, who: string): Promise<Page> {
	const w: Watched = { who, loads: 0, lastNavigation: 0, signedOutAt: 0 };
	watched.set(page, w);
	await page.evaluateOnNewDocument(INSTRUMENT);
	await page.exposeFunction('__cspViolation', (json: string) => note(w, 'CSP violation', json));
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
	page.on('load', () => (w.loads += 1));
	return page;
}

async function newPerson(name: string, width = 390): Promise<Person> {
	const context = await browser.createBrowserContext();
	const page = await watch(await context.newPage(), name);
	await page.setViewport({ width, height: 844 });
	const person = { name, email: `${name}@example.com`, handle: `${name}.dev.test`, passphrase: `${name} onion lantern meadow`, context, page };
	people.push(person);
	return person;
}

const loadsOf = (page: Page) => watched.get(page)?.loads ?? 0;
const mainText = (page: Page) => page.evaluate(() => (document.querySelector('main') ?? document.body).innerText);
const path = (page: Page) => new URL(page.url()).pathname;

/** Waits until the page's main text matches. */
async function waitText(page: Page, pattern: RegExp, ms = 15_000): Promise<boolean> {
	return until(async () => pattern.test(await mainText(page)), ms);
}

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

/**
 * Clicks like a person would (the pointer at the element's centre). If something else sits on top
 * of it there, that is said, and the click goes to the element itself so the journey can go on.
 */
async function click(page: Page, selector: string, label: RegExp) {
	const el = await findByText(page, selector, label);
	try {
		await el.click();
	} catch (e) {
		if (!(e instanceof Error) || !e.message.includes('covered')) throw e;
		const over = await el.evaluate((node) => {
			const r = node.getBoundingClientRect();
			const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return top ? `${top.tagName.toLowerCase()}.${[...top.classList].join('.')} "${(top.textContent ?? '').trim().slice(0, 60)}" in ${top.closest('[class]')?.className ?? ''}` : 'nothing';
		});
		console.log(`# note: ${selector} ${label} on ${path(page)} was covered by ${over}; clicked it directly`);
		await el.evaluate((node) => (node as HTMLElement).click());
	}
}

/** Types into the text field whose <label> matches. */
async function fill(page: Page, label: RegExp, value: string) {
	const id = await until(() =>
		page.evaluate(
			(src, flags) => {
				const re = new RegExp(src, flags);
				return [...document.querySelectorAll('label')].find((l) => re.test((l.textContent ?? '').trim()))?.htmlFor || null;
			},
			label.source,
			label.flags
		)
	);
	if (!id) throw new Error(`No field labelled ${label} on ${page.url()}`);
	await page.click(`[id="${id}"]`, { count: 3 });
	await page.type(`[id="${id}"]`, value);
}

/** The first visible element matching `selector`. */
async function visible(page: Page, selector: string, ms = 10_000): Promise<ElementHandle<Element>> {
	const found = await until(async () => {
		for (const el of await page.$$(selector)) if (await el.isVisible()) return el;
		return null;
	}, ms);
	if (!found) throw new Error(`No visible ${selector} on ${page.url()}`);
	return found;
}

/** Types into a composer (by placeholder) and sends it with its button or Enter. */
async function compose(page: Page, placeholder: string, text: string, send: RegExp | 'enter') {
	const box = await until(() => page.$(`textarea[placeholder^="${placeholder}"]`));
	if (!box) throw new Error(`No composer "${placeholder}" on ${page.url()}`);
	await box.type(text);
	if (send === 'enter') await page.keyboard.press('Enter');
	else await click(page, 'button', send);
	// Sent once the composer empties again; the next message is typed after that, as a person would.
	if (!(await until(() => box.evaluate((b) => (b as HTMLTextAreaElement).value === '')))) throw new Error(`"${text}" was not sent on ${page.url()}`);
}

/** Closes a page the check opened; what it still had in flight is cancelled, which is expected. */
async function closePage(page: Page) {
	const w = watched.get(page);
	if (w) w.closedAt = Date.now();
	await page.close();
}

async function goto(page: Page, to: string) {
	await page.goto(`${ORIGIN}${to}`, { waitUntil: 'load' });
}

/** Waits until the page's scripts have started (in dev that can come after `load`), then a moment for hydration. */
async function hydrated(page: Page) {
	await until(() => page.evaluate(() => '__svelte' in window));
	await sleep(500);
}

const streams = (page: Page) => page.evaluate(() => (window as unknown as { __streams: StreamRecord[] }).__streams ?? []);
const latestStream = async (page: Page) => (await streams(page)).at(-1) ?? null;

/** The badge on a tab of the phone tab bar ("Chats", "Alerts"), 0 when there is none. */
async function tabBadge(page: Page, tab: string): Promise<number> {
	return page.evaluate((tab) => {
		const link = [...document.querySelectorAll('nav.tabbar a')].find((a) => a.querySelector('.tab-label')?.firstChild?.textContent?.trim() === tab);
		const dot = link?.querySelector('.dot')?.textContent?.trim() ?? '';
		return dot === '' ? 0 : dot === '9+' ? 10 : Number(dot);
	}, tab);
}

async function signIn(p: Person) {
	await goto(p.page, '/dev/login?returnTo=/home');
	await p.page.type('input[name=email]', p.email);
	await p.page.type('input[name=handle]', p.handle);
	await Promise.all([p.page.waitForNavigation(), p.page.click('form button[type=submit]')]);
}

async function onboard(p: Person) {
	await click(p.page, 'button', /^Continue$/);
	if (!(await until(async () => p.page.url().includes('step=chat')))) throw new Error(`${p.name} did not reach the chat step`);
	const fields = await p.page.$$('input[type=password]');
	await fields[0]!.type(p.passphrase);
	await fields[1]!.type(p.passphrase);
	await p.page.click('input[type=checkbox]');
	await click(p.page, 'button', /^Turn on encrypted chat$/);
	if (!(await until(async () => path(p.page) === '/home', 60_000))) throw new Error(`${p.name} did not land on /home after setting up chat`);
}

async function me(page: Page): Promise<{ status: number; body: Record<string, unknown> | null }> {
	return page.evaluate(async () => {
		const r = await fetch('/api/me', { headers: { accept: 'application/json' } });
		return { status: r.status, body: r.ok ? ((await r.json()) as Record<string, unknown>) : null };
	});
}

// ----- Layout ------------------------------------------------------------------------------------

/**
 * Forces the "New version available" card on a page, for the layout checks: before the page's own
 * scripts, the service worker container answers that a new worker is waiting and this page has one
 * in control, which is what UpdatePrompt waits for after a deploy. Everything else about the
 * registration is the real one. A test harness only; the app's code is untouched.
 */
const FORCE_UPDATE = `(() => {
	if (!('serviceWorker' in navigator) || window.__forcedUpdate) return;
	window.__forcedUpdate = true;
	const waiting = { state: 'installed', scriptURL: location.origin + '/service-worker.js', postMessage() {}, addEventListener() {}, removeEventListener() {} };
	const proto = ServiceWorkerContainer.prototype;
	const ready = Object.getOwnPropertyDescriptor(proto, 'ready').get;
	const controller = Object.getOwnPropertyDescriptor(proto, 'controller').get;
	Object.defineProperty(proto, 'controller', { configurable: true, get() { return controller.call(this) ?? waiting; } });
	Object.defineProperty(proto, 'ready', {
		configurable: true,
		get() {
			return ready.call(this).then((reg) => new Proxy(reg, {
				get(target, key) {
					if (key === 'waiting') return waiting;
					const value = Reflect.get(target, key, target);
					return typeof value === 'function' ? value.bind(target) : value;
				}
			}));
		}
	});
})();`;

/** A browser's install prompt, made up: what Chrome hands a page it would install. */
const FAKE_INSTALL_PROMPT = `(() => {
	window.__prompted = 0;
	const event = new Event('beforeinstallprompt', { cancelable: true });
	event.prompt = () => { window.__prompted += 1; return Promise.resolve(); };
	event.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
	dispatchEvent(event);
})();`;

interface Box {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

interface Layout {
	viewport: number;
	height: number;
	scrollWidth: number;
	wide: string[];
	covered: string[];
	tabbarTop: number | null;
	/** Where the site's nav ends, and where the page's `main` (and the shell's rail) start, scrolled to the top. */
	navBottom: number | null;
	mainTop: number | null;
	railTop: number | null;
	dock: Box | null;
	cards: Box[];
	/** What a card sits over (a primary button, a composer, the tab bar), scrolled to the top and to the end. */
	cardOver: string[];
	installCard: boolean;
	updateCard: boolean;
	/** The heights of the cards' dismiss buttons (Later, Not now, Got it): each a 44px target at least. */
	cardTargets: number[];
	aberration: string[];
	cyan: boolean;
	brand: boolean;
}

/** What the cards (if any are up) sit over on the screen as it is scrolled now, and where they are. */
const cardOverNow = (page: Page) =>
	page.evaluate(() => {
		const describe = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 30)}"`;
		const box = (r: DOMRect) => ({ top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) });
		const cards = [...document.querySelectorAll('.pwa-dock .pwa-card')].map((c) => c.getBoundingClientRect()).filter((r) => r.height > 0);
		const dock = cards.length ? box(document.querySelector('.pwa-dock')!.getBoundingClientRect()) : null;
		if (!cards.length) return { over: [] as string[], dock, cards: [] as ReturnType<typeof box>[] };
		const targets = [
			...document.querySelectorAll(
				'.social-app :is(button.primary, a.btn.primary, button[type=submit], button[aria-label="Send"], .composer), .shell > .tabbar, main :is(button.cf-btn, a.cf-btn, button[type=submit])'
			)
		].filter((b) => {
			const r = b.getBoundingClientRect();
			return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(b).display !== 'none' && !b.closest('dialog:not([open])');
		});
		const over: string[] = [];
		for (const b of targets) {
			const r = b.getBoundingClientRect();
			for (const c of cards) if (c.top < r.bottom - 0.5 && c.bottom > r.top + 0.5 && c.left < r.right - 0.5 && c.right > r.left + 0.5) over.push(describe(b));
		}
		return { over, dock, cards: cards.map(box) };
	});

/**
 * What a person would notice about the layout: the site's nav at the top with the page starting
 * under it, sideways scroll, a primary button under the tab bar even when scrolled as far as it
 * goes, where the card dock sits and what the cards cover (scrolled to the top and to the end),
 * and whether the space wears the site's name and colours without its aberration styling.
 */
async function layout(page: Page): Promise<Layout> {
	await page.evaluate(() => window.scrollTo(0, 0));
	await sleep(250);
	const atTop = await cardOverNow(page);
	const frame = await page.evaluate(() => {
		const shown = (el: Element | null) => (el && getComputedStyle(el).display !== 'none' ? el.getBoundingClientRect() : null);
		const nav = shown(document.querySelector('nav[aria-label="Site"]'));
		return {
			navBottom: nav && nav.top === 0 ? nav.bottom : null,
			mainTop: shown(document.querySelector('.social-app main'))?.top ?? null,
			railTop: shown(document.querySelector('.shell > .rail'))?.top ?? null
		};
	});
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	await sleep(250);
	const atEnd = await cardOverNow(page);
	const l = await page.evaluate(() => {
		const vw = document.documentElement.clientWidth;
		const describe = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 30)}"`;
		const box = (r: DOMRect) => ({ top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) });
		const wide = [...document.querySelectorAll('.social-app *')]
			.filter((el) => {
				const r = el.getBoundingClientRect();
				if (r.width === 0 || getComputedStyle(el).position === 'fixed') return false;
				for (let p = el.parentElement; p; p = p.parentElement) {
					const o = getComputedStyle(p).overflowX;
					if (o === 'hidden' || o === 'auto' || o === 'clip' || o === 'scroll') return false;
				}
				return r.right > vw + 1 || r.left < -1;
			})
			.slice(0, 8)
			.map(describe);
		const shown = (el: Element | null) => (el && getComputedStyle(el).display !== 'none' ? el.getBoundingClientRect() : null);
		const tabRect = shown(document.querySelector('.shell > .tabbar'));
		const dockEl = document.querySelector('.pwa-dock');
		const cardEls = [...document.querySelectorAll('.pwa-dock .pwa-card')].filter((c) => c.getBoundingClientRect().height > 0);
		const primaries = [...document.querySelectorAll('.social-app main button.primary, .social-app main a.btn.primary, .social-app main button[type=submit], .social-app main button[aria-label="Send"]')].filter((b) => {
			const r = b.getBoundingClientRect();
			return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && !b.closest('dialog:not([open])');
		});
		const covered: string[] = [];
		for (const b of primaries) {
			const r = b.getBoundingClientRect();
			const x = r.left + r.width / 2;
			for (const y of [r.top + 2, r.top + r.height / 2, r.bottom - 2]) {
				if (y < 0 || y >= innerHeight) continue;
				const top = document.elementFromPoint(x, y);
				if (top && !b.contains(top) && top.closest('.tabbar')) covered.push(`${describe(b)} under the tab bar`);
			}
		}
		// The site's display styling: its aberration classes, or any coloured text-shadow split.
		const aberration = [...document.querySelectorAll('.social-app *')]
			.filter((el) => [...el.classList].some((c) => c.startsWith('cf-aberration')) || /rgb.*px.*rgb/.test(getComputedStyle(el).textShadow))
			.slice(0, 6)
			.map(describe);
		const cyanToken = getComputedStyle(document.documentElement).getPropertyValue('--cf-cyan').trim().toLowerCase();
		const primary = document.querySelector('.social-app .btn.primary');
		const toRgb = (hex: string) => (/^#[0-9a-f]{6}$/.test(hex) ? `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})` : hex);
		const cyan = primary ? getComputedStyle(primary).backgroundColor === toRgb(cyanToken) : true;
		// The name is the site's own: its nav, above the social page, links home under it.
		const brand = document.title.includes('Dog Park') && /Dog Park/.test(document.querySelector('nav[aria-label="Site"] a.brand[href="/"]')?.textContent ?? '');
		return {
			viewport: vw,
			height: innerHeight,
			scrollWidth: document.documentElement.scrollWidth,
			wide,
			covered: [...new Set(covered)],
			tabbarTop: tabRect ? tabRect.top : null,
			navBottom: null as number | null,
			mainTop: null as number | null,
			railTop: null as number | null,
			dock: dockEl && cardEls.length ? box(dockEl.getBoundingClientRect()) : null,
			cards: cardEls.map((c) => box(c.getBoundingClientRect())),
			cardOver: [] as string[],
			installCard: Boolean(document.querySelector('.pwa-dock [aria-label="Install the app"]')),
			updateCard: cardEls.some((c) => /New version available/.test(c.textContent ?? '')),
			cardTargets: [...document.querySelectorAll('.pwa-dock .pwa-card .pwa-card__dismiss')].map((b) => Math.round(b.getBoundingClientRect().height)),
			aberration,
			cyan,
			brand
		};
	});
	l.cardOver = [...new Set([...atTop.over.map((o) => `${o} (scrolled to the top)`), ...atEnd.over.map((o) => `${o} (scrolled to the end)`)])];
	// Where the cards and the frame sit is read with the page at the top, as a person arriving sees it.
	l.dock = atTop.dock;
	l.cards = atTop.cards;
	Object.assign(l, frame);
	return l;
}

/**
 * The layout checks for the screen `page` shows, at its current width. The site's nav is fixed at
 * the top and the page (and the shell's rail) starts under it. In the social space the cards never
 * cover a primary button, a composer or the tab bar; the install card is not offered (Settings
 * does that); the update card sits just under the nav, on the right on a wide screen. `card` says
 * that a card must be up (forced), so the checks cannot pass by having nothing to look at.
 */
async function layoutChecks(page: Page, label: string, card = false) {
	const l = await layout(page);
	const where = l.dock ? `cards ${l.dock.top}–${l.dock.bottom} (x ${l.dock.left}–${l.dock.right})` : 'no card up';
	console.log(`# ${label} at ${l.viewport}: nav ${l.navBottom === null ? 'none' : `ends ${Math.round(l.navBottom)}`}, main ${l.mainTop === null ? 'none' : `starts ${Math.round(l.mainTop)}`}, tab bar ${l.tabbarTop === null ? 'none' : `top ${Math.round(l.tabbarTop)}`}, ${where}`);
	check(
		l.navBottom !== null && (l.mainTop === null || l.mainTop >= l.navBottom - 1) && (l.railTop === null || Math.abs(l.railTop - l.navBottom) <= 1),
		`${label} at ${l.viewport}: the site’s nav is at the top, and the page${l.railTop === null ? '' : ' and the rail'} start under it`,
		{ navBottom: l.navBottom, mainTop: l.mainTop, railTop: l.railTop }
	);
	check(l.scrollWidth <= l.viewport && l.wide.length === 0, `${label} at ${l.viewport}: no sideways scroll`, { scrollWidth: l.scrollWidth, wide: l.wide });
	check(l.covered.length === 0, `${label} at ${l.viewport}: the tab bar covers no primary button, scrolled to the end`, l.covered);
	check(!l.installCard, `${label} at ${l.viewport}: no install card in the social space (Settings offers it)`);
	if (card) check(l.updateCard, `${label} at ${l.viewport}: the update card is up (forced), so the checks below look at it`, l.cards);
	if (l.cards.length) {
		check(l.cardOver.length === 0, `${label} at ${l.viewport}: no card covers a primary button, a composer or the tab bar, scrolled to the top or the end`, { cards: l.cards, over: l.cardOver });
		const d = l.dock!;
		const nav = l.navBottom ?? 0;
		if (l.viewport >= 900) {
			check(d.top >= nav && d.top <= nav + 24 && l.viewport - d.right <= 48, `${label} at ${l.viewport}: the update card sits just under the nav, on the right`, { dock: d, navBottom: l.navBottom });
		} else {
			check(d.top >= nav && d.top <= nav + 24, `${label} at ${l.viewport}: the update card sits just under the nav`, { dock: d, navBottom: l.navBottom });
		}
		check(l.cardTargets.length > 0 && Math.min(...l.cardTargets) >= 44, `${label} at ${l.viewport}: the card can be dismissed, with a 44px target`, l.cardTargets);
	}
	return l;
}

/**
 * Screenshots of the screen at each width, from the top. The install/update cards are taken out
 * for these (they are checked above, and shot on their own with `cards`), so the screen itself
 * shows: removed from layout, not just made invisible, so the room the social layouts keep for a
 * card closes up as it does when a person dismisses one.
 */
async function shoot(page: Page, name: string, widths: number[] = [390, 1280], cards = false) {
	const dock = (shown: boolean) =>
		page.evaluate((shown) => {
			const el = document.querySelector('.pwa-dock') as HTMLElement | null;
			if (el) el.style.display = shown ? '' : 'none';
		}, shown);
	if (!cards) await dock(false);
	for (const width of widths) {
		await page.setViewport({ width, height: width >= 900 ? 900 : 844 });
		await page.evaluate(() => window.scrollTo(0, 0));
		await sleep(400);
		await page.screenshot({ path: resolve(SHOTS, `${name}${cards ? '-with-cards' : ''}-${width}.png`) });
	}
	await dock(true);
}

// ===================================================================================================

mkdirSync(SHOTS, { recursive: true });
let db: ReturnType<typeof createSql> | null = null;

try {
	// A fresh database every run.
	const made = spawnSync('bun', ['scripts/dev-db.ts', DB_NAME, '--reset', '--no-seed'], {
		cwd: ROOT,
		env: { ...process.env, DATABASE_URL: base.toString() },
		encoding: 'utf8'
	});
	if (made.status !== 0) throw new Error(`Could not make ${DB_NAME}: ${made.stderr || made.stdout}`);
	db = createSql(DATABASE_URL, { max: 2 });
	console.log(`# ${DB_NAME} made afresh; dev server on ${ORIGIN}; screenshots in ${SHOTS}`);

	await startServer();
	check(true, 'the dev server reports the social space ready (Postgres index and realtime hub)');
	browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars'] });

	// Vite optimises dependencies the first time a page asks for them and reloads open pages when it
	// does; one throwaway visit first keeps that out of the journeys' no-reload checks.
	{
		const warm = await browser.createBrowserContext();
		const page = await warm.newPage();
		await page.goto(`${ORIGIN}/dev/login?returnTo=/home`, { waitUntil: 'load' });
		await page.type('input[name=email]', 'warmup@example.com');
		await Promise.all([page.waitForNavigation(), page.click('form button[type=submit]')]);
		await until(async () => new URL(page.url()).pathname === '/onboarding', 30_000);
		await sleep(3000);
		await warm.close();
	}

	const A = await newPerson('alice');
	const B = await newPerson('bob');
	let C: Person | null = null;
	let D: Person | null = null;
	const GROUP = 'hill';
	const GROUP_PATH = `/g/${GROUP}.groups.dogpark.space`;
	let postPath = '';
	let channelPath = '';
	let eventPath = '';
	let dmPath = '';
	let groupChatPath = '';
	const DM_A = `Secret onion plan ${randomBytes(4).toString('hex')}`;
	const DM_B = `Bulb count confirmed ${randomBytes(4).toString('hex')}`;
	const GC_BEFORE = `Before dan joined ${randomBytes(4).toString('hex')}`;
	const GC_AFTER = `After dan joined ${randomBytes(4).toString('hex')}`;

	// ── 1 ────────────────────────────────────────────────────────────────────────────────────────
	await section('1. signing in and onboarding, encrypted chat included', async () => {
		for (const p of [A, B]) {
			await signIn(p);
			check(await until(async () => path(p.page) === '/onboarding'), `${p.name} signs in at /dev/login and is sent to onboarding`, p.page.url());
			if (p === A) {
				const l = await layoutChecks(p.page, '/onboarding');
				check(l.brand && l.cyan, '/onboarding wears Dog Park’s name and its cyan primary button', l);
			}
			await onboard(p);
			const mine = await me(p.page);
			check(mine.status === 200 && mine.body?.onboarded === true, `${p.name} is onboarded`, mine);
			const e2ee = mine.body?.e2ee as { publicKey?: string; hasBackup?: boolean } | undefined;
			check(Boolean(e2ee?.publicKey) && e2ee?.hasBackup === true, `${p.name} has a chat key, and a passphrase-locked backup of it on the server`, e2ee);
		}
		await layoutChecks(A.page, '/home');
		const s = await latestStream(A.page);
		check(s && s.status === 200 && s.events[0] === 'hello' && s.events.includes('rows') && !s.ended, 'the page holds an open realtime stream that said hello and is delivering rows', s);
	});

	// ── 2 ────────────────────────────────────────────────────────────────────────────────────────
	await section('2. a group: made, found, joined', async () => {
		await goto(A.page, '/groups/new');
		await fill(A.page, /^Group name/, 'Hill Onions');
		await fill(A.page, /^Address/, GROUP);
		await fill(A.page, /^Description/, 'Onions on the hill');
		await click(A.page, 'label', /^Anyone/);
		await click(A.page, 'button', /^Create group$/);
		check(await until(async () => path(A.page) === GROUP_PATH), 'A creates an open group and lands on it', A.page.url());
		check(await waitText(A.page, /\b1 member\b/), 'A’s group screen counts 1 member');

		await goto(B.page, '/groups');
		const search = await until(() => B.page.$('main input[type=search]'));
		await search!.type('Hill');
		const loads = loadsOf(B.page);
		await click(B.page, 'main a', /Hill Onions/);
		check(await until(async () => path(B.page) === GROUP_PATH), 'B finds it by searching on /groups and opens it');
		await click(B.page, 'button', /^Join group$/);
		check(await waitText(B.page, /\b2 members\b/) && /\bMember\b/.test(await mainText(B.page)), 'B joins; B’s screen says member and counts 2');
		check(await waitText(A.page, /\b2 members\b/), 'A’s open group screen counts 2 members without a reload');
		check(loadsOf(B.page) === loads, 'B got there without a page load');
	});

	// ── 3 ────────────────────────────────────────────────────────────────────────────────────────
	await section('3. posts, comments and a poll, live', async () => {
		const loadsA = loadsOf(A.page);
		const loadsB = loadsOf(B.page);
		await compose(A.page, 'Write something', 'Who is at the hill today?', /^Post$/);
		check(await waitText(B.page, /Who is at the hill today\?/), 'A posts; it appears on B’s open group screen without a reload');
		const link = await findByText(A.page, 'main a', /^Comment$/);
		postPath = new URL(await link.evaluate((a) => (a as HTMLAnchorElement).href)).pathname;
		await link.click();
		check(await until(async () => path(A.page) === postPath), 'A opens the post');
		await click(B.page, 'main a', /^Comment$/);
		await until(async () => path(B.page) === postPath);
		await compose(B.page, 'Write a comment', 'Me and my onion', /^Comment$/);
		check(await waitText(A.page, /Me and my onion/), 'B comments; A sees the comment arrive on the post');
		check(/1 comment/.test(await mainText(A.page)), 'and the count says 1 comment');

		await A.page.goBack();
		await B.page.goBack();
		await until(async () => path(A.page) === GROUP_PATH && path(B.page) === GROUP_PATH);
		await click(A.page, 'button', /^Poll$/);
		const question = await until(() => A.page.$('textarea[placeholder^="Ask a question"]'));
		await question!.type('Red or white?');
		await A.page.type('input[placeholder="Option 1"]', 'Red');
		await A.page.type('input[placeholder="Option 2"]', 'White');
		await click(A.page, 'button', /^Post$/);
		check(await until(async () => (await B.page.$$('section.poll')).length === 1), 'A’s poll appears on B’s screen');
		check(await until(async () => /0 votes/.test(await A.page.$eval('section.poll', (s) => (s as HTMLElement).innerText))), 'A’s poll starts at 0 votes');
		await click(B.page, 'section.poll button', /^White$/);
		check(await until(async () => /100%[\s\S]*1 vote, your vote/.test(await B.page.$eval('section.poll', (s) => (s as HTMLElement).innerText))), 'B votes White and sees the result');
		check(await until(async () => /\b1 vote\b/.test(await A.page.$eval('section.poll', (s) => (s as HTMLElement).innerText))), 'A sees the tally move to 1 vote without a reload');
		check(loadsOf(A.page) === loadsA && loadsOf(B.page) === loadsB, 'no page loads in this journey');
	});

	// ── 4 ────────────────────────────────────────────────────────────────────────────────────────
	await section('4. a channel: both ways, live, with unread markers', async () => {
		await goto(A.page, `${GROUP_PATH}/channels/new`);
		const name = await until(() => A.page.$('input[placeholder="general"]'));
		await name!.type('general');
		await click(A.page, 'button', /^Create channel$/);
		check(await until(async () => /\/channels\/[^/]+$/.test(path(A.page)) && !path(A.page).endsWith('/new')), 'A makes #general and is in it', A.page.url());
		channelPath = path(A.page);

		await goto(B.page, `${GROUP_PATH}/channels`);
		check(await waitText(B.page, /general/), 'B sees #general in the group’s channels');
		const loadsA = loadsOf(A.page);
		const loadsB = loadsOf(B.page);
		await compose(A.page, 'Message #general', 'Hello hill', 'enter');
		await compose(A.page, 'Message #general', 'Anyone around?', 'enter');
		check(await waitText(A.page, /Anyone around\?/), 'A’s messages show in A’s channel');
		check(await waitText(B.page, /general[\s\S]*2\s*unread/), 'B’s channel list marks 2 unread without a reload', await mainText(B.page));
		check(await until(async () => (await tabBadge(B.page, 'Chats')) === 1), 'and B’s Chats tab shows a badge', await tabBadge(B.page, 'Chats'));
		await click(B.page, 'main a', /^general/);
		check(await until(async () => path(B.page) === channelPath), 'B opens the channel');
		check(await waitText(B.page, /Hello hill[\s\S]*Anyone around\?/), 'B reads both messages');
		check(await until(async () => (await tabBadge(B.page, 'Chats')) === 0), 'reading them clears B’s Chats badge');
		await compose(B.page, 'Message #general', 'Here, by the bench', 'enter');
		check(await waitText(A.page, /Here, by the bench/), 'B replies; A sees it arrive live');
		check(loadsOf(A.page) === loadsA && loadsOf(B.page) === loadsB, 'all of it without a page load');
		await B.page.goBack();
		check(await until(async () => path(B.page) === `${GROUP_PATH}/channels` && /general/.test(await mainText(B.page))), 'back on the channel list');
		check(!/unread/.test(await mainText(B.page)), 'it no longer marks anything unread for B', await mainText(B.page));
	});

	// ── 5 ────────────────────────────────────────────────────────────────────────────────────────
	await section('5. an event, and an answer to it', async () => {
		await goto(B.page, `${GROUP_PATH}/events`);
		await goto(A.page, `${GROUP_PATH}/events`);
		await click(A.page, 'main a', /^New event$/);
		const nameBox = await until(() => A.page.$('input[placeholder="Saturday park cleanup"]'));
		await layoutChecks(A.page, '/events/new');
		await shoot(A.page, 'new-event');
		await A.page.setViewport({ width: 390, height: 844 });
		await nameBox!.type('Harvest night');
		await A.page.evaluate(() => {
			const d = new Date(Date.now() + 2 * 86_400_000);
			const pad = (n: number) => String(n).padStart(2, '0');
			const input = document.querySelector('input[type=datetime-local]') as HTMLInputElement;
			input.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T19:00`;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new Event('change', { bubbles: true }));
		});
		await click(A.page, 'button', /^Create event$/);
		check(await until(async () => /\/events\/[^/]+$/.test(path(A.page)) && path(A.page).startsWith(GROUP_PATH)), 'A creates an event and lands on it', A.page.url());
		eventPath = path(A.page);
		check(await waitText(A.page, /0 people going/), 'A’s event says 0 people going');
		check(await waitText(B.page, /Harvest night/), 'it appears in the group’s events on B’s open screen without a reload');
		await click(B.page, 'main a', /Harvest night/);
		await until(async () => path(B.page) === eventPath);
		await click(B.page, 'main button', /^Going$/);
		check(await until(async () => (await B.page.$eval('main', (m) => [...m.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Going')?.getAttribute('aria-pressed'))) === 'true'), 'B answers going');
		check(await waitText(B.page, /Show this at the door/), 'B gets a ticket for the door');
		check(await waitText(A.page, /1 person going[\s\S]*bob/), 'A sees B’s answer without a reload');
	});

	// ── 6 ────────────────────────────────────────────────────────────────────────────────────────
	await section('6. encrypted chat between browsers', async () => {
		await goto(B.page, '/chats');
		await goto(A.page, '/chats/new');
		const who = await until(() => A.page.$('main input[type=search]'));
		await who!.type('bob');
		await click(A.page, 'main li button', /@bob\.dev\.test/);
		await click(A.page, 'button', /^Start chat$/);
		check(await until(async () => /^\/chats\/dm-/.test(path(A.page))), 'A starts a direct message with B', A.page.url());
		dmPath = path(A.page);
		await compose(A.page, 'Message', DM_A, 'enter');
		check(await waitText(A.page, new RegExp(DM_A)), 'A’s message shows in A’s chat');
		check(await waitText(B.page, new RegExp(`alice[\\s\\S]*${DM_A}[\\s\\S]*1\\s*unread`)), 'B’s open chat list shows it, decrypted, marked unread, without a reload');
		await click(B.page, 'main a', /alice/);
		await until(async () => path(B.page) === dmPath);
		check(await waitText(B.page, new RegExp(DM_A)), 'B reads the plaintext in B’s browser');
		await compose(B.page, 'Message', DM_B, 'enter');
		check(await waitText(A.page, new RegExp(DM_B)), 'B replies; A reads it live');
		check(/End-to-end encrypted/.test(await mainText(A.page)), 'the chat says it is end-to-end encrypted');

		const rows = await db!<{ n: number }[]>`SELECT count(*)::int AS n FROM social_chat_messages`;
		check(rows[0]!.n >= 2, 'the chat message table holds the messages', rows[0]);
		for (const plain of [DM_A, DM_B]) {
			const hits = await db!<{ n: number }[]>`SELECT count(*)::int AS n FROM social_chat_messages m WHERE strpos(m::text, ${plain}) > 0`;
			check(hits[0]!.n === 0, `no row of social_chat_messages contains "${plain}"`, hits[0]);
		}

		// A group chat of four: made with B and C (it needs two others), then D is added.
		C = await newPerson('cat');
		D = await newPerson('dan');
		for (const p of [C, D]) {
			await signIn(p);
			await until(async () => path(p.page) === '/onboarding');
			await onboard(p);
		}
		await goto(A.page, '/chats/new');
		await click(A.page, 'button', /^Group chat$/);
		const title = await until(() => A.page.$('input[placeholder="Garden committee"]'));
		await title!.type('Garden');
		for (const name of ['bob', 'cat']) {
			const box = await visible(A.page, 'main input[type=search]');
			await box.click({ count: 3 });
			await box.type(name);
			await click(A.page, 'main li button', new RegExp(`@${name}\\.dev\\.test`));
		}
		await click(A.page, 'button', /^Create group chat/);
		check(await until(async () => /^\/chats\/[0-9a-f-]{36}$/.test(path(A.page))), 'A makes a group chat with B and C', A.page.url());
		groupChatPath = path(A.page);
		await compose(A.page, 'Message', GC_BEFORE, 'enter');
		await goto(C.page, groupChatPath);
		check(await waitText(C.page, new RegExp(GC_BEFORE)), 'C reads the first message');
		await goto(A.page, `${groupChatPath}/members`);
		await click(A.page, 'button', /^Add people$/);
		const add = await until(() => A.page.$('dialog[open] input[type=search]'));
		await add!.type('dan');
		await click(A.page, 'dialog[open] button', /^Add$/);
		check(await waitText(A.page, /@dan\.dev\.test/), 'A adds D to the chat');
		await goto(A.page, groupChatPath);
		await compose(A.page, 'Message', GC_AFTER, 'enter');
		await goto(D.page, groupChatPath);
		check(await waitText(D.page, new RegExp(GC_AFTER)), 'D reads what was said after joining');
		check(!(await mainText(D.page)).includes(GC_BEFORE), 'D cannot read what was said before');
		check(await waitText(C.page, new RegExp(`${GC_BEFORE}[\\s\\S]*${GC_AFTER}`)), 'C, there from the start, reads both (the second live)');
		for (const plain of [GC_BEFORE, GC_AFTER]) {
			const hits = await db!<{ n: number }[]>`SELECT count(*)::int AS n FROM social_chat_messages m WHERE strpos(m::text, ${plain}) > 0`;
			check(hits[0]!.n === 0, `no row of social_chat_messages contains "${plain}"`, hits[0]);
		}
		// Every social table, not only the messages: the plaintexts are nowhere.
		const tables = await db!<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'social_%'`;
		const anywhere: string[] = [];
		for (const { name } of tables) {
			for (const plain of [DM_A, DM_B, GC_BEFORE, GC_AFTER]) {
				const [hit] = await db!.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${name}" t WHERE strpos(t::text, $1) > 0`, [plain]);
				if (hit!.n > 0) anywhere.push(`${name}: ${plain}`);
			}
		}
		check(anywhere.length === 0, `none of the ${tables.length} social tables holds any chat plaintext`, anywhere);
		check(![DM_A, DM_B, GC_BEFORE, GC_AFTER].some((p) => serverLog.some((l) => l.includes(p))), 'nor does the server’s log');
	});

	// ── 7 ────────────────────────────────────────────────────────────────────────────────────────
	await section('7. notifications, live, with the badge', async () => {
		await goto(B.page, GROUP_PATH);
		await compose(B.page, 'Write something', 'The bench is free', /^Post$/);
		await waitText(B.page, /The bench is free/);
		await goto(B.page, '/notifications');
		check(await waitText(B.page, /alice added you to a chat/), 'B’s notifications list what A did (added B to a chat)');
		check(/New event in Hill Onions/.test(await mainText(B.page)), 'and A’s new event');
		const before = await tabBadge(B.page, 'Alerts');
		check(before > 0, `B’s Alerts badge counts the unread ones (${before})`);
		const loadsB = loadsOf(B.page);
		await goto(A.page, GROUP_PATH);
		const benchPost = await A.page.waitForFunction(() => [...document.querySelectorAll('article, li, section')].some((e) => /The bench is free/.test((e as HTMLElement).innerText)), { timeout: 15_000 }).then(() => true, () => false);
		check(benchPost, 'A sees B’s post on the group');
		// Open B's post from its own comment link (the newest post is first).
		await click(A.page, 'main a', /^Comment$/);
		await until(async () => /\/posts\//.test(path(A.page)));
		await compose(A.page, 'Write a comment', 'Saving it for you', /^Comment$/);
		check(await waitText(B.page, /alice commented on your post/), 'A comments on B’s post; B’s open list shows it without a reload');
		check(await until(async () => (await tabBadge(B.page, 'Alerts')) === before + 1), `B’s Alerts badge goes from ${before} to ${before + 1}`, await tabBadge(B.page, 'Alerts'));
		await click(B.page, 'button', /^Mark all read$/);
		check(await until(async () => (await tabBadge(B.page, 'Alerts')) === 0), 'Mark all read clears B’s badge');
		check(loadsOf(B.page) === loadsB, 'all without a reload of B’s page');
	});

	// ── 8 ────────────────────────────────────────────────────────────────────────────────────────
	await section('8. A signs out; B carries on', async () => {
		await goto(B.page, GROUP_PATH);
		await waitText(B.page, /The bench is free/);
		const bStream = (await streams(B.page)).length;

		// A second listener on A's own session, from outside the browser: whether the server ends it.
		const cookie = (await A.context.cookies()).find((c) => c.name === 'dp_session')?.value;
		if (!cookie) throw new Error('A has no session cookie');
		const outside = new AbortController();
		const res = await fetch(`${ORIGIN}/api/realtime/stream`, { headers: { cookie: `dp_session=${cookie}`, accept: 'text/event-stream' }, signal: outside.signal });
		const seen: string[] = [];
		let outsideEnded = false;
		const reading = (async () => {
			const reader = res.body!.getReader();
			const decoder = new TextDecoder();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					for (const m of decoder.decode(value).matchAll(/event: (\w+)\ndata: (.*)/g)) seen.push(m[1] === 'end' ? `end:${/"reason":"(\w+)"/.exec(m[2]!)?.[1]}` : m[1]!);
				}
				outsideEnded = true;
			} catch {
				// Aborted below if the server never ends it.
			}
		})();
		check(await until(async () => seen.includes('hello')), 'a stream opened with A’s session cookie from outside the browser says hello', { status: res.status, seen });

		await goto(A.page, '/settings');
		await click(A.page, 'main button', /^Sign out$/);
		const w = watched.get(A.page)!;
		w.signedOutAt = Date.now();
		await click(A.page, 'dialog[open] button', /^Sign out$/);
		check(await until(async () => path(A.page) === '/', 20_000), 'A lands on the site’s front page', A.page.url());
		check(await until(async () => Boolean(await A.page.$('a[href^="/login"]'))), 'which offers to sign in: A is signed out');
		check(!(await A.context.cookies()).some((c) => c.name === 'dp_session'), 'A’s browser has no session cookie');
		check(await until(async () => outsideEnded, 10_000), 'the server ended the stream on A’s session', seen);
		check(seen.includes('end:signedOut'), 'saying signedOut', seen);
		const again = await fetch(`${ORIGIN}/api/realtime/stream`, { headers: { cookie: `dp_session=${cookie}`, accept: 'text/event-stream' } });
		check(again.status === 401, 'and refuses a new stream on that session (401)', again.status);
		await again.body?.cancel();
		outside.abort();
		await reading;

		await goto(A.page, '/home');
		check(await until(async () => path(A.page) === '/login'), '/home in A’s browser now goes to /login', A.page.url());

		const bNow = await streams(B.page);
		check(bNow.length === bStream && !bNow.at(-1)?.ended, 'B’s stream is still the same open one', bNow.at(-1));
		const eventsBefore = bNow.at(-1)?.events.length ?? 0;
		await compose(B.page, 'Write something', 'Still here after alice left', /^Post$/);
		check(await waitText(B.page, /Still here after alice left/), 'B posts, and it shows');
		const bAfter = await latestStream(B.page);
		check((bAfter?.events.length ?? 0) > eventsBefore && !bAfter?.ended, 'over B’s live stream', bAfter);
	});

	// ── 9 ────────────────────────────────────────────────────────────────────────────────────────
	await section('9. B reloads the group screen', async () => {
		await B.page.reload({ waitUntil: 'load' });
		check(await waitText(B.page, /Still here after alice left/), 'B’s own latest post is there');
		const text = await mainText(B.page);
		check(/2 members/.test(text), 'the member count', text.slice(0, 200));
		check(/Who is at the hill today\?/.test(text) && /The bench is free/.test(text), 'the earlier posts');
		check(/Red or white\?[\s\S]*1 vote, your vote/.test(text), 'the poll with B’s vote');
		check(/1 comment/.test(text), 'the comment count');
		const s = await latestStream(B.page);
		check(s?.events[0] === 'hello' && !s.ended, 'and a new stream is open', s);
	});

	// ── 9b ───────────────────────────────────────────────────────────────────────────────────────
	await section('9b. a quiet page stays connected', async () => {
		// C has sat on the group chat since journey 6. The client gives up on a stream silent for three
		// heartbeats; the hub's heartbeats must reach the page to keep it.
		const page = C!.page;
		const first = (await streams(page)).length;
		const kept = await until(async () => {
			const s = await latestStream(page);
			return s && !s.ended && s.events.filter((e) => e === 'hb').length >= 3 ? s : null;
		}, 80_000, 1000);
		check(kept, 'C’s stream has had three heartbeats and is still open', await latestStream(page));
		check((await streams(page)).length === first, 'the same stream all along: no reconnect', (await streams(page)).length - first);
		if (path(D!.page) !== groupChatPath) await goto(D!.page, groupChatPath);
		await compose(D!.page, 'Message', 'Still there, C?', 'enter');
		check(await waitText(page, /Still there, C\?/), 'and it still delivers: D’s next message reaches C, live');
	});

	// ── 10 ───────────────────────────────────────────────────────────────────────────────────────
	await section('10. the server restarts', async () => {
		const before = (await streams(B.page)).length;
		const loadsBefore = loadsOf(B.page);
		serverDownSince = Date.now();
		await stopServer();
		check(!(await healthz()), 'the server is stopped');
		await sleep(2000);
		await startServer();
		check(true, 'and started again on the same database');
		// The client reconnects by itself (backing off), or Vite's own client reloads the page when its
		// dev server comes back; either way B should end up live again without doing anything.
		check(await until(async () => {
			const all = await streams(B.page);
			return all.length > 0 && (all.length > before || loadsOf(B.page) > loadsBefore) && all.at(-1)?.events.includes('hello') && !all.at(-1)?.ended;
		}, 60_000), 'B’s page is connected again without B doing anything', await streams(B.page).catch(() => null));
		console.log(`# B's page came back ${loadsOf(B.page) > loadsBefore ? 'by a page load (Vite’s dev client reloads when its server returns)' : 'by the realtime client reconnecting on its own'}`);
		check(await waitText(B.page, /Still here after alice left[\s\S]*The bench is free[\s\S]*Who is at the hill today\?/), 'B’s group screen still shows every post');

		await signIn(A);
		check(await until(async () => path(A.page) === '/home', 20_000), 'A signs in again and goes straight to /home: onboarding was kept', A.page.url());
		await goto(A.page, GROUP_PATH);
		check(await waitText(A.page, /Still here after alice left[\s\S]*Red or white\?[\s\S]*Who is at the hill today\?/), 'A sees the group as it was, B’s post from while A was away included');
		await goto(A.page, dmPath);
		// A chose to remove the chat key from this browser when signing out (the default), so the
		// passphrase unlocks it again from the server's locked copy.
		const locked = await until(async () => /Unlock your chats/.test(await mainText(A.page)) || new RegExp(DM_A).test(await mainText(A.page)), 20_000);
		if (locked && !new RegExp(DM_A).test(await mainText(A.page))) {
			check(true, 'A’s chat key was removed from this browser at sign-out, so the chat asks for the passphrase');
			await click(A.page, 'main a, main button', /^Unlock$/);
			await fill(A.page, /^Recovery passphrase/, A.passphrase);
			await click(A.page, 'main button', /^Unlock$/);
			await until(async () => !/Unlock your chats/.test(await mainText(A.page)), 60_000);
			check(await until(async () => path(A.page) === dmPath), 'unlocking brings A back to the chat they were reading', A.page.url());
			if (path(A.page) !== dmPath) await goto(A.page, dmPath);
		}
		check(await waitText(A.page, new RegExp(`${DM_A}[\\s\\S]*${DM_B}`), 60_000), 'A unlocks chat with the passphrase and reads the whole conversation again', (await mainText(A.page)).slice(0, 300));
		await goto(B.page, dmPath);
		check(await waitText(B.page, new RegExp(`${DM_A}[\\s\\S]*${DM_B}`)), 'B reads it too');
		await goto(B.page, eventPath);
		check(await waitText(B.page, /1 person going/), 'the event still counts B as going');
		await goto(B.page, '/notifications');
		check(await waitText(B.page, /alice commented on your post/), 'B’s notifications are all there');
		await goto(B.page, GROUP_PATH);
		await goto(A.page, GROUP_PATH);
		await compose(A.page, 'Write something', 'Back after the restart', /^Post$/);
		check(await waitText(B.page, /Back after the restart/), 'A posts after the restart and B sees it live');
	});

	// ── 11 ───────────────────────────────────────────────────────────────────────────────────────
	await section('11. phone widths, where the cards sit, and how it looks', async () => {
		// B on a phone: an iPhone's user agent (where the site would offer its install card after one
		// navigation), and a new version waiting, forced, so the update card is up on every screen.
		const page = await watch(await B.context.newPage(), 'bob (phone)');
		await page.setUserAgent(IPHONE_UA);
		await page.evaluateOnNewDocument(FORCE_UPDATE);
		await page.setViewport({ width: 390, height: 844 });
		await goto(page, '/home');
		await waitText(page, /Coming up/);
		check(await until(async () => (await page.$$('.pwa-dock .pwa-card')).length > 0), 'the update card shows in the social space (a new version forced as waiting)');
		await click(page, 'nav.tabbar a', /^Groups/);
		await until(async () => path(page) === '/groups');
		// The site's own card would be up by now (an iPhone, a second screen); here it must not be.
		await sleep(1500);
		check(!(await page.$('.pwa-dock [aria-label="Install the app"]')), 'no install card in the social space after a second screen, on an iPhone');

		const screens: [string, string, RegExp][] = [
			['home', '/home', /Coming up/],
			['groups', '/groups', /Groups to explore|Your groups/],
			['group', GROUP_PATH, /Who is at the hill today\?/],
			['post', postPath, /Me and my onion/],
			['channels', `${GROUP_PATH}/channels`, /general/],
			['channel', channelPath, /Here, by the bench/],
			['group-events', `${GROUP_PATH}/events`, /Harvest night/],
			['event', eventPath, /Harvest night/],
			['events', '/events', /Harvest night|events/i],
			['chats', '/chats', /alice|Garden/],
			['dm', dmPath, new RegExp(DM_B)],
			['group-chat', groupChatPath, new RegExp(GC_AFTER)],
			['inbox', '/inbox', /general|alice|Garden/],
			['notifications', '/notifications', /alice/],
			['settings', '/settings', /Sign out/],
			['profile', '/u/bob.dev.test', /bob/],
			['new-group', '/groups/new', /Create a group/],
			['new-chat', '/chats/new', /New chat/]
		];
		const withCards = new Set(['home', 'post', 'channel', 'dm', 'group-chat', 'new-group', 'settings']);
		for (const [name, to, ready] of screens) {
			// Moving inside the app as a person does (a link), so the page and its card stay up.
			await page.evaluate((to) => {
				const a = document.createElement('a');
				a.href = to;
				document.body.append(a);
				a.click();
				a.remove();
			}, to);
			await until(async () => path(page) === to);
			if (!(await waitText(page, ready))) check(false, `${to} shows what it should`, (await mainText(page)).slice(0, 200));
			for (const width of [390, 360, 1280]) {
				await page.setViewport({ width, height: width >= 900 ? 900 : 844 });
				const l = await layoutChecks(page, to, true);
				if (width === 390) {
					check(l.aberration.length === 0, `${to}: none of the site’s aberration styling`, l.aberration);
					check(l.brand && l.cyan, `${to}: Dog Park’s name, and its cyan on the primary button`, l);
				}
			}
			await shoot(page, name);
			if (withCards.has(name)) await shoot(page, name, [390, 1280], true);
			await page.setViewport({ width: 390, height: 844 });
		}

		// Settings is where the social space offers to install. On an iPhone: the Share-menu steps.
		await goto(page, '/settings');
		check(await waitText(page, /Install Dog Park[\s\S]*Add to Home Screen/), 'on an iPhone, Settings explains installing (Share, then Add to Home Screen)');
		await closePage(page);

		// The screens shown instead of the shell, with the update card up: the API refusing for want of
		// consent (blocked) and not answering (unavailable). The check answers /api/me itself.
		for (const [name, status, body, ready] of [
			['blocked', 403, JSON.stringify({ error: 'SocialConsentNeeded', message: 'Sign in once more to let Dog Park post in groups for you.' }), /one more permission/],
			['unavailable', 503, 'The social space is not available right now. Try again in a minute.', /not available right now/]
		] as const) {
			const forged = await watch(await B.context.newPage(), `bob (${name})`);
			watched.get(forged)!.forging = true;
			await forged.evaluateOnNewDocument(FORCE_UPDATE);
			await forged.setRequestInterception(true);
			forged.on('request', (r) => {
				if (new URL(r.url()).pathname === '/api/me') void r.respond({ status, contentType: status === 403 ? 'application/json' : 'text/plain', body });
				else void r.continue();
			});
			await forged.setViewport({ width: 390, height: 844 });
			await goto(forged, '/home');
			if (!(await waitText(forged, ready))) check(false, `the ${name} screen shows`, (await mainText(forged)).slice(0, 200));
			for (const width of [390, 360, 1280]) {
				await forged.setViewport({ width, height: width >= 900 ? 900 : 844 });
				await layoutChecks(forged, `/home (${name})`, true);
			}
			await shoot(forged, name);
			await shoot(forged, name, [390, 1280], true);
			await closePage(forged);
		}

		// Someone new on onboarding, on an iPhone, with the update card up: no shell there, and the
		// card sits under the nav all the same; no install card.
		const E = await newPerson('erin');
		await E.page.setUserAgent(IPHONE_UA);
		await E.page.evaluateOnNewDocument(FORCE_UPDATE);
		await signIn(E);
		await until(async () => path(E.page) === '/onboarding');
		await waitText(E.page, /Welcome to the community/);
		check(await until(async () => (await E.page.$$('.pwa-dock .pwa-card')).length > 0), 'the update card shows on onboarding');
		for (const width of [390, 360, 1280]) {
			await E.page.setViewport({ width, height: width >= 900 ? 900 : 844 });
			await layoutChecks(E.page, '/onboarding', true);
		}
		await shoot(E.page, 'onboarding');
		await shoot(E.page, 'onboarding', [390, 1280], true);
		await E.page.setViewport({ width: 390, height: 844 });
		await click(E.page, 'button', /^Continue$/);
		await until(async () => E.page.url().includes('step=chat'));
		for (const width of [390, 360, 1280]) {
			await E.page.setViewport({ width, height: width >= 900 ? 900 : 844 });
			await layoutChecks(E.page, '/onboarding?step=chat', true);
		}
		await shoot(E.page, 'onboarding-chat');
		await shoot(E.page, 'onboarding-chat', [390, 1280], true);

		// Off the social space nothing changed: on the site's own pages both cards are offered and
		// sit in the bottom right corner, as before.
		const site = await watch(await E.context.newPage(), 'erin (site)');
		await site.setUserAgent(IPHONE_UA);
		await site.evaluateOnNewDocument(FORCE_UPDATE);
		await site.setViewport({ width: 390, height: 844 });
		await goto(site, '/');
		await hydrated(site);
		await site.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/about';
			document.body.append(a);
			a.click();
			a.remove();
		});
		await until(async () => path(site) === '/about');
		const both = await until(async () => (await site.$$('.pwa-dock .pwa-card')).length === 2);
		check(both, 'on the site’s own pages, the update and install cards are both offered (an iPhone, a second page)');
		for (const width of [390, 1280]) {
			await site.setViewport({ width, height: width >= 900 ? 900 : 844 });
			await sleep(300);
			const d = await site.evaluate(() => {
				const r = document.querySelector('.pwa-dock')!.getBoundingClientRect();
				return { bottom: Math.round(r.bottom), right: Math.round(r.right), vw: document.documentElement.clientWidth, vh: innerHeight };
			});
			check(d.vh - d.bottom <= 40 && d.vw - d.right <= 48, `on the site’s own pages at ${width}, the cards sit in the bottom right corner, as before`, d);
		}
		await shoot(site, 'site-about', [390, 1280], true);
		await closePage(site);
	});

	// ── 12 ───────────────────────────────────────────────────────────────────────────────────────
	await section('12. installing: one prompt, offered by Settings and the site’s card', async () => {
		const real = await A.page.evaluate(() => (window as unknown as { __realInstallPrompts: number }).__realInstallPrompts);
		console.log(`# Chrome itself offered to install on A's page ${real} time(s) (headless Chrome usually does not)`);
		// Chrome hands a page it would install a `beforeinstallprompt`; one is made up here.
		await A.page.setViewport({ width: 1280, height: 900 });
		await goto(A.page, '/settings');
		await waitText(A.page, /Sign out/);
		await hydrated(A.page);
		if (real === 0) check(!/Install Dog Park/.test(await mainText(A.page)), 'Settings offers no install where the browser offers none (desktop Chrome, no prompt yet)');
		await A.page.evaluate(FAKE_INSTALL_PROMPT);
		check(await waitText(A.page, /Install Dog Park/), 'once the browser offers to install, Settings shows "Install app"');
		await click(A.page, 'button', /^Install app$/);
		check(await until(() => A.page.evaluate(() => (window as unknown as { __prompted: number }).__prompted === 1)), 'Settings’ "Install app" opens the browser’s own install dialog');
		check(await until(async () => /Dog Park is installed/.test(await A.page.evaluate(() => document.body.innerText))), 'accepting it, Settings says Dog Park is installed');
		check(await until(async () => !/Install Dog Park/.test(await mainText(A.page))), 'and stops offering it (a prompt is used once)');

		// The site's own card uses the same prompt: used there, Settings does not offer it again.
		await goto(A.page, '/about');
		await hydrated(A.page);
		await A.page.evaluate(FAKE_INSTALL_PROMPT);
		await A.page.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/members';
			document.body.append(a);
			a.click();
			a.remove();
		});
		await until(async () => path(A.page) === '/members');
		check(await until(async () => Boolean(await A.page.$('.pwa-dock [aria-label="Install the app"]'))), 'on the site’s own pages, the install card offers the browser’s prompt after a second page');
		await click(A.page, '.pwa-dock button', /^Install app$/);
		check(await until(() => A.page.evaluate(() => (window as unknown as { __prompted: number }).__prompted === 1)), 'the card’s "Install app" opens the browser’s install dialog');
		await A.page.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/settings';
			document.body.append(a);
			a.click();
			a.remove();
		});
		await until(async () => path(A.page) === '/settings');
		await waitText(A.page, /Sign out/);
		check(!/Install Dog Park/.test(await mainText(A.page)), 'a prompt the card used is not offered again by Settings');
		await A.page.setViewport({ width: 390, height: 844 });
	});

	// ── 13 ───────────────────────────────────────────────────────────────────────────────────────
	await section('13. one header: the site’s nav on the social pages, and the way to the profile', async () => {
		const page = A.page;
		/** The site's nav as a person sees it now: what shows in the bar, and what the shell still carries. */
		const header = () =>
			page.evaluate(() => {
				const seen = (el: Element | null) => {
					if (!el) return false;
					const r = el.getBoundingClientRect();
					return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
				};
				const bar = document.querySelector('nav[aria-label="Site"]');
				if (!bar) return null;
				const r = bar.getBoundingClientRect();
				const actions = bar.querySelector('.actions')?.getBoundingClientRect();
				const brand = bar.querySelector('a.brand');
				return {
					fixedAtTop: getComputedStyle(bar).position === 'fixed' && r.top === 0,
					bottom: Math.round(r.bottom),
					vw: document.documentElement.clientWidth,
					brandHref: brand?.getAttribute('href') ?? null,
					brandRight: Math.round(brand?.getBoundingClientRect().right ?? 0),
					actionsLeft: actions && actions.width > 0 ? Math.round(actions.left) : null,
					actionsRight: actions && actions.width > 0 ? Math.round(actions.right) : null,
					links: [...bar.querySelectorAll('#site-menu a')].filter(seen).map((a) => ({ label: (a.textContent ?? '').trim(), href: a.getAttribute('href'), current: a.getAttribute('aria-current') === 'page' })),
					tools: [...bar.querySelectorAll('.tool')].filter(seen).map((t) => ({ label: t.getAttribute('aria-label'), size: Math.round(Math.min(t.getBoundingClientRect().width, t.getBoundingClientRect().height)), current: t.getAttribute('aria-current') === 'page' })),
					menuButton: seen(bar.querySelector('.toggle')) ? Math.round(bar.querySelector('.toggle')!.getBoundingClientRect().width) : null,
					// The shell's own navigation must not repeat what the nav has.
					shellRepeats: [...document.querySelectorAll('.social-app .shell :is(nav, header) a')].map((a) => a.getAttribute('href')).filter((h) => h === '/' || h === '/profile' || h === '/admin'),
					shellLogo: document.querySelectorAll('.social-app .shell :is(nav, header) img[src*="/icons/"]').length,
					railTop: (() => {
						const rail = document.querySelector('.shell > .rail');
						return rail && getComputedStyle(rail).display !== 'none' ? Math.round(rail.getBoundingClientRect().top) : null;
					})()
				};
			});
		const link = (h: Awaited<ReturnType<typeof header>>, label: string) => h?.links.find((l) => l.label === label);

		// Wide: the same bar as the rest of the site, over the shell.
		await page.setViewport({ width: 1280, height: 900 });
		await goto(page, '/home');
		await waitText(page, /Coming up|From your groups|What.s new/);
		await hydrated(page);
		let h = await header();
		check(h?.fixedAtTop && h.brandHref === '/', 'on /home the site’s nav is fixed at the top, its mark leading home', h);
		check(link(h, 'Community')?.current === true && h?.links.filter((l) => l.current).length === 1, 'Community is the nav’s current link on a social page', h?.links);
		check(link(h, 'Profile')?.href === '/profile', 'the nav’s Profile leads to the member’s own profile (/profile)', h?.links);
		check(h?.shellRepeats.length === 0 && h.shellLogo === 0, 'the shell has no second logo and no links of its own to the site, the profile or the admin area', { repeats: h?.shellRepeats, logos: h?.shellLogo });
		check(h?.railTop === h?.bottom, 'the rail starts where the nav ends', { railTop: h?.railTop, navBottom: h?.bottom });
		check(h?.tools.length === 0 && h.menuButton === null, 'on a wide screen the bar has no extra buttons: the rail has Find people and Settings', { tools: h?.tools, menuButton: h?.menuButton });

		// The nav moves between the two parts of the site without a page load, and is the same in both.
		await page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
		await click(page, 'nav[aria-label="Site"] #site-menu a', /^Profile$/);
		check(await until(async () => path(page) === '/profile'), 'the nav’s Profile opens /profile from the social space');
		await waitText(page, /Your profile/i);
		h = await header();
		check(link(h, 'Profile')?.current === true && link(h, 'Community')?.current === false, 'on /profile the same nav shows, with Profile current', h?.links);
		await click(page, 'nav[aria-label="Site"] #site-menu a', /^Community$/);
		check(await until(async () => path(page) === '/home'), 'the nav’s Community opens the social space from /profile');
		check(await waitText(page, /Coming up|From your groups|What.s new/), 'and the feed shows again');
		check(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true), 'both moves happened in the open page (no reload)');

		// A phone: the bar has the mark, Find people, Settings and the menu button; Profile is in the menu.
		await page.setViewport({ width: 390, height: 844 });
		await sleep(300);
		h = await header();
		check(h?.tools.map((t) => t.label).join(', ') === 'Find people, Settings' && h.tools.every((t) => t.size >= 44), 'on a phone the nav bar has Find people and Settings, each a 44px target', h?.tools);
		check(h?.menuButton !== null && h?.links.length === 0, 'and the menu button, with the links behind it', { menuButton: h?.menuButton, links: h?.links });
		await page.click('nav[aria-label="Site"] .tool[aria-label="Find people"]');
		check(await until(async () => Boolean(await page.$('dialog[open]'))), 'Find people in the nav bar opens the search');
		check(await until(async () => /Find people/.test(await page.evaluate(() => document.querySelector('dialog[open]')?.textContent ?? ''))), 'and it is the people search');
		await page.keyboard.press('Escape');
		await until(async () => !(await page.$('dialog[open]')));
		await page.click('nav[aria-label="Site"] .tool[aria-label="Settings"]');
		check(await until(async () => path(page) === '/settings'), 'Settings in the nav bar opens the community’s settings');
		await waitText(page, /Sign out/);
		h = await header();
		check(h?.tools.find((t) => t.label === 'Settings')?.current === true, 'and is marked as the current page there', h?.tools);
		await page.click('nav[aria-label="Site"] .toggle');
		check(await until(async () => Boolean(link(await header(), 'Profile'))), 'the menu button shows the site’s links, Profile among them');
		h = await header();
		check(link(h, 'Community')?.current === true, 'Community is current in the menu too', h?.links);
		await click(page, 'nav[aria-label="Site"] #site-menu a', /^Profile$/);
		check(await until(async () => path(page) === '/profile'), 'Profile in the menu opens /profile');
		check(await until(async () => (await header())?.tools.length === 0), 'off the social space the bar has only the menu button again');
		h = await header();
		check((h?.menuButton ?? 0) > 44, 'which wears its word, "Menu", as on every other page of the site', { menuButton: h?.menuButton });

		// 360: the narrowest phone the site supports. Everything in the bar fits beside the mark.
		await page.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/home';
			document.body.append(a);
			a.click();
			a.remove();
		});
		await until(async () => path(page) === '/home');
		await waitText(page, /Coming up|From your groups|What.s new/);
		for (const width of [390, 360]) {
			await page.setViewport({ width, height: 844 });
			await sleep(300);
			h = await header();
			check(
				h !== null && h.actionsLeft !== null && h.actionsRight !== null && h.brandRight <= h.actionsLeft && h.actionsRight <= h.vw && h.tools.length === 2 && h.menuButton !== null,
				`at ${width} the mark, Find people, Settings and the menu button fit in the bar without touching`,
				h && { brandRight: h.brandRight, actionsLeft: h.actionsLeft, actionsRight: h.actionsRight, vw: h.vw }
			);
		}
		await page.screenshot({ path: resolve(SHOTS, 'header-home-360.png') });
		await page.setViewport({ width: 390, height: 844 });
		await page.click('nav[aria-label="Site"] .toggle');
		await until(async () => Boolean(link(await header(), 'Profile')));
		await sleep(300);
		await page.screenshot({ path: resolve(SHOTS, 'header-menu-390.png') });
		await page.keyboard.press('Escape');
	});
} catch (err) {
	failed += 1;
	console.log(`not ok - ${err instanceof Error ? err.message : String(err)}`);
	if (process.env.SOCIAL_CHECK_DEBUG && err instanceof Error) console.log(err.stack);
} finally {
	await browser!?.close().catch(() => undefined);
	await stopServer();
	await db?.end({ timeout: 2 });
}

for (const [why, n] of expectedSeen) console.log(`# expected, not counted (${n}×): ${why}`);
const seconds = Math.round((Date.now() - started) / 1000);
console.log(failed ? `\n${failed} failed of ${step} (${seconds} s)` : `\nall ${step} passed (${seconds} s)`);
if (process.env.SOCIAL_CHECK_LOG) await Bun.write(process.env.SOCIAL_CHECK_LOG, serverLog.join('\n') + '\n');
process.exit(failed ? 1 : 0);
