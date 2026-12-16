/**
 * `/api/realtime/*`: the stream, the subscription changes and the client calls, as a Hono part the
 * runtime mounts beside the API's own. The protocol is `@dogpark/index` wire.ts. Every
 * route is behind `requireViewer` (someone still onboarding reads `my_profile` here), which also
 * counts every POST against the person's write limit, as the API's other writes are counted.
 */

import { Hono, type MiddlewareHandler } from 'hono';
import { ApiError, callRefusal, elsewhereMessage, isFederatedSession, type AppEnv, type AuthMiddleware, type Viewer } from '@dogpark/api';
import { FEDERATED_CALLS, FEDERATED_VIEWS } from '@dogpark/shared';
import { REALTIME_PATHS, decodeWire, type ClientReducerName, type ClientReducers } from '@dogpark/index';
import { BadArgs, callArgs, isReducerName } from './args.ts';
import { Refused } from './calls.ts';
import { TooManyConnections, type Fanout } from './fanout.ts';

/** Largest subscription or call body. A batch of subscriptions to many people's rows is the big one. */
const BODY_MAX_BYTES = 1024 * 1024;
/** Subscriptions added, and removed, in one request. */
const ADD_MAX = 256;
const REMOVE_MAX = 1_024;

/** Reads a request body up to `max` bytes, without trusting a `Content-Length` to be there. */
async function readCapped(request: Request, max: number): Promise<string> {
	if (!request.body) return '';
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			// Let go without `releaseLock`, which throws under Bun on a body not read to its end.
			reader.cancel().catch(() => undefined);
			throw new ApiError('PayloadTooLarge', 'That request is too large.');
		}
		chunks.push(value);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
	let value: unknown;
	try {
		value = decodeWire(await readCapped(request, BODY_MAX_BYTES));
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw new ApiError('InvalidRequest', 'The request body is not valid JSON.');
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('InvalidRequest', 'The request body must be an object.');
	return value as Record<string, unknown>;
}

/** `within`: on a community's own domain, the groups the call may touch; null elsewhere. */
export type CallRunner = <R extends ClientReducerName>(viewer: Viewer, reducer: R, args: ClientReducers[R], within: readonly string[] | null) => Promise<void>;

export function realtimeRoutes(fanout: Fanout, call: CallRunner, auth: AuthMiddleware): Hono<AppEnv> {
	const app = new Hono<AppEnv>();

	// Hono answers HEAD from this GET and drops the body unread, so nothing would ever cancel the
	// stream it opened: it would hold its place in the hub's counts for good.
	const notHead: MiddlewareHandler<AppEnv> = async (c, next) => {
		if (c.req.method === 'HEAD') return c.json({ error: 'InvalidRequest', message: 'Open the live stream with GET.' }, 405, { Allow: 'GET' });
		await next();
	};

	app.get(REALTIME_PATHS.stream, notHead, auth.requireViewer, (c) => {
		const viewer = c.var.viewer;
		let conn;
		try {
			// The stream lists what its own request's community shows; nothing the client says picks it.
			// A member of another deployment is counted by their app, apart from this site's members.
			const app = isFederatedSession(viewer.sessionId) ? (c.env?.app ?? 'unknown') : null;
			// On a community's own domain the stream sees that community's groups only, from the request's host, never the client.
			const ownDomain = Boolean(c.env?.community?.ownDomain);
			conn = fanout.open(viewer.did, viewer.sessionId, c.env?.address ?? null, c.env?.community?.id ?? null, app, ownDomain);
		} catch (error) {
			if (!(error instanceof TooManyConnections)) throw error;
			// The API's error shape, with when to try again: the transport waits that long rather
			// than retrying on its own short backoff against a limit that will not have moved.
			return c.json({ error: 'RateLimited', message: error.message }, 429, { 'Retry-After': String(error.retryAfterSeconds) });
		}
		const opened = conn;
		const body = new ReadableStream<Uint8Array>(
			{
				start: (controller) => fanout.attach(opened, controller),
				// The client went away (the tab closed, the network dropped).
				cancel: () => fanout.close(opened)
			},
			{ highWaterMark: fanout.limits.queueMaxBytes, size: (chunk) => chunk?.byteLength ?? 0 }
		);
		c.req.raw.signal?.addEventListener('abort', () => fanout.close(opened), { once: true });
		return new Response(body, {
			headers: {
				'Content-Type': 'text/event-stream; charset=utf-8',
				// Private to this person, and never held back or rewritten by a proxy.
				'Cache-Control': 'private, no-store, no-transform',
				'X-Accel-Buffering': 'no'
			}
		});
	});

	app.post(REALTIME_PATHS.subscriptions, auth.requireViewer, async (c) => {
		const viewer = c.var.viewer;
		const body = await readBody(c.req.raw);
		const conn = typeof body.connectionId === 'string' ? fanout.get(body.connectionId) : undefined;
		// A connection is its opener's alone: someone else's ID answers as if it did not exist.
		if (!conn || conn.closed || conn.did !== viewer.did || conn.sessionId !== viewer.sessionId) {
			throw new ApiError('NotFound', 'That live connection has closed. Reconnecting will open a new one.');
		}
		const add = body.add ?? [];
		const remove = body.remove ?? [];
		if (!Array.isArray(add) || !Array.isArray(remove)) throw new ApiError('InvalidRequest', 'add and remove must be lists.');
		if (add.length > ADD_MAX || remove.length > REMOVE_MAX) throw new ApiError('InvalidRequest', 'Too many subscriptions in one request.');
		fanout.unsubscribe(conn, remove);
		// A member of another deployment watches only what docs/federation.md lists; chats stay at home.
		const outside: { id: string; message: string }[] = [];
		const allowed = isFederatedSession(viewer.sessionId)
			? add.filter((spec: { id?: unknown; view?: unknown; users?: unknown }) => {
					if (spec?.users !== undefined) return true;
					if (typeof spec?.view === 'string' && FEDERATED_VIEWS.has(spec.view)) return true;
					outside.push({ id: typeof spec?.id === 'string' ? spec.id : '', message: 'That is not shown to members of other deployments.' });
					return false;
				})
			: add;
		const refused = await fanout.subscribe(conn, allowed);
		return c.json({ refused: [...outside, ...refused] });
	});

	app.post(REALTIME_PATHS.call, auth.requireViewer, async (c) => {
		const body = await readBody(c.req.raw);
		const reducer = body.reducer;
		if (!isReducerName(reducer)) throw new ApiError('InvalidRequest', 'There is no such action.');
		if (isFederatedSession(c.var.viewer.sessionId) && !FEDERATED_CALLS.has(reducer)) throw new ApiError('NotFound', 'There is no such action here.');
		let args;
		try {
			args = callArgs(reducer, body.args);
		} catch (error) {
			if (error instanceof BadArgs) throw new ApiError('InvalidRequest', error.message);
			throw error;
		}
		// On a community's own domain: chats are refused, and the rest touch only its groups.
		const community = c.env?.community;
		let within: readonly string[] | null = null;
		if (community?.ownDomain) {
			const scope = { ownDomain: true, community: community.id, did: c.var.viewer.did };
			const inside = fanout.insideOf(scope);
			if (callRefusal(reducer, args, inside)) throw new ApiError('Forbidden', elsewhereMessage(community));
			within = fanout.ownGroupsOf(scope);
		}
		try {
			await call(c.var.viewer, reducer, args, within);
		} catch (error) {
			if (error instanceof Refused) throw new ApiError(error.code, error.message);
			throw error;
		}
		return c.json({ ok: true as const });
	});

	return app;
}
