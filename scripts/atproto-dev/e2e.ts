/**
 * End-to-end check of sign-up and sign-in against a real PDS: the local network (start.sh), the
 * app's dev server behind the network's https front (app-dev.sh), and the system Chrome driving
 * the real pages, the PDS's own sign-in and consent screens included. Nothing is mocked.
 *
 * The network's app.env has no Turnstile keys, so /signup runs as a self-hosted install does: the
 * person brings an invite code (minted here with the PDS admin password). The Turnstile path is
 * covered by src/lib/server/signup/code.test.ts; it is not run here because it calls Cloudflare.
 * Community hand-off needs a second host on the front, so it is covered by the unit tests and by
 * /dev/login in a browser instead.
 *
 *   ./scripts/atproto-dev/start.sh
 *   DATABASE_URL=… ./scripts/atproto-dev/app-dev.sh            (another terminal)
 *   DATABASE_URL=… bun scripts/atproto-dev/e2e.ts
 *
 * DATABASE_URL must be the dev server's database: the script reads what sign-in did there. Every account and email it makes is new (random suffix), so it can run again.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { createSql } from '../../src/lib/server/db/client.ts';

const here = dirname(fileURLToPath(import.meta.url));
const net = JSON.parse(readFileSync(join(here, '.data/network.json'), 'utf8')) as {
	pds: string;
	issuer: string;
	appPublicUrl: string;
	appHost: string;
	mail: string;
};
const APP = net.appPublicUrl;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('Set DATABASE_URL to the dev server’s database.');
const sql = createSql(DATABASE_URL, { max: 2 });

const suffix = Math.random().toString(36).slice(2, 8);
const PASSWORD = `e2e-password-${suffix}`;
const EMAIL = `e2e-${suffix}@dogpark.test`;
const NAME = `e2e${suffix}`;
const HANDLE = `${NAME}.test`;
const ADMIN_PASSWORD =
	process.env.PDS_ADMIN_PASSWORD ?? readFileSync(join(here, '.data/app.env'), 'utf8').match(/^PDS_ADMIN_PASSWORD=(.*)$/m)?.[1] ?? '';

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

async function xrpc(nsid: string, body: unknown, admin = false) {
	const res = await fetch(`${net.pds}/xrpc/${nsid}`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			...(admin ? { authorization: `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString('base64')}` } : {})
		},
		body: JSON.stringify(body)
	});
	const json = (await res.json()) as Record<string, unknown>;
	if (!res.ok) throw new Error(`${nsid}: ${res.status} ${JSON.stringify(json)}`);
	return json;
}

async function clickButton(page: Page, label: RegExp) {
	const buttons = await page.$$('button');
	for (const button of buttons) {
		const text = await button.evaluate((el) => (el.textContent ?? '').trim());
		const visible = await button.isVisible();
		if (visible && label.test(text)) {
			await button.click();
			return text;
		}
	}
	throw new Error(`No button matching ${label} on ${page.url()}`);
}

/**
 * On the PDS: enter the password, then accept the consent screen, until the browser is back on the
 * app (or `done` says to stop).
 */
async function signInAtPds(page: Page, done = () => page.url().startsWith(APP)) {
	await page.waitForSelector('input[type="password"]', { visible: true, timeout: 15_000 });
	await page.type('input[type="password"]', PASSWORD);
	await clickButton(page, /^(sign in|next|continue)$/i);
	const deadline = Date.now() + 30_000;
	while (!done()) {
		if (Date.now() > deadline) throw new Error(`Stuck at ${page.url()}`);
		try {
			await clickButton(page, /^(accept|authorize|allow)$/i);
			await page.waitForNavigation({ waitUntil: 'networkidle0', timeout: 15_000 }).catch(() => {});
		} catch {
			await new Promise((r) => setTimeout(r, 300));
		}
	}
	await page.waitForNetworkIdle({ idleTime: 300, timeout: 15_000 }).catch(() => {});
}

/** Starts a sign-in on /login and returns once the browser is at the PDS. */
async function startSignIn(page: Page, returnTo: string) {
	await page.goto(`${APP}/login?returnTo=${encodeURIComponent(returnTo)}`, { waitUntil: 'networkidle0' });
	await page.type('input[name="handle"]', HANDLE);
	await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('form[action="?/signin"] button')]);
}

/** Submits a POST form to `action` from inside the page, as the site's own buttons do. */
async function postForm(page: Page, action: string) {
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'networkidle0' }),
		page.evaluate((target) => {
			const form = document.createElement('form');
			form.method = 'POST';
			form.action = target;
			document.body.append(form);
			form.submit();
		}, action)
	]);
}

const accountByDid = async (did: string) =>
	(await sql<{ id: string; did: string; handle: string; email: string; emailVerified: boolean; issuer: string }[]>`
		SELECT id, did, handle, email, email_verified, issuer FROM accounts WHERE did = ${did}
	`)[0];

let browser: Browser | undefined;
try {
	// ── the client as the PDS sees it ──────────────────────────────────────────────────────────
	const insecure = { tls: { rejectUnauthorized: false } } as RequestInit;
	const viaFront = (path: string) =>
		fetch(`https://127.0.0.1:${new URL(APP).port}${path}`, { headers: { host: new URL(APP).host }, ...insecure });
	const metadata = (await (await viaFront('/oauth/client-metadata.json')).json()) as Record<string, unknown>;
	check(metadata.client_id === `${APP}/oauth/client-metadata.json` && metadata.token_endpoint_auth_method === 'private_key_jwt', 'client metadata is a confidential client', metadata);
	const jwks = await (await viaFront('/oauth/jwks.json')).text();
	check(jwks.includes('"kid"') && !jwks.includes('"d"'), 'JWKS publishes the public key only');

	browser = await puppeteer.launch({
		executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		headless: true,
		acceptInsecureCerts: true,
		args: [`--host-resolver-rules=MAP ${net.appHost} 127.0.0.1`]
	});

	// ── /signup: the browser makes the account at the PDS; our server never sees the password ──────
	let DID = '';
	{
		const { code } = (await xrpc('com.atproto.server.createInviteCode', { useCount: 1 }, true)) as { code: string };
		const context = await browser.createBrowserContext();
		const page = await context.newPage();
		const toOurServer: string[] = [];
		page.on('request', (request) => {
			if (request.url().startsWith(APP) && (request.postData() ?? '').includes(PASSWORD)) toOurServer.push(request.url());
		});
		await page.goto(`${APP}/signup`, { waitUntil: 'networkidle0' });
		const inputs = await page.$$('form input:not([type="hidden"])');
		check(inputs.length === 4, 'without Turnstile keys the form asks for an invite code', inputs.length);
		await inputs[0]!.type(NAME);
		await inputs[1]!.type(EMAIL);
		await inputs[2]!.type(PASSWORD);
		await inputs[3]!.type(code);
		await clickButton(page, /^create account$/i);
		await page.waitForSelector('form[action="/login?/signin"]', { timeout: 15_000 });
		check(toOurServer.length === 0, 'the password was sent to no URL of ours', toOurServer);
		const resolved = (await (await fetch(`${net.pds}/xrpc/com.atproto.identity.resolveHandle?handle=${HANDLE}`)).json()) as { did?: string };
		DID = resolved.did ?? '';
		check(DID.startsWith('did:plc:'), `the PDS made ${HANDLE}`, resolved);
		await context.close();
	}

	// ── login CSRF: someone else's callback link signs nobody in ──────────────────────────────────
	// The attacker signs in with their own account but keeps the callback link instead of
	// following it, and gets the victim's browser to open it.
	{
		const attacker = await browser.createBrowserContext();
		const victim = await browser.createBrowserContext();
		const a = await attacker.newPage();
		let stolen: string | null = null;
		// The app's service worker would fetch the callback itself, out of the interceptor's sight.
		await a.setBypassServiceWorker(true);
		await a.setRequestInterception(true);
		a.on('request', (request) => {
			if (request.url().startsWith(`${APP}/auth/callback`)) {
				stolen = request.url();
				void request.abort();
			} else void request.continue();
		});
		await startSignIn(a, '/account');
		check(a.url().startsWith(net.pds), 'sign-in goes to the PDS', a.url());
		await signInAtPds(a, () => stolen !== null);
		const b = await victim.newPage();
		await b.goto(stolen!, { waitUntil: 'networkidle0' });
		check(new URL(b.url()).searchParams.get('error') === 'other-browser', 'a callback opened in another browser is refused', b.url());
		check(!(await accountByDid(DID)), 'and no account row was made');
		const [stored] = await sql`SELECT 1 FROM oauth_sessions WHERE did = ${DID}`;
		check(!stored, 'and no tokens were exchanged or stored');
		// The state is gone now, so even the attacker's own browser cannot use the link any more.
		a.removeAllListeners('request');
		await a.setRequestInterception(false);
		await a.goto(stolen!, { waitUntil: 'networkidle0' });
		check(new URL(a.url()).searchParams.get('error') === 'expired', 'and the link is spent', a.url());
		await attacker.close();
		await victim.close();
	}

	// ── the real sign-in, as /signup ends: "Sign in with your new password" ───────────────────────
	const context = await browser.createBrowserContext();
	const page = await context.newPage();
	await page.goto(`${APP}/login`, { waitUntil: 'networkidle0' });
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'networkidle0' }),
		page.evaluate((handle) => {
			const form = document.createElement('form');
			form.method = 'POST';
			form.action = '/login?/signin';
			for (const [k, v] of Object.entries({ handle, new: '1', returnTo: '/account' })) {
				const input = document.createElement('input');
				input.type = 'hidden';
				input.name = k;
				input.value = v;
				form.append(input);
			}
			document.body.append(form);
			form.submit();
		}, HANDLE)
	]);
	check(page.url().startsWith(net.pds), 'sign-in goes to the PDS', page.url());
	const hinted = await page.evaluate((handle) => document.body.innerText.includes(handle) || Array.from(document.querySelectorAll('input')).some((i) => i.value === handle), HANDLE);
	check(hinted, 'with the new handle already filled in (login_hint)');
	await signInAtPds(page);
	check(new URL(page.url()).pathname === '/auth/verify-email', 'a new account is offered to confirm its email', page.url());

	const account = await accountByDid(DID);
	check(account?.handle === HANDLE, 'an account row with the verified handle', account?.handle);
	check(account?.issuer === net.issuer, 'with the issuer the tokens came from', account?.issuer);
	check(account?.email === EMAIL && account?.emailVerified === false, 'email read through getSession, not verified', account);
	const [session] = await sql<{ host: string }[]>`SELECT host FROM sessions WHERE account_id = ${account?.id ?? null}`;
	check(session?.host === new URL(APP).hostname, 'a session exists, recorded for this host', session);
	const [oauthRow] = await sql<{ value: string }[]>`SELECT value FROM oauth_sessions WHERE did = ${DID}`;
	check(oauthRow?.value.startsWith('v1.') && !oauthRow.value.includes('eyJ'), 'the OAuth session is stored sealed');

	// ── confirm the email on our PDS, from the app ─────────────────────────────────────────────────
	await clickButton(page, /email me a code/i);
	await page.waitForSelector('[role="status"]', { timeout: 15_000 });
	const mail = (await (await fetch(`${net.mail}?to=${encodeURIComponent(EMAIL)}`)).json()) as { token?: string };
	check(typeof mail.token === 'string', 'the PDS sent a confirmation code');
	await page.type('input[name="code"]', mail.token ?? '');
	await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), clickButton(page, /^confirm$/i)]);
	check(new URL(page.url()).pathname === '/account', 'confirming goes on to returnTo', page.url());
	check((await accountByDid(DID))?.emailVerified === true, 'and the account’s email is now confirmed');

	// ── signing out of the last session revokes the OAuth session ──────────────────────────────────
	await postForm(page, '/logout');
	const [left] = await sql`SELECT 1 FROM oauth_sessions WHERE did = ${DID}`;
	check(!left, 'signing out of the last session forgets the OAuth session');
	const [sessionsLeft] = await sql`SELECT 1 FROM sessions WHERE account_id = ${account!.id}`;
	check(!sessionsLeft, 'and the app session');

} catch (err) {
	failed += 1;
	console.log(`not ok - ${err instanceof Error ? err.message : String(err)}`);
} finally {
	await browser?.close();
	await sql.end({ timeout: 2 });
}

console.log(failed ? `\n${failed} failed of ${step}` : `\nall ${step} passed`);
process.exit(failed ? 1 : 0);
