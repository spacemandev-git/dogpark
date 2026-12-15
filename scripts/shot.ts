/**
 * Takes a screenshot of a page on a local dev server, with the Chrome already on this machine.
 * For looking at your own work at phone and desktop widths.
 *
 *   bun scripts/shot.ts <url> <out.png> [--width 390] [--height 844] [--full] [--login <email>] [--wait <ms>] [--dark]
 *
 *   --full           the whole page, not just the first screen
 *   --login <email>  sign in through /dev/login (DEV_AUTH=1) as that email first
 *   --wait <ms>      wait this long after load (for animations or fonts), default 400
 *
 *   --dark           the system set to dark mode
 *
 * Mobile is --width 390 --height 844; desktop is --width 1440 --height 900.
 */

import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const flag = (name: string) => {
	const at = args.indexOf(`--${name}`);
	return at === -1 ? undefined : args[at + 1];
};
const BARE = new Set(['--full', '--dark']);
const positional = args.filter((arg, i) => !arg.startsWith('--') && !(args[i - 1]?.startsWith('--') && !BARE.has(args[i - 1])));
const [url, out] = positional;
if (!url || !out) {
	console.error('usage: bun scripts/shot.ts <url> <out.png> [--width n] [--height n] [--full] [--login email] [--wait ms]');
	process.exit(1);
}

const width = Number(flag('width') ?? 1440);
const height = Number(flag('height') ?? 900);
const login = flag('login');
const wait = Number(flag('wait') ?? 400);

const executablePath =
	process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--hide-scrollbars'] });
try {
	const page = await browser.newPage();
	await page.setViewport({ width, height, deviceScaleFactor: width <= 480 ? 2 : 1, isMobile: width <= 480, hasTouch: width <= 480 });
	if (args.includes('--dark')) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
	page.on('pageerror', (err) => console.error('page error:', err instanceof Error ? err.message : err));
	page.on('console', (message) => {
		if (message.type() === 'error') console.error('console error:', message.text());
	});

	if (login) {
		const origin = new URL(url).origin;
		await page.goto(`${origin}/dev/login`, { waitUntil: 'networkidle2' });
		await page.type('input[name="email"]', login);
		await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }), page.click('button[type="submit"]')]);
	}

	const response = await page.goto(url, { waitUntil: 'networkidle2' });
	await new Promise((resolve) => setTimeout(resolve, wait));
	await page.screenshot({ path: out as `${string}.png`, fullPage: args.includes('--full') });
	console.log(`${response?.status()} ${url} -> ${out} (${width}x${height}${args.includes('--full') ? ', full page' : ''})`);
} finally {
	await browser.close();
}
