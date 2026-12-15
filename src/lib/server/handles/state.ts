/**
 * What rides in a handle change's OAuth state, and the rule that a callback counts only for the
 * person who started it: the same DID, from the same platform session (stored as a hash, so the
 * state never holds a session id). No SvelteKit here, so it is tested directly.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import * as v from 'valibot';
import type { Target } from './change.ts';

/** What rides in the OAuth state: who asked, from which platform session, for which name. */
const stateSchema = v.object({
	did: v.pipe(v.string(), v.maxLength(253)),
	session: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
	target: v.variant('kind', [
		v.object({ kind: v.literal('community'), communityId: v.pipe(v.string(), v.uuid()), label: v.pipe(v.string(), v.maxLength(63)) }),
		v.object({ kind: v.literal('service'), handle: v.pipe(v.string(), v.maxLength(253)) })
	])
});
export type HandleState = v.InferOutput<typeof stateSchema>;

export function sessionHash(sessionId: string): string {
	return createHash('sha256').update(`handle-change:${sessionId}`).digest('hex');
}

export function encodeHandleState(input: { did: string; sessionId: string; target: Target }): string {
	const state: HandleState = { did: input.did, session: sessionHash(input.sessionId), target: input.target };
	return JSON.stringify(state);
}

/** The state, if it was made for this person from this platform session; otherwise null. */
export function stateBelongsTo(raw: string | null | undefined, user: { did: string; sessionId: string }): HandleState | null {
	if (!raw) return null;
	let parsed: HandleState;
	try {
		const out = v.safeParse(stateSchema, JSON.parse(raw));
		if (!out.success) return null;
		parsed = out.output;
	} catch {
		return null;
	}
	const want = Buffer.from(sessionHash(user.sessionId), 'hex');
	const got = Buffer.from(parsed.session, 'hex');
	if (parsed.did !== user.did || want.length !== got.length || !timingSafeEqual(want, got)) return null;
	return parsed;
}

