/**
 * Checks the installable app end to end against the production build, with the Chrome already on
 * this machine. It starts `bun ./build` itself (it has to stop it to test offline for real: a
 * browser's "offline mode" does not reach the service worker's own fetches).
 *
 *   .tools/bun-1.4.5/bun run --bun build
 *   DATABASE_URL=postgres://… bun scripts/pwa-check.ts [--port 5185] [--bun .tools/bun-1.4.5/bun]
 *
 * What it checks, in order:
 *   1. /healthz is 200; the manifest parses and has the installability essentials; Chrome itself
 *      reports no installability errors for the page.
 *   2. The service worker installs, activates and controls the page; the shell is precached.
 *   3. Signed in (a throwaway member and session made in DATABASE_URL, removed afterwards), pages
 *      including /profile and /admin are browsed, and then the social pages (/home, /groups, /u/…,
 *      and the rest) and the social API: with the social space on they open, with it off they are
 *      a 404 (the run says which it found). Nothing under the service worker's own private paths
 *      (`src/service-worker/private-paths.ts`, the same list it uses) reaches Cache Storage, and
 *      nothing stored there says `private` or `no-store`.
 *   4. Signed out, / and /login are browsed and saved.
 *   5. The server is stopped and the page told it is offline. A reload of / shows the saved page; an address never visited
 *      lands on /offline?from=…; /profile and /home offline land on /offline too, never on a saved copy.
 *
 * Run it once with the social space on and once with it off (SOCIAL_ENABLED=1 / 0 in the
 * environment of this script, which the server inherits).
 */

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { createSql } from '../src/lib/server/db/client.ts';
import { createSession } from '../src/lib/server/core/sessions.ts';
import { cookieName } from '../src/lib/server/core/cookie-rules.ts';
import { isPrivatePath, PRIVATE_PATHS } from '../src/service-worker/private-paths.ts';

const ROOT = resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const flag = (name: string) => {
	const at = args.indexOf(`--${name}`);
	return at === -1 ? undefined : args[at + 1];
};
const PORT = Number(flag('port') ?? 5185);
const BUN = flag('bun') ?? (existsSync(resolve(ROOT, '.tools/bun-1.4.5/bun')) ? resolve(ROOT, '.tools/bun-1.4.5/bun') : 'bun');
const ORIGIN = `http://localhost:${PORT}`;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	console.error('DATABASE_URL is required (the server needs it, and so does the signed-in check).');
	process.exit(1);
}

let failures = 0;
const pass = (text: string) => console.log(`  ✓ ${text}`);
const failed = (text: string) => {
	failures++;
	console.log(`  ✗ ${text}`);
};
const check = (condition: unknown, text: string) => (condition ? pass(text) : failed(text));

// --- The server --------------------------------------------------------------------------------

let server: ReturnType<typeof Bun.spawn> | undefined;

async function startServer() {
	server = Bun.spawn([BUN, './build'], {
		cwd: ROOT,
		env: {
			...process.env,
			PORT: String(PORT),
			HOST: '127.0.0.1',
			ORIGIN,
			PUBLIC_URL: ORIGIN,
			APP_SECRET: process.env.APP_SECRET ?? randomBytes(32).toString('base64url'),
			BODY_SIZE_LIMIT: '6M'
		},
		stdout: 'ignore',
		stderr: 'inherit'
	});
	for (let i = 0; i < 50; i++) {
		try {
			const response = await fetch(`${ORIGIN}/healthz`);
			if (response.ok) return;
		} catch {
			// not up yet
		}
		await Bun.sleep(200);
	}
	throw new Error(`The production server did not answer on ${ORIGIN}/healthz.`);
}

async function stopServer() {
	server?.kill('SIGTERM');
	await server?.exited;
	server = undefined;
}

// --- Helpers in the page -----------------------------------------------------------------------

interface CachedEntry {
	cache: string;
	url: string;
	cacheControl: string | null;
}

async function cacheContents(page: Page): Promise<CachedEntry[]> {
	return page.evaluate(async () => {
		const out: Array<{ cache: string; url: string; cacheControl: string | null }> = [];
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

async function goto(page: Page, path: string) {
	return page.goto(`${ORIGIN}${path}`, { waitUntil: 'networkidle0', timeout: 20_000 });
}

/** Lets the worker's waitUntil(store…) calls finish. */
const settle = () => Bun.sleep(600);

const isPrivate = (url: string) => isPrivatePath(new URL(url).pathname);

/** Social pages a member opens, one of each kind (the space's own routes, `src/routes/(social)`). */
const SOCIAL_PAGES = ['/home', '/groups', '/events', '/chats', '/inbox', '/notifications', '/settings', '/onboarding', '/u/pwa-check.test', '/g/nothing.test'];
/** What those pages ask the social API for, and two of its other prefixes. */
const SOCIAL_API = ['/api/me', '/api/groups/search?q=a', '/media/nothing', '/map/tiles/1/0/0.png'];

// --- Run -----------------------------------------------------------------------------------------

const sql = createSql(DATABASE_URL, { max: 1 });
let accountId: string | undefined;
let browser: Browser | undefined;

try {
	await startServer();
	console.log(`Production build on ${ORIGIN} (${BUN})`);

	console.log('\n1. Health and manifest');
	check((await fetch(`${ORIGIN}/healthz`)).status === 200, '/healthz answers 200');
	const manifestResponse = await fetch(`${ORIGIN}/manifest.webmanifest`);
	const manifest = (await manifestResponse.json()) as Record<string, unknown> & {
		icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
	};
	check(manifestResponse.ok, `manifest served (${manifestResponse.headers.get('content-type')})`);
	check(manifest.name && manifest.short_name, `name "${manifest.name}", short_name "${manifest.short_name}"`);
	check(manifest.start_url === '/' && manifest.scope === '/' && manifest.id === '/', 'id, start_url and scope are /');
	check(manifest.display === 'standalone', 'display: standalone');
	const icons = manifest.icons ?? [];
	for (const size of ['192x192', '512x512']) {
		check(icons.some((i) => i.sizes === size && (i.purpose ?? 'any').includes('any')), `an "any" icon at ${size}`);
		check(icons.some((i) => i.sizes === size && i.purpose?.includes('maskable')), `a maskable icon at ${size}`);
	}
	for (const icon of icons) {
		const response = await fetch(`${ORIGIN}${icon.src}`);
		const bytes = new Uint8Array(await response.arrayBuffer());
		const width = new DataView(bytes.buffer).getUint32(16);
		const height = new DataView(bytes.buffer).getUint32(20);
		check(response.ok && `${width}x${height}` === icon.sizes, `${icon.src} is a ${width}x${height} PNG`);
	}
	for (const path of ['/favicon.png', '/favicon.ico', '/icons/apple-touch-icon.png']) {
		check((await fetch(`${ORIGIN}${path}`)).ok, `${path} served`);
	}

	const executablePath = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	browser = await puppeteer.launch({ executablePath, headless: true, args: ['--hide-scrollbars'] });
	const page = await browser.newPage();
	await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
	page.on('pageerror', (err) => console.log(`    page error: ${err instanceof Error ? err.message : String(err)}`));

	console.log('\n2. Service worker');
	await goto(page, '/');
	const sw = await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;
		return { state: registration.active?.state, scope: registration.scope };
	});
	check(sw.state === 'activated', `active worker is ${sw.state} (scope ${sw.scope})`);
	await page.reload({ waitUntil: 'networkidle0' });
	check(await page.evaluate(() => navigator.serviceWorker.controller !== null), 'the page is controlled by it after a reload');
	const cdp = await page.createCDPSession();
	const installability = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: Array<{ errorId: string }> };
	check(
		installability.installabilityErrors.length === 0,
		`Chrome reports no installability errors${installability.installabilityErrors.length ? `: ${installability.installabilityErrors.map((e) => e.errorId).join(', ')}` : ''}`
	);
	const shell = (await cacheContents(page)).filter((e) => e.cache.startsWith('dogpark-shell-'));
	check(shell.some((e) => e.url.endsWith('/offline')), `the shell holds /offline (${shell.length} files precached)`);

	console.log('\n3. Signed in: nothing private is stored');
	// Start from no saved pages, so whatever is saved below was saved while signed in.
	await page.evaluate(async () => {
		for (const name of await caches.keys()) if (name.startsWith('dogpark-pages-')) await caches.delete(name);
	});
	const did = `did:plc:pwacheck${randomBytes(6).toString('hex')}`;
	const [account] = await sql<{ id: string; did: string; isSuspended: boolean }[]>`
		INSERT INTO accounts (did, name, is_site_admin) VALUES (${did}, 'PWA check', true)
		RETURNING id, did, is_suspended
	`;
	accountId = account!.id;
	const { token } = await createSession(sql, account!, { host: new URL(ORIGIN).hostname, userAgent: null });
	await page.setCookie({ name: cookieName('session', false), value: token, url: ORIGIN, httpOnly: true, sameSite: 'Lax' });
	const signedInPaths = ['/', '/account', '/admin', '/admin/accounts'];
	for (const path of signedInPaths) {
		const response = await goto(page, path);
		console.log(`    ${path} → ${response?.status()} cache-control: ${response?.headers()['cache-control'] ?? '(none)'}`);
	}

	// Whether the social space is on, as the server says it: its API answers 404 only when it is off.
	const socialOn = (await fetch(`${ORIGIN}/api/me`)).status !== 404;
	console.log(`    the social space is ${socialOn ? 'on' : 'off'}`);
	for (const path of SOCIAL_PAGES) {
		const response = await goto(page, path);
		const status = response?.status();
		console.log(`    ${path} → ${status} cache-control: ${response?.headers()['cache-control'] ?? '(none)'}`);
		check(socialOn ? status === 200 : status === 404, `${path} is ${socialOn ? 'open' : 'a 404'} (${status})`);
	}
	// Asked from the page, so they go through the service worker as the social client's requests do.
	const apiAnswers = await page.evaluate(
		(paths: string[]) => Promise.all(paths.map((p) => fetch(p).then((r) => `${p} → ${r.status} ${r.headers.get('cache-control') ?? '(none)'}`, () => `${p} → failed`))),
		SOCIAL_API
	);
	for (const line of apiAnswers) console.log(`    ${line}`);

	await settle();
	const afterSignedIn = await cacheContents(page);
	const privateStored = afterSignedIn.filter((e) => isPrivate(e.url));
	check(privateStored.length === 0, `no response under ${PRIVATE_PATHS.join(', ')} in Cache Storage${privateStored.length ? `: ${privateStored.map((e) => e.url).join(', ')}` : ''}`);
	const markedPrivate = afterSignedIn.filter((e) => /private|no-store/i.test(e.cacheControl ?? ''));
	check(markedPrivate.length === 0, `nothing stored says private or no-store${markedPrivate.length ? `: ${markedPrivate.map((e) => e.url).join(', ')}` : ''}`);
	const signedInPages = afterSignedIn.filter((e) => e.cache.startsWith('dogpark-pages-'));
	check(signedInPages.length === 0, `no page saved while signed in${signedInPages.length ? `: ${signedInPages.map((e) => e.url).join(', ')}` : ''}`);

	console.log('\n4. Signed out: public pages are saved');
	await page.deleteCookie({ name: cookieName('session', false), url: ORIGIN });
	for (const path of ['/', '/login']) await goto(page, path);
	await settle();
	const pages = (await cacheContents(page)).filter((e) => e.cache.startsWith('dogpark-pages-')).map((e) => new URL(e.url).pathname);
	check(pages.includes('/') && pages.includes('/login'), `saved pages: ${pages.join(', ') || '(none)'}`);

	console.log('\n5. Offline (server stopped)');
	await stopServer();
	check(await fetch(`${ORIGIN}/healthz`).then(() => false, () => true), 'the server is really gone');
	// The server being gone is what the worker sees; this is what tells the page (navigator.onLine).
	await page.setOfflineMode(true);
	await cdp.send('Network.enable');
	await cdp
		.send('Network.overrideNetworkState' as never, { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } as never)
		.catch(() => console.log('    (this Chrome cannot override navigator.onLine)'));
	await goto(page, '/');
	const home = await page.evaluate(() => ({ title: document.title, offlineTag: (document.body.textContent ?? '').includes('Offline · showing saved pages'), path: location.pathname, onLine: navigator.onLine }));
	console.log(`    navigator.onLine = ${home.onLine}`);
	check(home.path === '/' && !home.title.startsWith('Offline'), `reload of / shows the saved page ("${home.title}")`);
	check(home.offlineTag, 'the offline tag shows under the nav');
	await page.screenshot({ path: resolve(ROOT, '.data/shots/f/offline-home-390.png') });

	await goto(page, '/never-visited-here');
	const fallback = await page.evaluate(() => ({ path: location.pathname, search: location.search, heading: document.querySelector('h1')?.textContent?.trim() }));
	check(fallback.path === '/offline' && fallback.search.includes('from=%2Fnever-visited-here'), `an unsaved page lands on ${fallback.path}${fallback.search}`);
	check(fallback.heading === "You're offline", `and shows "${fallback.heading}"`);
	await page.screenshot({ path: resolve(ROOT, '.data/shots/f/offline-fallback-390.png') });

	for (const path of ['/profile', '/home']) {
		await goto(page, path);
		const landed = await page.evaluate(() => location.pathname);
		check(landed === '/offline', `${path} offline lands on ${landed}, not a saved copy`);
	}
} catch (err) {
	failed(err instanceof Error ? err.message : String(err));
} finally {
	await browser?.close();
	await stopServer();
	if (accountId) await sql`DELETE FROM accounts WHERE id = ${accountId}`; // sessions go with it (cascade)
	await sql.end({ timeout: 5 });
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
