/**
 * What the hub's tests share: a hub on a test database with a stand-in for the Postgres index, a
 * real HTTP server around its routes (`Bun.serve`, real sockets), a `connectRealtime` client per
 * person, and a writer that puts rows in the database the way the index does (one transaction
 * through `withChanges`, published to the hub). Not for production code.
 *
 * The server's sign-in stands in for the site's: a request says who it is with the
 * `x-test-did` / `x-test-session` headers (the transport's `fetch` adds them, as a browser adds
 * the cookie), and a session in `ended` answers 401, as a signed-out cookie does.
 */

import { Hono } from 'hono';
import type postgres from 'postgres';
import { ApiError, type AppEnv, type AuthMiddleware, type RequestIdentity } from '@dogpark/api';
import { REALTIME_PATHS, connectRealtime, decodeWire, encodeWire, type ChatMessageRow, type NotificationRow, type RealtimeClient } from '@dogpark/index';
import { compositeId } from '@dogpark/shared';
import { recordingSink, withChanges, type Change, type ChangeCollector } from '../db/index.ts';
import { createHub, type FanoutLimits, type HubIndex, type RunningHub } from './index.ts';
import type { LensOf } from './fanout.ts';

export interface StandInIndex extends HubIndex {
	refreshed: (readonly Change[])[];
	notifications: NotificationRow[];
	chatMessages: ChatMessageRow[];
}

/** Records what the hub hands the index. Stands in for `PgServiceIndex` until both are wired. */
export function standInIndex(): StandInIndex {
	const refreshed: (readonly Change[])[] = [];
	const notifications: NotificationRow[] = [];
	const chatMessages: ChatMessageRow[] = [];
	return {
		refreshed,
		notifications,
		chatMessages,
		refresh: async (changes) => void refreshed.push(changes),
		feed: { notification: (row) => void notifications.push(row), chatMessage: (row) => void chatMessages.push(row) }
	};
}

export const silentLog = { info() {}, warn() {}, error() {} };

/** The API's error answers, as `createApp` gives them. */
function onError(err: Error, c: { json: (body: unknown, status: number) => Response }): Response {
	if (err instanceof ApiError) return c.json({ error: err.code, message: err.message }, err.status);
	console.error(err);
	return c.json({ error: 'InternalError', message: 'Something went wrong on our side.' }, 500);
}

/** `requireViewer` as the API's: 401 without an identity, and every POST counted against a write limit. */
export function testAuth(writesPerMinute = 10_000): AuthMiddleware {
	const counts = new Map<string, number>();
	const viewer: AuthMiddleware['requireViewer'] = async (c, next) => {
		const identity = c.env?.identity ?? null;
		if (!identity) throw new ApiError('AuthRequired', 'Sign in to continue.');
		if (c.req.method !== 'GET') {
			const n = (counts.get(identity.did) ?? 0) + 1;
			counts.set(identity.did, n);
			if (n > writesPerMinute) throw new ApiError('RateLimited', 'You are doing that too often. Wait a minute and try again.');
		}
		c.set('viewer', { did: identity.did, handle: identity.handle, onboarded: true, sessionId: identity.sessionId });
		await next();
	};
	return { requireViewer: viewer, requireOnboarded: viewer, optionalViewer: viewer };
}

export interface HubServer {
	hub: RunningHub;
	index: StandInIndex;
	url: string;
	/** Sessions that have ended: their requests answer 401. */
	ended: Set<string>;
	/** A realtime client signed in as `did` (session `session`, default `<did>-s1`). */
	client(did: string, session?: string, options?: { retryMinMs?: number; retryMaxMs?: number; community?: string }): RealtimeClient;
	/** Breaks the open streams of the clients made here (of one person, or all), as a network drop does. */
	cut(did?: string): void;
	/** Opens a stream by hand, with no client: for reading frames as they come off the socket. */
	raw(did: string, session?: string): Promise<RawStream>;
	/** Posts to a realtime route as `did`. */
	post(path: string, did: string, body: unknown, session?: string): Promise<Response>;
	stop(): Promise<void>;
}

export interface ServeHubOptions {
	limits?: Partial<FanoutLimits>;
	writesPerMinute?: number;
	sweepEveryMs?: number;
	/** What each community lists to each person; streams opened with `client(did, …, { community })` read it. */
	lensOf?: LensOf;
}

export function serveHub(db: postgres.Sql, options: ServeHubOptions = {}): HubServer {
	const index = standInIndex();
	const hub = createHub({ db, index, now: () => Date.now(), log: silentLog, limits: options.limits, sweepEveryMs: options.sweepEveryMs, lensOf: options.lensOf });
	const app = new Hono<AppEnv>();
	app.onError(onError as never);
	app.route('/', hub.routes(testAuth(options.writesPerMinute)));
	const ended = new Set<string>();
	const server = Bun.serve({
		port: 0,
		idleTimeout: 0,
		fetch(request) {
			const did = request.headers.get('x-test-did');
			const sessionId = request.headers.get('x-test-session') ?? '';
			const identity: RequestIdentity | null = did && !ended.has(sessionId) ? { did, handle: `${did.split(':').pop()}.test`, sessionId, access: 'granted' } : null;
			const communityId = request.headers.get('x-test-community');
			const community = communityId ? { id: communityId, origin: `https://${communityId}.test` } : null;
			return app.fetch(request, { identity, community });
		}
	});
	const url = `http://127.0.0.1:${server.port}`;
	const clients: RealtimeClient[] = [];
	/** Open client streams, each with the person it belongs to. */
	const streams = new Map<AbortController, string>();
	/** A request as `did`, signed in by the headers the test server reads. */
	const as = (did: string, session: string, init: RequestInit = {}, community?: string): RequestInit => {
		const headers = new Headers(init.headers);
		headers.set('x-test-did', did);
		headers.set('x-test-session', session);
		if (community) headers.set('x-test-community', community);
		return { ...init, headers };
	};
	return {
		hub,
		index,
		url,
		ended,
		client(did, session = `${did}-s1`, tuning = {}) {
			const client = connectRealtime({
				baseUrl: url,
				retryMinMs: tuning.retryMinMs ?? 50,
				retryMaxMs: tuning.retryMaxMs ?? 200,
				fetch: (input, init) => {
					if (!input.endsWith(REALTIME_PATHS.stream)) return fetch(input, as(did, session, init, tuning.community));
					// Streams get a breaker of their own, so a test can cut them like a dropped network.
					const breaker = new AbortController();
					streams.set(breaker, did);
					const signals = init.signal ? [init.signal, breaker.signal] : [breaker.signal];
					return fetch(input, as(did, session, { ...init, signal: AbortSignal.any(signals) }, tuning.community)).finally(() => {
						if (breaker.signal.aborted) streams.delete(breaker);
					});
				}
			});
			clients.push(client);
			return client;
		},
		cut(did) {
			for (const [breaker, who] of streams) {
				if (did !== undefined && who !== did) continue;
				streams.delete(breaker);
				breaker.abort();
			}
		},
		async raw(did, session = `${did}-s1`) {
			const response = await fetch(url + REALTIME_PATHS.stream, as(did, session));
			return rawStream(response);
		},
		post(path, did, body, session = `${did}-s1`) {
			return fetch(url + path, as(did, session, { method: 'POST', headers: { 'content-type': 'application/json' }, body: encodeWire(body) }));
		},
		async stop() {
			for (const c of clients) c.close();
			this.cut();
			hub.stop();
			await server.stop(true);
		}
	};
}

// ---- Reading a stream by hand ------------------------------------------------------------------

export interface RawEvent {
	/** `hello`, `rows`, `end`, or `heartbeat` for a comment line. */
	event: string;
	data: unknown;
	at: number;
}

export interface RawStream {
	response: Response;
	events: RawEvent[];
	/** Resolves with the first event at or after position `from` that passes `test`. */
	next(test: (e: RawEvent) => boolean, from?: number, ms?: number): Promise<RawEvent>;
	/** Resolves once the server ends the stream (normally or with an error). */
	closed: Promise<void>;
	cancel(): void;
}

/** Reads a stream's frames off the socket as they arrive, one entry per SSE event. */
export function rawStream(response: Response): RawStream {
	const events: RawEvent[] = [];
	const listeners = new Set<() => void>();
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	const closed = (async () => {
		let buffer = '';
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) return;
				buffer += decoder.decode(value, { stream: true });
				let cut: number;
				while ((cut = buffer.indexOf('\n\n')) >= 0) {
					const block = buffer.slice(0, cut);
					buffer = buffer.slice(cut + 2);
					if (block.startsWith(':')) events.push({ event: 'heartbeat', data: null, at: Date.now() });
					else {
						const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
						const data = /^data: (.*)$/m.exec(block)?.[1] ?? 'null';
						events.push({ event, data: decodeWire(data), at: Date.now() });
					}
					for (const l of listeners) l();
				}
			}
		} catch {
			// Cut off.
		} finally {
			for (const l of listeners) l();
		}
	})();
	let done = false;
	void closed.then(() => (done = true));
	return {
		response,
		events,
		closed,
		cancel: () => void reader.cancel().catch(() => {}),
		next(test, from = 0, ms = 5000) {
			return new Promise((resolve, reject) => {
				const check = () => {
					const hit = events.slice(from).find(test);
					if (hit) {
						listeners.delete(check);
						clearTimeout(timer);
						resolve(hit);
					} else if (done) {
						listeners.delete(check);
						clearTimeout(timer);
						reject(new Error('The stream ended first.'));
					}
				};
				const timer = setTimeout(() => {
					listeners.delete(check);
					reject(new Error(`Timed out; events so far: ${JSON.stringify(events.map((e) => e.event))}`));
				}, ms);
				listeners.add(check);
				check();
			});
		}
	};
}

// ---- Writing rows as the index does ------------------------------------------------------------

/** Runs `fn` in one transaction and publishes what it touched to the hub, as the index's writes do. */
export async function write(db: postgres.Sql, hub: RunningHub | null, fn: (tx: postgres.TransactionSql, changes: ChangeCollector) => Promise<void>): Promise<void> {
	const sink = recordingSink();
	await withChanges(db, sink, fn);
	if (hub) for (const batch of sink.published) hub.changes.publish(batch);
}

/** A tiny `user` row; `key` is the person's encryption public key (empty: not set up). */
export async function addUser(db: postgres.Sql, hub: RunningHub | null, did: string, key = `pk-${did}`): Promise<void> {
	await write(db, hub, async (tx, changes) => {
		await tx`INSERT INTO social_users (did, handle, display_name, e2ee_public_key, created_at, updated_at)
			VALUES (${did}, ${did.split(':').pop()! + '.test'}, ${did}, ${key}, 1, 1)
			ON CONFLICT (did) DO UPDATE SET e2ee_public_key = excluded.e2ee_public_key`;
		await tx`INSERT INTO social_user_private (did, onboarded) VALUES (${did}, true) ON CONFLICT DO NOTHING`;
		changes.touch({ table: 'user', did }, { table: 'user_private', did });
	});
}

export function id(...parts: (string | number)[]): string {
	return compositeId(...parts.map(String));
}
