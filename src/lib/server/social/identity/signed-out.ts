/**
 * The in-process sign-out hook: whatever holds something for a signed-in person (the social
 * space's realtime connections, the cached social access) hears here when that ends.
 *
 * Called by `POST /logout` (one browser), `POST /logout/everywhere` and the admin's "sign out
 * everywhere" (every browser), and a suspension. `sessionId` is the `sessions` row that ended, or null
 * when every session of the account did. Listeners run in turn after the change is committed; one
 * that throws is logged and does not stop the others or the sign-out.
 *
 * Plain module state, no SvelteKit and no social API, so `admin/actions.ts` and routes can call it
 * with the social space off (then nobody listens but the access cache).
 */

import { forgetAccess } from './access.ts';

export interface SignedOut {
	did: string;
	/** The one session that ended, or null for all of them (sign out everywhere, a suspension). */
	sessionId: string | null;
}

type Listener = (event: SignedOut) => void | Promise<void>;

const listeners = new Set<Listener>();

/** Runs `listener` on every sign-out from now on. Returns a function that stops it. */
export function onSignedOut(listener: Listener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Tells every listener that `event.did` signed out. Never throws. */
export async function signedOut(event: SignedOut): Promise<void> {
	forgetAccess(event.did);
	for (const listener of [...listeners]) {
		try {
			await listener(event);
		} catch (error) {
			console.error('[auth] a sign-out listener failed:', error instanceof Error ? error.message : String(error));
		}
	}
}

type SuspensionListener = () => void;

const suspensionListeners = new Set<SuspensionListener>();

/** Runs `listener` whenever an account was suspended or restored. Returns a function that stops it. */
export function onSuspensionChanged(listener: SuspensionListener): () => void {
	suspensionListeners.add(listener);
	return () => suspensionListeners.delete(listener);
}

/**
 * Tells every listener that an account was suspended or restored, once that is committed: what they
 * wrote in any group is hidden, or shown again, now. Apart from `signedOut`, which anyone can cause
 * as often as they like by signing out everywhere. Never throws.
 */
export function suspensionChanged(): void {
	for (const listener of [...suspensionListeners]) {
		try {
			listener();
		} catch (error) {
			console.error('[auth] a suspension listener failed:', error instanceof Error ? error.message : String(error));
		}
	}
}
