/**
 * What `/signup/code` does: given a name and a passed Turnstile check, one single-use invite code
 * for our PDS. The browser then makes the account at the PDS itself, so the password never comes
 * here; a body that carries one is refused outright rather than ignored.
 *
 * Order matters: the body, the country, the agreement to the terms and the name are checked, and
 * the name looked up, before the Turnstile token is spent, and the token before a code is minted.
 * Nothing here touches SvelteKit.
 */

import { addressKey } from '../address.ts';
import type { PdsAdmin } from '../atproto/pds-admin.ts';
import { verifyTurnstile, type TurnstileRefusal } from './turnstile.ts';

/** The first label of a handle under the shared handle domain, as the reference PDS allows it. */
const NAME = /^[a-z0-9](?:[a-z0-9-]{1,16}[a-z0-9])$/;

export function validName(name: string): boolean {
	return NAME.test(name);
}

export type CodeRefusal =
	| 'bad-request'
	| 'password'
	| 'needs-approval'
	| 'terms'
	| 'invalid-name'
	| 'name-taken'
	| 'too-many'
	| 'full-today'
	| 'pds-unreachable'
	| TurnstileRefusal;

export interface CodeDeps {
	pdsUrl: string;
	/** With its leading dot: `.pack.dogpark.space`. */
	handleDomain: string;
	turnstileSecret: string;
	platformHost: string;
	/** The terms the person must have agreed to, or null where there are none. */
	terms: string | null;
	pdsAdmin: Pick<PdsAdmin, 'createInviteCode'>;
	/** Whether this address has to ask for an account instead (`requests.ts`). */
	needsApproval(address: string | null): boolean;
	/** Tries, per address. */
	limiter: RateLimiter;
	/**
	 * Codes handed out in a day, per address and in all. Turnstile keeps scripts out, but people can be
	 * paid to pass it: this is what bounds how many accounts that buys.
	 */
	daily: { perAddress: RateLimiter; total: RateLimiter };
	fetch?: typeof fetch;
}

/** Reads the body: a JSON object of `name`, `token` and, where there are terms, `terms`: strings, and nothing else. */
export function parseCodeRequest(text: string): { name: string; token: string; terms: string | null } | { refused: 'bad-request' | 'password' } {
	if (text.length > 4096) return { refused: 'bad-request' };
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return { refused: 'bad-request' };
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) return { refused: 'bad-request' };
	const keys = Object.keys(body);
	if (keys.some((k) => /pass/i.test(k))) return { refused: 'password' };
	const { name, token, terms = null } = body as Record<string, unknown>;
	if (keys.some((k) => k !== 'name' && k !== 'token' && k !== 'terms') || typeof name !== 'string' || typeof token !== 'string' || (terms !== null && typeof terms !== 'string')) {
		return { refused: 'bad-request' };
	}
	return { name: name.trim().toLowerCase(), token, terms };
}

/** Whether the handle already points at an account on our PDS. Unreachable is thrown. */
async function handleTaken(deps: CodeDeps, handle: string): Promise<boolean> {
	const url = new URL('/xrpc/com.atproto.identity.resolveHandle', deps.pdsUrl);
	url.searchParams.set('handle', handle);
	const res = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(10_000) });
	if (res.ok) return true;
	// The PDS answers 400 "Unable to resolve handle" for a free one.
	if (res.status === 400) return false;
	throw new Error(`resolveHandle answered ${res.status}`);
}

export async function mintSignupCode(
	deps: CodeDeps,
	bodyText: string,
	remoteIp: string | null
): Promise<{ ok: true; code: string; handle: string } | { ok: false; reason: CodeRefusal }> {
	const parsed = parseCodeRequest(bodyText);
	if ('refused' in parsed) return { ok: false, reason: parsed.refused };
	const from = addressKey(remoteIp) ?? 'unknown';
	if (!deps.limiter.take(from)) return { ok: false, reason: 'too-many' };
	if (deps.needsApproval(remoteIp)) return { ok: false, reason: 'needs-approval' };
	if (deps.terms !== null && parsed.terms !== deps.terms) return { ok: false, reason: 'terms' };
	if (!validName(parsed.name)) return { ok: false, reason: 'invalid-name' };
	const handle = `${parsed.name}${deps.handleDomain}`;

	try {
		if (await handleTaken(deps, handle)) return { ok: false, reason: 'name-taken' };
	} catch {
		return { ok: false, reason: 'pds-unreachable' };
	}

	const check = await verifyTurnstile({
		secret: deps.turnstileSecret,
		token: parsed.token,
		remoteIp,
		hostname: deps.platformHost,
		...(deps.fetch ? { fetch: deps.fetch } : {})
	});
	if (!check.ok) return { ok: false, reason: check.reason };
	// The address first, so that one that is past its own share cannot use up everyone's.
	if (!deps.daily.perAddress.take(from) || !deps.daily.total.take('all')) return { ok: false, reason: 'full-today' };

	try {
		return { ok: true, code: await deps.pdsAdmin.createInviteCode(1), handle };
	} catch {
		return { ok: false, reason: 'pds-unreachable' };
	}
}

/** A fixed window per key: at most `max` tries each `windowMs`. One process (CLAUDE.md). */
export interface RateLimiter {
	take(key: string): boolean;
}

export function createRateLimiter(options: { max: number; windowMs: number; now?: () => number }): RateLimiter {
	const windows = new Map<string, { start: number; count: number }>();
	return {
		take(key) {
			const now = options.now?.() ?? Date.now();
			if (windows.size > 10_000) {
				for (const [k, w] of windows) if (now - w.start >= options.windowMs) windows.delete(k);
			}
			const w = windows.get(key);
			if (!w || now - w.start >= options.windowMs) {
				windows.set(key, { start: now, count: 1 });
				return true;
			}
			w.count++;
			return w.count <= options.max;
		}
	};
}
