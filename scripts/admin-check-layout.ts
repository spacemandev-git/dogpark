/**
 * Checks the admin pages on a phone-sized screen: no sideways scroll, and no link, button, field
 * or disclosure smaller than 44px tall (inline text links inside a sentence are skipped).
 * Signs in through /dev/login, so it runs against a dev server started with DEV_AUTH=1.
 *
 *   bun scripts/admin-check-layout.ts http://localhost:5184 [--width 360] [--email dev@dogpark.space] [extra paths…]
 */

import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = args.indexOf(`--${name}`);
	return at === -1 ? fallback : args[at + 1];
};
const positional = args.filter((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
const [base, ...extra] = positional;
if (!base) {
	console.error('usage: bun scripts/admin-check-layout.ts <base url> [--width 360] [--email e] [paths…]');
	process.exit(1);
}
const width = Number(flag('width', '360'));
const email = flag('email', 'dev@dogpark.space');
const paths = ['/admin', '/admin/members', '/admin/members?origin=claimed&admin=yes', '/admin/audit', ...extra];

const browser = await puppeteer.launch({
	executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	headless: true
});
let problems = 0;
try {
	const page = await browser.newPage();
	await page.setViewport({ width, height: 800, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
	await page.goto(`${base}/dev/login`, { waitUntil: 'networkidle0' });
	await page.type('input[name=email]', email);
	for (const name of ['confirmed', 'trusted']) {
		const box = await page.$(`input[name=${name}]`);
		if (box && !(await box.evaluate((el) => (el as HTMLInputElement).checked))) await box.click();
	}
	await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type=submit]')]);

	// The first member on the list, so its detail page is checked too.
	await page.goto(`${base}/admin/members`, { waitUntil: 'networkidle0' });
	const first = await page.$eval('td a[href^="/admin/members/"]', (a) => a.getAttribute('href')).catch(() => null);
	if (first) paths.push(first);

	for (const path of paths) {
		await page.goto(`${base}${path}`, { waitUntil: 'networkidle0' });
		// Open every disclosure so the forms inside are measured as well.
		await page.$$eval('details', (all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
		const result = await page.evaluate(() => {
			const doc = document.documentElement;
			const overflow = doc.scrollWidth - doc.clientWidth;
			const main = document.querySelector('main') ?? document.body;
			const small: string[] = [];
			for (const el of main.querySelectorAll<HTMLElement>('a, button, input, select, textarea, summary')) {
				const rect = el.getBoundingClientRect();
				if (rect.width === 0 || rect.height === 0) continue;
				if (el instanceof HTMLInputElement && (el.type === 'hidden' || el.type === 'checkbox' || el.type === 'radio')) continue;
				// A link inside running text is fine at text size (WCAG 2.5.8 exempts inline targets).
				const inline = el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li, td, dd, span.cf-help');
				if (inline) continue;
				// Visually hidden (the table header a stacked table hides on a phone).
				if (el.closest('.sr-only, thead') && (el.closest('thead')?.getBoundingClientRect().width ?? 2) <= 1) continue;
				if (rect.height < 44) small.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" ${Math.round(rect.height)}px`);
			}
			return { overflow, small };
		});
		const ok = result.overflow <= 0 && result.small.length === 0;
		if (!ok) problems++;
		console.log(`${ok ? 'ok  ' : 'FAIL'} ${path} (sideways overflow ${result.overflow}px)`);
		for (const line of result.small.slice(0, 15)) console.log(`     small target: ${line}`);
	}
} finally {
	await browser.close();
}
process.exit(problems ? 1 : 0);
