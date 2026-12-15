/**
 * What a person may type into the sign-in box, checked before it goes anywhere near a resolver:
 * an atproto handle (`alice.dogpark.space`, `@alice.bsky.social`) or a DID. Anything else is refused
 * here, so a URL, a path or a 10 kB string never reaches DNS or the network.
 */

import * as v from 'valibot';

const HANDLE_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DID_PLC = /^did:plc:[a-z2-7]{24}$/;
const DID_WEB = /^did:web:[a-z0-9.-]+(?:%3a\d{1,5})?$/;

/** TLDs the atproto handle syntax refuses: they cannot belong to anyone on the internet. */
const DISALLOWED_TLDS = new Set(['local', 'arpa', 'invalid', 'localhost', 'internal', 'example', 'alt', 'onion']);

export function isHandle(value: string, allowTestTld = false): boolean {
	if (value.length < 3 || value.length > 253) return false;
	const labels = value.split('.');
	if (labels.length < 2) return false;
	if (!labels.every((label) => HANDLE_LABEL.test(label))) return false;
	const tld = labels[labels.length - 1];
	if (/^[0-9]/.test(tld)) return false;
	if (DISALLOWED_TLDS.has(tld)) return false;
	if (tld === 'test' && !allowTestTld) return false;
	return true;
}

export function isDid(value: string): boolean {
	return value.length <= 253 && (DID_PLC.test(value) || DID_WEB.test(value));
}

export type Identifier = { kind: 'handle' | 'did'; value: string };

/**
 * The identifier in `raw`, normalised, or null. `allowTestTld` lets `.test` handles through,
 * which only the local development network hands out.
 */
export function parseIdentifier(raw: unknown, allowTestTld = false): Identifier | null {
	const parsed = v.safeParse(v.pipe(v.string(), v.maxLength(260)), raw);
	if (!parsed.success) return null;
	const value = parsed.output.trim().replace(/^@/, '').toLowerCase();
	if (value.startsWith('did:')) return isDid(value) ? { kind: 'did', value } : null;
	return isHandle(value, allowTestTld) ? { kind: 'handle', value } : null;
}

/** An email confirmation code as the PDS sends it (`XXXXX-XXXXX`), allowing for stray spaces. */
export function parseEmailCode(raw: unknown): string | null {
	const parsed = v.safeParse(v.pipe(v.string(), v.maxLength(64)), raw);
	if (!parsed.success) return null;
	let code = parsed.output.trim().replace(/\s+/g, '-').toUpperCase();
	// Typed without its dash: the PDS's codes are two groups of five.
	if (/^[A-Z0-9]{10}$/.test(code)) code = `${code.slice(0, 5)}-${code.slice(5)}`;
	return /^[A-Z0-9]{3,16}(?:-[A-Z0-9]{3,16}){0,3}$/.test(code) ? code : null;
}
