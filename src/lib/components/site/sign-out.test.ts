/**
 * The push step before a sign-out form posts: what it tells the server, that it ends the
 * browser's own subscription, and that signing out goes ahead whatever happens to it.
 */

import { describe, expect, test } from 'bun:test';
import { PUSH_TOKEN_KEY as CLIENT_KEY } from '../../../../packages/client/src/push.ts';
import { forgetThisBrowsersPush, PUSH_TOKEN_KEY, signOutForgettingPush, unsubscribeThisBrowser, type BrowserPush } from './sign-out.ts';

const SUBSCRIPTION = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', expirationTime: null, keys: { p256dh: 'B'.repeat(87), auth: 'c'.repeat(22) } };

function fakeBrowser(options: { stored?: string | null; subscribed?: boolean; fetch?: BrowserPush['fetch'] } = {}) {
	const steps: string[] = [];
	const requests: { url: string; init: RequestInit }[] = [];
	const stored = new Map<string, string>();
	if (options.stored) stored.set(PUSH_TOKEN_KEY, options.stored);
	let subscribed = options.subscribed ?? true;
	const env: BrowserPush = {
		async fetch(url, init) {
			steps.push('server told');
			requests.push({ url, init });
			return options.fetch ? options.fetch(url, init) : new Response('{"ok":true}');
		},
		storage: {
			get: (key) => stored.get(key) ?? null,
			remove: (key) => void stored.delete(key)
		},
		async subscription() {
			if (!subscribed) return null;
			return {
				toJSON: () => SUBSCRIPTION as PushSubscriptionJSON,
				async unsubscribe() {
					steps.push('unsubscribed');
					subscribed = false;
					return true;
				}
			};
		}
	};
	return { env, steps, requests, stored, isSubscribed: () => subscribed };
}

describe('forgetting this browser’s push', () => {
	test('uses the key the social client stores its token under', () => {
		expect(PUSH_TOKEN_KEY).toBe(CLIENT_KEY);
	});

	test('tells the server to forget the stored token, then ends the subscription', async () => {
		const b = fakeBrowser({ stored: 'stored-token' });
		await forgetThisBrowsersPush(b.env);
		expect(b.steps).toEqual(['server told', 'unsubscribed']);
		expect(b.requests[0]!.url).toBe('/api/push/devices?token=stored-token');
		expect(b.requests[0]!.init).toMatchObject({ method: 'DELETE', credentials: 'same-origin' });
		expect(b.stored.has(PUSH_TOKEN_KEY)).toBe(false);
		expect(b.isSubscribed()).toBe(false);
	});

	test('without a stored token, names the subscription itself, as the client registered it', async () => {
		const b = fakeBrowser({ stored: null });
		await forgetThisBrowsersPush(b.env);
		expect(b.requests[0]!.url).toBe(`/api/push/devices?token=${encodeURIComponent(JSON.stringify(SUBSCRIPTION))}`);
		expect(b.isSubscribed()).toBe(false);
	});

	test('when the server cannot be reached, still ends the subscription, and never throws', async () => {
		const b = fakeBrowser({ stored: 'stored-token', fetch: () => Promise.reject(new TypeError('Failed to fetch')) });
		await forgetThisBrowsersPush(b.env);
		expect(b.isSubscribed()).toBe(false);
		expect(b.stored.has(PUSH_TOKEN_KEY)).toBe(false);
	});

	test('a browser that never turned push on asks nothing of the server', async () => {
		const b = fakeBrowser({ stored: null, subscribed: false });
		await forgetThisBrowsersPush(b.env);
		expect(b.requests).toEqual([]);
		await unsubscribeThisBrowser(b.env);
		expect(b.steps).toEqual([]);
	});
});

describe('the sign-out form', () => {
	function form() {
		const submitted: number[] = [];
		// Stands in for the form element: all the handler uses of it is `submit()`.
		const target = { submit: () => void submitted.push(Date.now()) } as unknown as EventTarget;
		const event = () => {
			let prevented = false;
			return { currentTarget: target, preventDefault: () => void (prevented = true), prevented: () => prevented };
		};
		return { submitted, event };
	}

	test('holds the post until push is forgotten, then signs out; a second click meanwhile does not post early', async () => {
		const f = form();
		const order: string[] = [];
		let release!: () => void;
		const forget = () =>
			new Promise<void>((resolve) => {
				release = () => {
					order.push('forgotten');
					resolve();
				};
			});
		const first = f.event();
		const done = signOutForgettingPush(first, { forget, limitMs: 1000 });
		expect(first.prevented()).toBe(true);
		const second = f.event();
		expect(signOutForgettingPush(second, { forget, limitMs: 1000 })).toBeUndefined();
		expect(second.prevented()).toBe(true);
		expect(f.submitted).toEqual([]);
		release();
		await done;
		expect(order).toEqual(['forgotten']);
		expect(f.submitted).toHaveLength(1);
	});

	test('signs out anyway when the push step fails or hangs', async () => {
		const failing = form();
		await signOutForgettingPush(failing.event(), { forget: () => Promise.reject(new Error('no')), limitMs: 1000 });
		expect(failing.submitted).toHaveLength(1);

		const hanging = form();
		await signOutForgettingPush(hanging.event(), { forget: () => new Promise(() => {}), limitMs: 20 });
		expect(hanging.submitted).toHaveLength(1);
	});
});
