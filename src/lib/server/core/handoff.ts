/**
 * Handing a person signed in on the platform to a community's host (CLAUDE.md, "Signing in").
 *
 * The community's /login gives its browser a random binding token in a host-only cookie and sends
 * the SHA-256 of it to the platform. Once the person is signed in there, the platform makes a code
 * for exactly that host and that hash and sends the browser back with it. The community's host
 * swaps the code for a session of its own here.
 *
 * A code is good once (it is deleted by the first attempt, whatever the outcome), for a minute,
 * at the host it names, and only with the binding cookie that hashes to what it was made for. So a
 * code seen in a log, a link sent to someone else, or a code carried to a sibling community signs
 * nobody in.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/client.ts';

export const HANDOFF_TTL_SECONDS = 60;

const CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const HASH_SHAPE = /^[0-9a-f]{64}$/;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function isBindingHash(value: string | null | undefined): value is string {
	return typeof value === 'string' && HASH_SHAPE.test(value);
}

export async function issueHandoff(
	db: Db,
	input: { accountId: string; host: string; bindingHash: string; returnTo: string }
): Promise<string> {
	if (!isBindingHash(input.bindingHash)) throw new Error('A hand-off needs the browser binding hash.');
	const code = randomBytes(32).toString('base64url');
	await db`
		INSERT INTO handoff_codes (code_hash, account_id, host, binding_hash, return_to, expires_at)
		VALUES (
			${sha256(code)}, ${input.accountId}, ${input.host}, ${input.bindingHash}, ${input.returnTo},
			now() + make_interval(secs => ${HANDOFF_TTL_SECONDS})
		)
	`;
	return code;
}

export type HandoffRefusal = 'unknown' | 'expired' | 'wrong-host' | 'other-browser';

export type Redeemed = { ok: true; accountId: string; returnTo: string } | { ok: false; reason: HandoffRefusal };

/** Swaps a code at `host` in the browser holding `bindingToken`. The code is gone afterwards either way. */
export async function redeemHandoff(
	db: Db,
	input: { code: string | null; host: string; bindingToken: string | undefined }
): Promise<Redeemed> {
	if (!input.code || !CODE_SHAPE.test(input.code)) return { ok: false, reason: 'unknown' };
	const [row] = await db<{ accountId: string; host: string; bindingHash: string; returnTo: string; live: boolean }[]>`
		DELETE FROM handoff_codes WHERE code_hash = ${sha256(input.code)}
		RETURNING account_id, host, binding_hash, return_to, expires_at > now() AS live
	`;
	if (!row) return { ok: false, reason: 'unknown' };
	if (!row.live) return { ok: false, reason: 'expired' };
	if (row.host !== input.host) return { ok: false, reason: 'wrong-host' };
	const actual = input.bindingToken ? Buffer.from(sha256(input.bindingToken), 'hex') : Buffer.alloc(0);
	const expected = Buffer.from(row.bindingHash, 'hex');
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
		return { ok: false, reason: 'other-browser' };
	}
	return { ok: true, accountId: row.accountId, returnTo: row.returnTo };
}
