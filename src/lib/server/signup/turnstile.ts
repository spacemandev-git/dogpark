/**
 * Cloudflare Turnstile's server-side check for the sign-up form (CLAUDE.md, "Signing in"). It
 * fails closed: anything but a clear yes from siteverify, for our action on our host, is a no.
 *
 * Cloudflare's test keys answer `hostname: "example.com"` and no `action`, so for exactly those
 * secrets those two checks are relaxed; `src/env.ts` refuses a production server that has them.
 */

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_ACTION = 'signup';
export const MAX_TOKEN_LENGTH = 2048;

/** Cloudflare's published dummy keys (turnstile/troubleshooting/testing). */
export const TEST_SITE_KEYS: ReadonlySet<string> = new Set([
	'1x00000000000000000000AA',
	'2x00000000000000000000AB',
	'1x00000000000000000000BB',
	'2x00000000000000000000BB',
	'3x00000000000000000000FF'
]);
export const TEST_SECRET_KEYS: ReadonlySet<string> = new Set([
	'1x0000000000000000000000000000000AA',
	'2x0000000000000000000000000000000AA',
	'3x0000000000000000000000000000000AA'
]);
const TEST_HOSTNAME = 'example.com';

export type TurnstileRefusal = 'bad-token' | 'unreachable' | 'failed' | 'wrong-action' | 'wrong-host';

export async function verifyTurnstile(input: {
	secret: string;
	token: unknown;
	remoteIp: string | null;
	/** The platform's host, without a port: what Cloudflare reports the widget ran on. */
	hostname: string;
	fetch?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; reason: TurnstileRefusal }> {
	const { token } = input;
	if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'bad-token' };

	let result: { success?: unknown; action?: unknown; hostname?: unknown };
	try {
		const body = new URLSearchParams({ secret: input.secret, response: token });
		if (input.remoteIp) body.set('remoteip', input.remoteIp);
		const res = await (input.fetch ?? fetch)(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
		if (!res.ok) return { ok: false, reason: 'unreachable' };
		result = (await res.json()) as typeof result;
	} catch {
		return { ok: false, reason: 'unreachable' };
	}

	if (result?.success !== true) return { ok: false, reason: 'failed' };
	const testing = TEST_SECRET_KEYS.has(input.secret);
	if (!(testing && result.action === undefined) && result.action !== TURNSTILE_ACTION) return { ok: false, reason: 'wrong-action' };
	if (!(testing && result.hostname === TEST_HOSTNAME) && result.hostname !== input.hostname) return { ok: false, reason: 'wrong-host' };
	return { ok: true };
}
