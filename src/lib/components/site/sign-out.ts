/**
 * Signing out on this browser stops its pushes first. The social space pushes to every browser a
 * member turned notifications on in, and the server cannot tell which of them belongs to the
 * session that is ending, so the browser that signs out unregisters itself, while its cookie still
 * works:
 *
 * 1. it tells the server to forget its device (`DELETE /api/push/devices?token=…`), and
 * 2. it ends its own `PushSubscription`, so even a device the server kept stops working: the next
 *    push to it is answered 404 or 410 and the server drops it then.
 *
 * Then the form posts `/logout` as it always did. Signing out never waits on this for long and
 * never depends on it: a failure, a hang (`STEP_LIMIT_MS`) or no JavaScript at all still signs out.
 *
 * Browser code that loads nothing of the social space (no `@dogpark/*` import), so the site's
 * own pages can use it. They attach it only with the social space on (`data.socialEnabled`); with
 * it off nothing here runs. The social app's own sign-out does the same through its client
 * (`Push.unregister`, with `unsubscribeThisBrowser` as the browser platform's `unregisterPush`).
 */

/** Where the social client keeps the token this browser registered. Equal to `PUSH_TOKEN_KEY` in `@dogpark/client` (a test holds them equal). */
export const PUSH_TOKEN_KEY = 'dogpark.pushToken';

/** The longest signing out waits for the push step before it goes ahead anyway. */
export const STEP_LIMIT_MS = 4000;

/** What the push step touches, so a test can stand in for the browser. */
export interface BrowserPush {
	fetch(input: string, init: RequestInit): Promise<Response>;
	storage: { get(key: string): string | null; remove(key: string): void };
	/** This browser's push subscription for the site, or null. */
	subscription(): Promise<Pick<PushSubscription, 'toJSON' | 'unsubscribe'> | null>;
}

/** This browser's push subscription for the site's service worker, or null. Never throws. */
async function currentSubscription(): Promise<PushSubscription | null> {
	try {
		if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
		const registration = await navigator.serviceWorker.getRegistration('/');
		return (await registration?.pushManager?.getSubscription()) ?? null;
	} catch {
		return null;
	}
}

function browser(): BrowserPush {
	return {
		fetch: (input, init) => fetch(input, init),
		storage: {
			get(key) {
				try {
					return localStorage.getItem(key);
				} catch {
					return null;
				}
			},
			remove(key) {
				try {
					localStorage.removeItem(key);
				} catch {
					// Blocked site data: nothing was stored either.
				}
			}
		},
		subscription: currentSubscription
	};
}

/** Ends this browser's push subscription for the site, if it has one. Never throws. */
export async function unsubscribeThisBrowser(env: Pick<BrowserPush, 'subscription'> = browser()): Promise<void> {
	try {
		await (await env.subscription())?.unsubscribe();
	} catch {
		// The push service forgets an abandoned subscription in time; the server drops it on a 404/410.
	}
}

/**
 * Steps 1 and 2 above. The token is the one the social client stored when it registered, or, when
 * that is gone, the serialised subscription itself (which is what it registered). Never throws.
 */
export async function forgetThisBrowsersPush(env: BrowserPush = browser()): Promise<void> {
	let subscription: Awaited<ReturnType<BrowserPush['subscription']>> = null;
	try {
		subscription = await env.subscription();
		const token = env.storage.get(PUSH_TOKEN_KEY) ?? (subscription ? JSON.stringify(subscription.toJSON()) : null);
		if (token) {
			await env.fetch(`/api/push/devices?token=${encodeURIComponent(token)}`, {
				method: 'DELETE',
				headers: { Accept: 'application/json' },
				credentials: 'same-origin'
			});
		}
	} catch {
		// Offline, or the social space is down: the unsubscribe below still stops the pushes.
	} finally {
		env.storage.remove(PUSH_TOKEN_KEY);
		try {
			await subscription?.unsubscribe();
		} catch {
			// As in `unsubscribeThisBrowser`.
		}
	}
}

/** The part of a form submission this needs. */
interface SubmitLike {
	currentTarget: EventTarget | null;
	preventDefault(): void;
}

const pending = new WeakSet<object>();

/**
 * `onsubmit` for a form that posts `/logout` or `/logout/everywhere`: holds the submission until
 * this browser's push is unregistered (or `limitMs` has passed), then submits the form as it was.
 * A second click meanwhile is ignored rather than posting early.
 */
export function signOutForgettingPush(
	event: SubmitLike,
	options: { forget?: () => Promise<void>; limitMs?: number } = {}
): Promise<void> | undefined {
	const form = event.currentTarget as { submit?: () => void } | null;
	if (!form || typeof form.submit !== 'function') return undefined;
	event.preventDefault();
	if (pending.has(form)) return undefined;
	pending.add(form);
	const forget = (options.forget ?? forgetThisBrowsersPush)().catch(() => undefined);
	const limit = new Promise<void>((resolve) => setTimeout(resolve, options.limitMs ?? STEP_LIMIT_MS));
	return Promise.race([forget, limit]).then(() => {
		pending.delete(form);
		// `submit()` posts the form without raising `submit` again, so this handler does not loop.
		form.submit!();
	});
}
