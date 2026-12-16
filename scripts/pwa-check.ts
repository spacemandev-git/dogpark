/**
 * Checks the installable apps end to end against the production build, with the Chrome already
 * on this machine: each host (the platform, and each community) installs as its own app. It starts
 * `bun ./build` itself (it has to stop it to test offline for real: a browser's offline mode does
 * not reach the service worker's own fetches). It needs a database seeded by `scripts/dev-db.ts`
 * (Bonfire and Meadow), made with the same PUBLIC_URL as this run's (http://localhost:<port>).
 *
 *   bun run --bun build
 *   DATABASE_URL=postgres://… bun scripts/pwa-check.ts [--port 5185]
 *
 * What it checks, in order:
 *   1. Per host (platform, Bonfire, Meadow): the manifest names the host and opens its app; its
 *      icons are PNGs of the sizes it says, different per community; the favicon and Apple icon
 *      are served; /offline is rendered per host, names it, and says nothing about anyone.
 *   2. On Bonfire: the service worker installs, activates and controls the page; Chrome reports
 *      no installability errors; the offline cache holds /offline, /theme.css and the icon.
 *   3. Signed in (a throwaway account and session in DATABASE_URL, removed afterwards), the
 *      community's pages are browsed; nothing under the worker's private paths, and nothing marked
 *      private or no-store, reaches Cache Storage; /offline was fetched without the person.
 *   4. Signed out, Bonfire's front page is browsed and saved.
 *   5. Bonfire changes its color (the row, then a restart, as a new look reaches a running app):
 *      an open page reports it and the worker fetches the offline page again in the new color.
 *   6. The server is stopped and the page told it is offline: the front page shows its saved copy;
 *      an address never visited lands on /offline?from=…, in Bonfire's name and colors; /home
 *      lands there too, never on a saved copy.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { createSql } from '../src/lib/server/db/client.ts';
import { createSession } from '../src/lib/server/core/sessions.ts';
import { cookieName } from '../src/lib/server/core/cookie-rules.ts';
import { isPrivatePath, PRIVATE_PATHS } from '../src/service-worker/private-paths.ts';

const ROOT = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const at = args.indexOf('--port');
const PORT = Number(at === -1 ? 5185 : args[at + 1]);
const PLATFORM = `http://localhost:${PORT}`;
const BONFIRE = `http://bonfire.localhost:${PORT}`;
const MEADOW = `http://meadow.localhost:${PORT}`;
const SHOTS = resolve(process.env.PWA_CHECK_SHOTS ?? resolve(ROOT, '.data/shots/pwa'));
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	console.error('DATABASE_URL is required (the server needs it, and so does the signed-in check).');
	process.exit(1);
}

let failures = 0;
const check = (condition: unknown, text: string) => {
	if (!condition) failures++;
	console.log(`  ${condition ? '✓' : '✗'} ${text}`);
};

// --- The server --------------------------------------------------------------------------------

let server: ReturnType<typeof Bun.spawn> | undefined;
const APP_SECRET = process.env.APP_SECRET ?? randomBytes(32).toString('base64url');

async function startServer() {
	server = Bun.spawn(['bun', './build'], {
		cwd: process.env.BUILD_DIR ?? ROOT,
		// With the social space off every page of a community is a 404. It has no group host here, so
		// its API answers 503 and says why in the log; the pages are all this needs.
		env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', PUBLIC_URL: PLATFORM, APP_SECRET, BODY_SIZE_LIMIT: '6M', SOCIAL_ENABLED: '1' },
		stdout: 'ignore',
		stderr: 'inherit'
	});
	for (let i = 0; i < 100; i++) {
		if (await fetch(`${PLATFORM}/healthz`).then((r) => r.ok, () => false)) return;
		await Bun.sleep(200);
	}
	throw new Error(`The production server did not answer on ${PLATFORM}/healthz.`);
}

async function stopServer() {
	server?.kill('SIGTERM');
	await server?.exited;
	server = undefined;
}

// --- Helpers -----------------------------------------------------------------------------------

interface CachedEntry {
	cache: string;
	url: string;
	cacheControl: string | null;
}

function cacheContents(page: Page): Promise<CachedEntry[]> {
	return page.evaluate(async () => {
		const out: { cache: string; url: string; cacheControl: string | null }[] = [];
		for (const name of await caches.keys()) {
			const cache = await caches.open(name);
			for (const request of await cache.keys()) {
				const response = await cache.match(request);
				out.push({ cache: name, url: request.url, cacheControl: response?.headers.get('cache-control') ?? null });
			}
		}
		return out;
	});
}

/** The text of one entry of the worker's offline cache. */
const offlineCopy = (page: Page, path: string) =>
	page.evaluate(async (path) => {
		const name = (await caches.keys()).find((n) => n.startsWith('dogpark-offline-'));
		if (!name) return null;
		return (await (await caches.open(name)).match(path))?.text() ?? null;
	}, path);

const goto = (page: Page, url: string) => page.goto(url, { waitUntil: 'networkidle2', timeout: 20_000 });
/** Lets the worker's waitUntil(…) work finish. */
const settle = () => Bun.sleep(800);
const pngSize = (bytes: Uint8Array) => `${new DataView(bytes.buffer).getUint32(16)}x${new DataView(bytes.buffer).getUint32(20)}`;

// --- Run -----------------------------------------------------------------------------------------

const sql = createSql(DATABASE_URL, { max: 1 });
let accountId: string | undefined;
let browser: Browser | undefined;
const [bonfire] = await sql<{ accent: string }[]>`SELECT accent FROM communities WHERE slug = 'bonfire'`;
if (!bonfire) {
	console.error('No Bonfire in this database: seed it with scripts/dev-db.ts first.');
	process.exit(1);
}

try {
	mkdirSync(SHOTS, { recursive: true });
	await startServer();
	console.log(`Production build on ${PLATFORM}`);

	console.log('\n1. Each host is its own app');
	const firstIcon = new Map<string, Uint8Array>();
	for (const [origin, name, start] of [
		[PLATFORM, 'Dog Park', '/'],
		[BONFIRE, 'Bonfire', '/home'],
		[MEADOW, 'Meadow', '/home']
	] as const) {
		const manifest = (await (await fetch(`${origin}/manifest.webmanifest`)).json()) as { name: string; start_url: string; icons: { src: string; sizes: string; purpose: string }[] };
		check(manifest.name.startsWith(name) && manifest.start_url === start, `${origin}: the manifest is "${manifest.name}", opening ${manifest.start_url}`);
		for (const size of ['192x192', '512x512']) {
			check(['any', 'maskable'].every((p) => manifest.icons.some((i) => i.sizes === size && i.purpose === p)), `  an "any" and a maskable icon at ${size}`);
		}
		for (const icon of manifest.icons) {
			const response = await fetch(`${origin}${icon.src}`);
			const bytes = new Uint8Array(await response.arrayBuffer());
			check(response.ok && pngSize(bytes) === icon.sizes && /immutable/.test(response.headers.get('cache-control') ?? ''), `  ${icon.src} is a ${pngSize(bytes)} PNG, kept for ever at its version`);
			if (!firstIcon.has(origin)) firstIcon.set(origin, bytes);
		}
		for (const path of ['/favicon.ico', '/apple-touch-icon.png', '/icons/badge.png']) check((await fetch(`${origin}${path}`)).ok, `  ${path} served`);
		const offline = await fetch(`${origin}/offline`);
		const html = await offline.text();
		check(offline.ok && html.includes(`<title>Offline · ${name}</title>`), `  /offline answers 200, titled with ${name}`);
		check(/"?user"?:null/.test(html) && !/did:plc:dev/.test(html), '  and holds no one’s details');
	}
	const [b, m] = [firstIcon.get(BONFIRE), firstIcon.get(MEADOW)];
	check(b && m && Buffer.compare(Buffer.from(b), Buffer.from(m)) !== 0, 'Bonfire’s and Meadow’s icons differ');

	const executablePath = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	browser = await puppeteer.launch({ executablePath, headless: true, args: ['--hide-scrollbars'] });
	const page = await browser.newPage();
	await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	page.on('pageerror', (err) => console.log(`    page error: ${err instanceof Error ? err.message : String(err)}`));

	console.log('\n2. Bonfire’s service worker');
	await goto(page, `${BONFIRE}/welcome`);
	const sw = await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;
		return { state: registration.active?.state, scope: registration.scope };
	});
	check(sw.state === 'activated', `the worker is ${sw.state} (scope ${sw.scope})`);
	await page.reload({ waitUntil: 'networkidle2' });
	check(await page.evaluate(() => navigator.serviceWorker.controller !== null), 'and controls the page after a reload');
	const cdp = await page.createCDPSession();
	const installability = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] };
	check(installability.installabilityErrors.length === 0, `Chrome reports no installability errors ${installability.installabilityErrors.map((e) => e.errorId).join(', ')}`);
	await settle();
	const offlineEntries = (await cacheContents(page)).filter((e) => e.cache.startsWith('dogpark-offline-')).map((e) => new URL(e.url).pathname);
	check(['/offline', '/theme.css', '/icons/192.png'].every((p) => offlineEntries.includes(p)), `the offline cache holds ${offlineEntries.join(', ')}`);

	console.log('\n3. Signed in: nothing private is stored');
	const did = `did:plc:pwacheck${randomBytes(6).toString('hex')}`;
	const [account] = await sql<{ id: string; isSuspended: boolean }[]>`
		INSERT INTO accounts (did, name) VALUES (${did}, 'PWA check') RETURNING id, is_suspended
	`;
	accountId = account!.id;
	const { token } = await createSession(sql, account!, { host: 'bonfire.localhost', userAgent: null });
	await page.setCookie({ name: cookieName('session', false), value: token, url: BONFIRE, httpOnly: true, sameSite: 'Lax' });
	for (const path of ['/home', '/groups', '/events', '/chats', '/notifications', '/settings', '/community']) {
		const response = await goto(page, `${BONFIRE}${path}`);
		check(response?.status() === 200 && new URL(page.url()).pathname === path, `${path} → ${response?.status()} ${response?.headers()['cache-control'] ?? '(no cache-control)'}`);
	}
	await settle();
	const stored = await cacheContents(page);
	const privateStored = stored.filter((e) => isPrivatePath(new URL(e.url).pathname));
	check(privateStored.length === 0, `nothing under ${PRIVATE_PATHS.length} private paths is stored ${privateStored.map((e) => e.url).join(', ')}`);
	const marked = stored.filter((e) => /private|no-store/i.test(e.cacheControl ?? ''));
	check(marked.length === 0, `nothing stored says private or no-store ${marked.map((e) => e.url).join(', ')}`);
	check(!(await offlineCopy(page, '/offline'))?.includes(did), 'the stored offline page does not name the person');

	console.log('\n4. Signed out: the front page is saved');
	await page.deleteCookie({ name: cookieName('session', false), url: BONFIRE });
	await goto(page, `${BONFIRE}/welcome`);
	await settle();
	const pages = (await cacheContents(page)).filter((e) => e.cache.startsWith('dogpark-pages-')).map((e) => new URL(e.url).pathname);
	check(pages.includes('/welcome'), `saved pages: ${pages.join(', ') || '(none)'}`);

	console.log('\n5. A new look reaches the stored offline page');
	const before = await offlineCopy(page, '/theme.css');
	const newAccent = '#5b7be8';
	await sql`UPDATE communities SET accent = ${newAccent} WHERE slug = 'bonfire'`;
	await stopServer();
	await startServer();
	// The front page may be kept a minute by the browser (it is public); the restart is quicker.
	await page.setCacheEnabled(false);
	await goto(page, `${BONFIRE}/welcome`);
	await page.setCacheEnabled(true);
	const refreshed = await (async () => {
		for (let i = 0; i < 40; i++) {
			const css = (await offlineCopy(page, '/theme.css')) ?? '';
			if (css.includes('--primary') && css !== before) return css;
			await Bun.sleep(250);
		}
		return null;
	})();
	check(refreshed !== null, `the worker fetched the offline page and its colors again (look ${await offlineCopy(page, '/__dogpark-look')})`);

	console.log('\n6. Offline (server stopped)');
	await stopServer();
	check(await fetch(`${PLATFORM}/healthz`).then(() => false, () => true), 'the server is really gone');
	await page.setOfflineMode(true);
	// What tells the page itself (navigator.onLine); the worker sees the server gone.
	await cdp.send('Network.enable');
	await cdp.send('Network.overrideNetworkState' as never, { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } as never).catch(() => undefined);
	await goto(page, `${BONFIRE}/welcome`);
	const front = await page.evaluate(() => ({ title: document.title, path: location.pathname, tag: (document.body.textContent ?? '').includes('Offline: showing saved pages') }));
	check(front.path === '/welcome' && !front.title.startsWith('Offline'), `the front page shows its saved copy ("${front.title}")`);
	check(front.tag, 'with the offline tag');
	await page.screenshot({ path: resolve(SHOTS, 'offline-front-390.png') });
	await goto(page, `${BONFIRE}/never-visited-here`);
	const fallback = await page.evaluate(() => ({
		path: location.pathname,
		search: location.search,
		title: document.title,
		heading: document.querySelector('h1')?.textContent?.trim(),
		background: getComputedStyle(document.body).backgroundColor,
		icon: (document.querySelector('header img') as HTMLImageElement | null)?.naturalWidth ?? 0
	}));
	check(fallback.path === '/offline' && fallback.search.includes('from=%2Fnever-visited-here'), `an unsaved page lands on ${fallback.path}${fallback.search}`);
	check(fallback.heading === 'You’re offline' && fallback.title === 'Offline · Bonfire', `showing "${fallback.heading}", titled "${fallback.title}"`);
	check(fallback.background !== 'rgba(0, 0, 0, 0)' && fallback.icon > 0, `in Bonfire’s colors (${fallback.background}) with its icon drawn`);
	await page.screenshot({ path: resolve(SHOTS, 'offline-fallback-390.png') });
	await goto(page, `${BONFIRE}/home`);
	check((await page.evaluate(() => location.pathname)) === '/offline', '/home offline lands on /offline, not a saved copy');
} catch (err) {
	check(false, err instanceof Error ? err.message : String(err));
} finally {
	await browser?.close();
	await stopServer();
	await sql`UPDATE communities SET accent = ${bonfire.accent} WHERE slug = 'bonfire'`.catch(() => undefined);
	if (accountId) await sql`DELETE FROM accounts WHERE id = ${accountId}`;
	await sql.end({ timeout: 5 });
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
