/**
 * The hub's live side: open streams (connections), the subscriptions on each, and fan-out, which
 * turns committed changes into fresh row sets on the streams that need them.
 *
 * How a batch of changes is fanned out (`pass`):
 * 1. Every subscription of every connection is tested against every change with `affects`
 *    (`mightAffect`, narrowed by the groups or chats the subscription's last answer depends on).
 *    New subscriptions always run.
 * 2. The affected (person, view, arguments) triples are run once each, however many connections
 *    share one (two tabs of one person), all inside one read-only REPEATABLE READ transaction, so
 *    every set in one pass reads the same snapshot. They are run a few at a time, taking turns
 *    between people, and each answer is encoded and placed in the frames that need it as it comes.
 * 3. Each connection gets ONE `rows` frame holding every subscription whose encoded set differs
 *    from the last one it was sent. A commit that changed a chat's epoch and its keys reaches a
 *    client as one frame with both.
 *
 * A view that raises fails its own subscriptions, not the pass: the pass is run again, in a fresh
 * snapshot, one view at a time inside a savepoint, and each subscription whose view still raises
 * is sent an error part (`{ id, error }`) and dropped; the client asks again later. Only a pass
 * that cannot reach the database at all is retried whole, and then every subscription still
 * waiting for its first rows is sent an error part, so a subscribe request always answers once
 * its rows or an error are on the stream.
 *
 * Passes run one at a time. Changes published while one runs wait and are taken together by the
 * next, so a burst of writes re-runs each view once. A client call's own commit holds the "gate"
 * from just before it commits until its changes are queued, and a pass waits (briefly) for the
 * gate to be clear before taking its snapshot, so a pass never reads a call's commit without also
 * knowing what it changed. (The index's commits are not gated; the window between one of them
 * committing and publishing is a moment, and the next pass mends what it skews.)
 *
 * Bounds: see `DEFAULT_LIMITS`.
 */

import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import {
	SSE_HEARTBEAT,
	SUBSCRIPTION_ID_RE,
	encodeWire,
	sseEvent,
	subscriptionKey,
	type EndReason,
	type SubscriptionsResponse,
	type ViewName
} from '@dogpark/index';
import { viewRefusal, withinRows, type Logger } from '@dogpark/api';
import { addressKey } from '../../address.ts';
import type { Db } from '../../db/client.ts';
import type { Change } from '../db/index.ts';
import { BadArgs, isViewName, userDids, viewArgs } from './args.ts';
import { affects, LISTING_VIEWS, mightAffectUsers, runUsers, runView, type Lens, type ViewResult } from './views.ts';

export interface FanoutLimits {
	/** Unread bytes one stream may hold. A frame that would pass it is not enqueued: the stream is dropped. */
	queueMaxBytes: number;
	/** Unread bytes all streams together may hold. Past it, the streams furthest behind are dropped first. */
	queueTotalMaxBytes: number;
	/** Encoded rows one pass may build before the rest of its work waits for the next pass. */
	passMaxBytes: number;
	/** Live subscriptions on one connection. */
	subscriptionsPerConnection: number;
	/** People named across all of one connection's users subscriptions. */
	usersPerConnection: number;
	/** Characters of DIDs and view arguments one connection's subscriptions may hold. */
	subscriptionCharsPerConnection: number;
	/** The same, across every connection. */
	subscriptionCharsTotal: number;
	/** Open streams of one person (tabs and devices). */
	connectionsPerPerson: number;
	/** Open streams from one address (an IPv4 address, or an IPv6 /64), whoever they belong to. */
	connectionsPerAddress: number;
	/** Open streams in all, of this site's own sessions. Members of other deployments have their own total. */
	connections: number;
	/** Open streams of members of other deployments in all, apart from `connections`. */
	federatedConnections: number;
	/** The same, through one app (the deployment that vouched for them). */
	federatedPerApp: number;
	/** The same, from one app server's address (`addressKey`). */
	federatedPerAddress: number;
	/**
	 * Longest a stream stays open. It is then closed with no reason, and the client reconnects,
	 * which checks its session again: a session that expired, or was deleted where no sign-out
	 * was heard, holds no stream for longer than this.
	 */
	connectionMaxAgeMs: number;
	/** How often each stream gets a heartbeat comment. */
	heartbeatMs: number;
	/** Longest a pass waits for client calls that are committing. */
	gateWaitMs: number;
	/** The pause after a pass that failed whole (the database is unreachable, most likely). */
	retryMs: number;
}

/**
 * Why these numbers.
 *
 * Streams. Every open stream is one request Fly counts against the machine's concurrency limit
 * (`fly.toml`: `type = "requests"`, `soft_limit = 1500`, `hard_limit = 2000`), held for as long as
 * the tab is open. `connections` (1000) stays well under `hard_limit`, leaving at least 1000 for
 * page loads, API calls, uploads and the subscription POSTs the streams themselves make; if it
 * were near 2000, a crowd of open tabs would make the site itself refuse requests.
 * `connectionsPerPerson` (8) covers real use: the installed app on a phone, three or four
 * browser tabs, a second device, and a stream or two the server has not yet noticed are dead (a
 * phone changing networks leaves its old stream open until a heartbeat fails to write). A refusal
 * is a 429 with `Retry-After`, which the transport waits out.
 *
 * Accounts cost nothing (anyone with a PDS can sign in), so the per-person cap alone would let one
 * machine with 125 accounts take every stream. `connectionsPerAddress` (64) caps the streams of
 * one address, whoever they belong to: an IPv4 address, or an IPv6 /64, since one subscriber
 * normally holds a whole /64 and can pick any address in it. Why 64 and not 32: a community's
 * members meet in person, on one venue's Wi-Fi behind one IPv4 address, and open the app there
 * (tickets, the event's channel); the installed app plus the odd tab, about 1.5 streams a person,
 * 32 would refuse the twenty-first person at a meetup, and 64 lets about forty in. One address
 * still holds at most 64 / 1000 = 6.4% of the streams, so taking them all needs 16 addresses (or
 * /64s), not one machine. An address the site could not read is capped per person and in total
 * only. The address is used for this count alone: never logged, never stored.
 *
 * Members of other deployments come through their app's server, so the streams of everyone
 * using one app share its address, and an app is a name anyone can make up (`did:web` of any
 * host). They are counted apart: at most `federatedConnections` (250) in all, `federatedPerApp`
 * (100) per app and `federatedPerAddress` (100) per app server's address, and never against
 * `connections`, so however many there are, this site's own members still have all of theirs.
 * 1000 + 250 stays well under Fly's `hard_limit`. 100 lets a busy app's members watch groups
 * here at once; filling the 250 takes three addresses, and refuses only other apps' members.
 *
 * A stream lives at most `connectionMaxAgeMs` (an hour), then reconnects, which checks the
 * session again: once an hour, a stream is one more request.
 *
 * Memory one person can pin, in the worst case they can arrange:
 * - each stream's unread bytes are at most `queueMaxBytes` (8 MiB): a frame is measured before it
 *   is built, and one that would not fit in the room left drops the stream instead of queueing;
 * - each connection's subscriptions hold at most `subscriptionCharsPerConnection` (256 Ki)
 *   characters of DIDs and arguments (at most 512 KiB), plus at most 512 small records;
 * - so 8 streams x (8 MiB + 0.5 MiB) = 68 MiB, held for as long as they stay connected and stop
 *   reading. While a pass builds, the frames for one person's streams are each capped at 8 MiB
 *   too (a subscription that would not fit is sent an error part instead), so at most another
 *   8 x 8 MiB = 64 MiB of encoded rows, briefly, and that also counts against `passMaxBytes`.
 * Duplicates do not multiply this: a connection cannot hold two subscriptions with the same
 * `subscriptionKey`, and the people in its users subscriptions are capped at `usersPerConnection`.
 *
 * Memory for everyone together, since accounts cost nothing to make: unread bytes at most
 * `queueTotalMaxBytes` (256 MiB; a reader that keeps up holds next to nothing, so the streams
 * dropped first are the ones furthest behind), encoded rows in one pass at most `passMaxBytes`
 * (128 MiB; the rest is run in the next pass), subscription state at most
 * `subscriptionCharsTotal` (64 Mi characters, at most 128 MiB). About 512 MiB on a 2 GB machine,
 * plus the rows of the few views a pass has in flight at once (`PIPELINE`), each as large as
 * `views.ts` lets one answer be.
 *
 * Sizes legitimate use needs: the largest frame a client asks for is a tab's first answer, a few
 * hundred to a few thousand people (about 0.5 KB each, 1.8 KB at the most) and a page or two of
 * posts: a few MiB. `usersPerConnection` (4000) lets a 2000-person list be replaced by another
 * while the old one is still live, and 4000 of the largest possible user rows (7 MiB) still fit in
 * one frame.
 */
export const DEFAULT_LIMITS: FanoutLimits = {
	queueMaxBytes: 8 * 1024 * 1024,
	queueTotalMaxBytes: 256 * 1024 * 1024,
	passMaxBytes: 128 * 1024 * 1024,
	subscriptionsPerConnection: 512,
	usersPerConnection: 4_000,
	subscriptionCharsPerConnection: 256 * 1024,
	subscriptionCharsTotal: 64 * 1024 * 1024,
	connectionsPerPerson: 8,
	connectionsPerAddress: 64,
	connections: 1_000,
	federatedConnections: 250,
	federatedPerApp: 100,
	federatedPerAddress: 100,
	connectionMaxAgeMs: 60 * 60_000,
	heartbeatMs: 20_000,
	gateWaitMs: 50,
	retryMs: 1_000
};

/** Why a stream could not be opened, and when to try again. */
export class TooManyConnections extends Error {
	override name = 'TooManyConnections';
	constructor(
		message: string,
		readonly retryAfterSeconds: number
	) {
		super(message);
	}
}

/** What a client reads in an error part. */
const FAILED = 'This could not be loaded just now. Trying again shortly.';
const TOO_LARGE = 'This list is too large to keep up to date live.';
const TOO_MUCH = 'Too much is loading at once on this connection. Trying again shortly.';

/** Views run at once in one pass's transaction (pipelined on its connection). */
const PIPELINE = 16;
/** A pause after a pass that left work for the next, so readers can take what it sent. */
const DEFER_PAUSE_MS = 50;

interface Sub {
	id: string;
	view: ViewName | null;
	args: readonly unknown[];
	users: readonly string[] | null;
	/** Hash of who-what-arguments: subscriptions with one key share one run in a pass. */
	key: string;
	/** DID and argument characters this subscription holds, as counted against the bounds. */
	chars: number;
	scope: ReadonlySet<string> | null;
	/** SHA-1 of the encoded set last sent. Null until the first. */
	hash: string | null;
	/** Not yet sent anything: runs in the next pass whatever changed. */
	fresh: boolean;
	/** Left over by a pass that ran out of room: runs in the next pass whatever changed. */
	stale: boolean;
	/** Lets the subscribe request waiting on this subscription answer. */
	settle: (() => void) | null;
}

export interface Connection {
	readonly id: string;
	readonly did: string;
	readonly sessionId: string;
	/** The community whose app opened it, taken from that request; null for the platform's site. */
	readonly community: string | null;
	/**
	 * Opened on the community's own domain: it sees that community's groups and nothing else of the
	 * person's (`own-domain.ts` in the API names each view's rule, and `run` keeps the rows to them).
	 */
	readonly ownDomain: boolean;
	/** What it is counted under per address (`addressKey`); null for an address the site could not read. */
	readonly addressKey: string | null;
	/** The app of a member of another deployment, `did:web:<host>`; null for this site's own sessions. */
	readonly app: string | null;
	/** `Date.now()` when it opened. */
	readonly openedAt: number;
	readonly subs: Map<string, Sub>;
	/** The `key` of every subscription in `subs`. */
	readonly keys: Set<string>;
	/** People across the users subscriptions. */
	people: number;
	/** Characters held by the subscriptions. */
	chars: number;
	controller: ReadableStreamDefaultController<Uint8Array> | null;
	closed: boolean;
}

interface Target {
	conn: Connection;
	sub: Sub;
}

interface Work {
	/** Whose turn this is, for taking turns between people. */
	owner: string;
	did: string;
	community: string | null;
	ownDomain: boolean;
	view: ViewName | null;
	args: readonly unknown[];
	users: readonly string[] | null;
	targets: Target[];
}

/**
 * The groups a community's app lists to one person (null: nothing narrowed, for tests of the hub
 * alone; the runtime always answers a list). Read at each run, so it is never stale.
 */
export type LensOf = (community: string | null, did: string, ownOnly?: boolean) => Lens;

/** One subscription's place in a connection's frame: a part to send (or none: unchanged), and what to do once sent. */
interface Entry {
	sub: Sub;
	text: string | null;
	/** UTF-8 bytes of `text`. */
	bytes: number;
	after: () => void;
}

interface Frame {
	entries: Entry[];
	/** Bytes of the rows parts so far, counting a comma after each. Error parts come out of `errorReserve`. */
	bytes: number;
}

interface Plan {
	frames: Map<Connection, Frame>;
	/** Encoded rows held by the frames. */
	retained: number;
	/** Left for the next pass. */
	deferred: Target[];
}

/** Attempt A met a view that raised; the pass is built again, one view at a time. */
class ViewFailed extends Error {}

const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const byteLength = (text: string) => Buffer.byteLength(text, 'utf8');
/** A `rows` event with no parts. */
const FRAME_OVERHEAD = byteLength(sseEvent('rows', '{"subs":[]}'));
const hashKey = (text: string) => createHash('sha256').update(text).digest('base64');
const errorPart = (id: string, message: string) => `{"id":${JSON.stringify(id)},"error":${JSON.stringify(message)}}`;
/** The largest error part there is, with its comma. */
const ERROR_PART_MAX = Math.max(...[FAILED, TOO_LARGE, TOO_MUCH].map((m) => byteLength(errorPart('x'.repeat(32), m)) + 1));
/** Adds `by` to `key`'s count, forgetting a count that reaches 0. */
function bump(counts: Map<string, number>, key: string, by: number): void {
	const n = (counts.get(key) ?? 0) + by;
	if (n > 0) counts.set(key, n);
	else counts.delete(key);
}
const live = ({ conn, sub }: Target) => !conn.closed && conn.subs.get(sub.id) === sub;

/** The Postgres error code, or the error's name: never its message, which may quote a row. */
function errorCode(error: unknown): string {
	if (error && typeof error === 'object') {
		const code = (error as { code?: unknown }).code;
		if (typeof code === 'string') return code;
		const name = (error as { name?: unknown }).name;
		if (typeof name === 'string') return name;
	}
	return 'unknown';
}

/** The works in an order that takes turns between people, so one person's pile cannot hold up the rest. */
function takeTurns(works: Iterable<Work>): Work[] {
	const byOwner = new Map<string, Work[]>();
	for (const w of works) {
		const mine = byOwner.get(w.owner);
		if (mine) mine.push(w);
		else byOwner.set(w.owner, [w]);
	}
	const out: Work[] = [];
	let queues = [...byOwner.values()];
	for (let round = 0; queues.length > 0; round++) {
		for (const q of queues) out.push(q[round]!);
		queues = queues.filter((q) => q.length > round + 1);
	}
	return out;
}

export class Fanout {
	readonly limits: FanoutLimits;
	/**
	 * The most rows-part bytes one frame may carry: a whole queue, less the frame's own bytes and
	 * room for an error part for every subscription the connection may have, so a frame with any
	 * mix of the two still fits in an empty queue.
	 */
	private readonly rowsMax: number;
	private readonly connections = new Map<string, Connection>();
	private readonly byDid = new Map<string, Set<Connection>>();
	/** Open streams by `addressKey`. */
	private readonly byAddress = new Map<string, number>();
	/** Open streams of members of other deployments: in all, by app, and by `addressKey`. */
	private federated = 0;
	private readonly byApp = new Map<string, number>();
	private readonly byFederatedAddress = new Map<string, number>();
	private pending: Change[] = [];
	private waiters: (() => void)[] = [];
	private freshCount = 0;
	private staleCount = 0;
	private charsTotal = 0;
	private running = false;
	private scheduled = false;
	private stopped = false;
	private committing = 0;
	private gateWaiters: (() => void)[] = [];
	private readonly heartbeat: ReturnType<typeof setInterval>;

	constructor(
		private readonly db: postgres.Sql,
		private readonly log: Logger,
		limits: Partial<FanoutLimits> = {},
		/** Absent: nothing is narrowed (a hub with no communities, as in tests of the views alone). */
		private readonly lensOf: LensOf | null = null
	) {
		this.limits = { ...DEFAULT_LIMITS, ...limits };
		this.rowsMax = this.limits.queueMaxBytes - FRAME_OVERHEAD - this.limits.subscriptionsPerConnection * ERROR_PART_MAX;
		this.heartbeat = setInterval(() => {
			this.closeAged();
			for (const conn of [...this.connections.values()]) this.send(conn, SSE_HEARTBEAT);
		}, this.limits.heartbeatMs);
		(this.heartbeat as { unref?: () => void }).unref?.();
	}

	// ---- Connections ------------------------------------------------------------------------------

	/**
	 * Registers a stream for one person and session, from `address` (null: one the site could not
	 * read). `app` names the app of a member of another deployment, whose streams are counted apart
	 * (`federatedConnections`). Throws `TooManyConnections` past the bounds.
	 */
	open(did: string, sessionId: string, address: string | null = null, community: string | null = null, app: string | null = null, ownDomain = false): Connection {
		if (this.stopped) throw new TooManyConnections('The server is restarting. Try again in a moment.', 5);
		const mine = this.byDid.get(did);
		if ((mine?.size ?? 0) >= this.limits.connectionsPerPerson) {
			throw new TooManyConnections('You have too many tabs or devices connected. Close some and try again.', 15);
		}
		const fromKey = addressKey(address);
		if (app !== null) {
			if (
				this.federated >= this.limits.federatedConnections ||
				(this.byApp.get(app) ?? 0) >= this.limits.federatedPerApp ||
				(fromKey !== null && (this.byFederatedAddress.get(fromKey) ?? 0) >= this.limits.federatedPerAddress)
			) {
				throw new TooManyConnections('Too many members of other servers are connected here. Try again in a minute.', 30);
			}
		} else {
			if (fromKey !== null && (this.byAddress.get(fromKey) ?? 0) >= this.limits.connectionsPerAddress) {
				throw new TooManyConnections('Too many live connections are open from your network. Close some tabs, or try again in a minute.', 30);
			}
			if (this.connections.size - this.federated >= this.limits.connections) throw new TooManyConnections('The server is busy. Try again in a minute.', 30);
		}
		const conn: Connection = {
			id: crypto.randomUUID(),
			did,
			sessionId,
			community,
			ownDomain,
			addressKey: fromKey,
			app,
			openedAt: Date.now(),
			subs: new Map(),
			keys: new Set(),
			people: 0,
			chars: 0,
			controller: null,
			closed: false
		};
		if (app !== null) {
			this.federated++;
			bump(this.byApp, app, 1);
			if (fromKey !== null) bump(this.byFederatedAddress, fromKey, 1);
		} else if (fromKey !== null) bump(this.byAddress, fromKey, 1);
		this.connections.set(conn.id, conn);
		if (mine) mine.add(conn);
		else this.byDid.set(did, new Set([conn]));
		return conn;
	}

	/** Gives a registered connection its stream and says hello on it. */
	attach(conn: Connection, controller: ReadableStreamDefaultController<Uint8Array>): void {
		conn.controller = controller;
		this.send(conn, sseEvent('hello', encodeWire({ connectionId: conn.id, heartbeatMs: this.limits.heartbeatMs })));
	}

	get(connectionId: string): Connection | undefined {
		return this.connections.get(connectionId);
	}

	/**
	 * Ends a connection and forgets its subscriptions. With a reason, tells the client why first
	 * (`overflow` cannot: its queue is full, so its stream is broken off instead).
	 */
	close(conn: Connection, reason?: EndReason): void {
		if (conn.closed) return;
		conn.closed = true;
		this.connections.delete(conn.id);
		const mine = this.byDid.get(conn.did);
		mine?.delete(conn);
		if (mine?.size === 0) this.byDid.delete(conn.did);
		if (conn.app !== null) {
			this.federated--;
			bump(this.byApp, conn.app, -1);
			if (conn.addressKey !== null) bump(this.byFederatedAddress, conn.addressKey, -1);
		} else if (conn.addressKey !== null) bump(this.byAddress, conn.addressKey, -1);
		for (const sub of [...conn.subs.values()]) this.forget(conn, sub);
		const controller = conn.controller;
		conn.controller = null;
		if (!controller) return;
		try {
			if (reason === 'overflow') controller.error(new Error('This connection fell too far behind.'));
			else {
				if (reason) controller.enqueue(encoder.encode(sseEvent('end', encodeWire({ reason }))));
				controller.close();
			}
		} catch {
			// Already closed by the client going away.
		}
	}

	/**
	 * Ends every stream of a person, or of one of their sessions. `lapsed`: the session ran out
	 * rather than ended, so the client is not told it signed out, and reconnects (and is asked
	 * for a session again).
	 */
	closeFor(did: string, sessionId?: string | null, lapsed = false): void {
		for (const conn of [...(this.byDid.get(did) ?? [])]) {
			if (sessionId == null || conn.sessionId === sessionId) this.close(conn, lapsed ? undefined : 'signedOut');
		}
	}

	/** Closes the streams older than `connectionMaxAgeMs` at `now`; their clients reconnect. Run with each heartbeat. */
	closeAged(now = Date.now()): void {
		for (const conn of [...this.connections.values()]) if (now - conn.openedAt >= this.limits.connectionMaxAgeMs) this.close(conn);
	}

	stats(): { connections: number; subscriptions: number; people: number } {
		let subscriptions = 0;
		for (const conn of this.connections.values()) subscriptions += conn.subs.size;
		return { connections: this.connections.size, subscriptions, people: this.byDid.size };
	}

	stop(): void {
		this.stopped = true;
		clearInterval(this.heartbeat);
		for (const conn of [...this.connections.values()]) this.close(conn, 'stopping');
		for (const w of this.waiters.splice(0)) w();
	}

	/** Bytes `conn`'s reader has not taken yet. */
	private queued(conn: Connection): number {
		const room = conn.controller?.desiredSize;
		return room == null ? 0 : Math.max(0, this.limits.queueMaxBytes - room);
	}

	/**
	 * Enqueues `text` if it fits in the room `conn` has left; if not, the reader is that far
	 * behind and the stream is dropped instead. Whether it was sent.
	 */
	private send(conn: Connection, text: string): boolean {
		const controller = conn.controller;
		if (conn.closed || !controller) return false;
		const bytes = encoder.encode(text);
		// desiredSize is the room left under `queueMaxBytes` (the stream's high-water mark).
		const room = controller.desiredSize;
		if (room !== null && bytes.byteLength > room) {
			this.log.info('realtime: dropping a connection that fell behind', { connection: conn.id });
			this.close(conn, 'overflow');
			return false;
		}
		try {
			controller.enqueue(bytes);
			return true;
		} catch {
			this.close(conn);
			return false;
		}
	}

	// ---- Subscriptions --------------------------------------------------------------------------

	/**
	 * Adds subscriptions to a connection and resolves once each has its first rows, or an error
	 * part, on the stream (or is gone with its connection). Answers the ones refused, with why.
	 */
	async subscribe(conn: Connection, specs: readonly unknown[]): Promise<SubscriptionsResponse['refused']> {
		const refused: SubscriptionsResponse['refused'] = [];
		if (conn.closed) return refused;
		const settled: Promise<void>[] = [];
		for (const raw of specs) {
			const spec = (raw ?? {}) as { id?: unknown; view?: unknown; args?: unknown; users?: unknown };
			const id = typeof spec.id === 'string' && SUBSCRIPTION_ID_RE.test(spec.id) ? spec.id : null;
			if (!id) continue; // Nothing to answer to.
			if (conn.subs.has(id)) {
				refused.push({ id, message: 'That subscription is already open.' });
				continue;
			}
			if (conn.subs.size >= this.limits.subscriptionsPerConnection) {
				refused.push({ id, message: 'Too many live views are open in this tab. Close some and try again.' });
				continue;
			}
			let sub: Sub;
			try {
				if (spec.users !== undefined) {
					const users = userDids(spec.users);
					// Public rows: one run serves everyone who asks for the same people.
					const key = hashKey(subscriptionKey({ users }));
					const chars = users.reduce((n, d) => n + d.length, 0);
					sub = { id, view: null, args: [], users, key, chars, scope: null, hash: null, fresh: true, stale: false, settle: null };
				} else {
					if (!isViewName(spec.view)) throw new BadArgs('There is no such view.');
					const args = viewArgs(spec.view, spec.args);
					// A listing view answers per community, so two apps' streams never share a run.
					const where = LISTING_VIEWS.has(spec.view) ? `${conn.community ?? ''}\u0000` : '';
					// Narrowed to one community on its own domain, so never sharing a run with a stream that is not.
					const own = conn.ownDomain ? `own:${conn.community ?? ''}\u0000` : '';
					const key = hashKey(`${conn.did}\u0000${own}${where}${subscriptionKey({ view: spec.view, args })}`);
					const chars = (args as readonly unknown[]).reduce<number>((n, a) => n + (typeof a === 'string' ? a.length : 8), 0);
					sub = { id, view: spec.view, args, users: null, key, chars, scope: null, hash: null, fresh: true, stale: false, settle: null };
				}
			} catch (error) {
				if (!(error instanceof BadArgs)) throw error;
				refused.push({ id, message: error.message });
				continue;
			}
			const message = this.refusal(conn, sub);
			if (message) {
				refused.push({ id, message });
				continue;
			}
			conn.subs.set(id, sub);
			conn.keys.add(sub.key);
			conn.people += sub.users?.length ?? 0;
			conn.chars += sub.chars;
			this.charsTotal += sub.chars;
			this.freshCount++;
			settled.push(new Promise<void>((r) => (sub.settle = r)));
		}
		if (settled.length > 0) {
			void this.kick();
			await Promise.all(settled);
		}
		return refused;
	}

	/** Why `sub` may not join `conn`, or null. */
	private refusal(conn: Connection, sub: Sub): string | null {
		if (conn.keys.has(sub.key)) return 'That is already live on this connection.';
		if (conn.ownDomain && sub.view) {
			const refused = viewRefusal(sub.view, sub.args, this.insideOf(conn));
			if (refused) return refused;
		}
		if (sub.users && conn.people + sub.users.length > this.limits.usersPerConnection) {
			return `At most ${this.limits.usersPerConnection} people can be live on one connection.`;
		}
		if (conn.chars + sub.chars > this.limits.subscriptionCharsPerConnection) return 'Too many live views are open in this tab. Close some and try again.';
		if (this.charsTotal + sub.chars > this.limits.subscriptionCharsTotal) return 'The server is busy. Try again in a minute.';
		return null;
	}

	unsubscribe(conn: Connection, ids: readonly unknown[]): void {
		for (const id of ids) {
			if (typeof id !== 'string') continue;
			const sub = conn.subs.get(id);
			if (sub) this.forget(conn, sub);
		}
	}

	/** Takes `sub` off `conn` and lets anyone waiting on it go. */
	private forget(conn: Connection, sub: Sub): void {
		if (conn.subs.get(sub.id) !== sub) return;
		conn.subs.delete(sub.id);
		conn.keys.delete(sub.key);
		conn.people -= sub.users?.length ?? 0;
		conn.chars -= sub.chars;
		this.charsTotal -= sub.chars;
		if (sub.fresh) this.freshCount--;
		if (sub.stale) this.staleCount--;
		sub.fresh = false;
		sub.stale = false;
		this.settle(sub);
	}

	private settle(sub: Sub): void {
		const settle = sub.settle;
		sub.settle = null;
		settle?.();
	}

	/** `sub` was answered: no longer fresh or stale. */
	private answered(sub: Sub): void {
		if (sub.fresh) this.freshCount--;
		if (sub.stale) this.staleCount--;
		sub.fresh = false;
		sub.stale = false;
	}

	// ---- Changes ----------------------------------------------------------------------------------

	/** Queues committed changes. Resolves once a pass that includes them has sent its frames. Never rejects. */
	publish(changes: readonly Change[]): Promise<void> {
		if (this.stopped) return Promise.resolve();
		this.pending.push(...changes);
		return this.kick();
	}

	/** A client call is about to commit: passes hold their snapshot until it has published. */
	enterCommit(): void {
		this.committing++;
	}

	exitCommit(): void {
		this.committing = Math.max(0, this.committing - 1);
		if (this.committing === 0) for (const w of this.gateWaiters.splice(0)) w();
	}

	private gateClear(): Promise<void> {
		if (this.committing === 0) return Promise.resolve();
		return Promise.race([new Promise<void>((r) => this.gateWaiters.push(r)), sleep(this.limits.gateWaitMs)]);
	}

	private kick(): Promise<void> {
		const done = new Promise<void>((r) => this.waiters.push(r));
		if (!this.running && !this.scheduled) {
			this.scheduled = true;
			// A macrotask, so changes published in the same burst are taken together.
			setTimeout(() => void this.loop(), 0);
		}
		return done;
	}

	private async loop(): Promise<void> {
		this.scheduled = false;
		if (this.running) return;
		this.running = true;
		try {
			while (!this.stopped && (this.pending.length > 0 || this.freshCount > 0 || this.staleCount > 0 || this.waiters.length > 0)) {
				const changes = this.pending;
				this.pending = [];
				const waiters = this.waiters;
				this.waiters = [];
				await this.gateClear();
				let leftOver = false;
				try {
					leftOver = await this.pass(changes);
				} catch (error) {
					// The database is unreachable, most likely. Keep what was asked and try again shortly;
					// the callers waiting are let go (their writes did commit), and so is every subscribe
					// request still waiting for first rows, with an error part its client will retry.
					this.log.error('realtime: fan-out failed; retrying', { code: errorCode(error) });
					this.pending.unshift(...changes);
					this.failFresh();
					for (const w of waiters) w();
					await sleep(this.limits.retryMs);
					continue;
				}
				for (const w of waiters) w();
				if (leftOver) await sleep(DEFER_PAUSE_MS);
			}
		} finally {
			this.running = false;
		}
	}

	/** Sends every subscription that has not had its first rows an error part, and drops it. */
	private failFresh(): void {
		for (const conn of [...this.connections.values()]) {
			const fresh = [...conn.subs.values()].filter((s) => s.fresh);
			if (fresh.length === 0) continue;
			this.send(conn, sseEvent('rows', `{"subs":[${fresh.map((s) => errorPart(s.id, FAILED)).join(',')}]}`));
			for (const sub of fresh) this.forget(conn, sub);
		}
	}

	/** One pass. Whether it left work for the next. */
	private async pass(changes: readonly Change[]): Promise<boolean> {
		const works = new Map<string, Work>();
		for (const conn of this.connections.values()) {
			for (const sub of conn.subs.values()) {
				const hit =
					sub.fresh ||
					sub.stale ||
					changes.some(
						(c) =>
							(sub.users ? mightAffectUsers(c, sub.users) : affects(c, sub.view!, sub.args, conn.did, sub.scope, conn.community)) ||
							// A group joined or left the community: what an own-domain stream may see moved, whatever the view.
							(conn.ownDomain && !sub.users && c.table === 'community' && c.communityId === conn.community)
					);
				if (!hit) continue;
				const work = works.get(sub.key);
				if (work) work.targets.push({ conn, sub });
				else
					works.set(sub.key, {
						owner: conn.did,
						did: conn.did,
						community: conn.community,
						ownDomain: conn.ownDomain,
						view: sub.view,
						args: sub.args,
						users: sub.users,
						targets: [{ conn, sub }]
					});
			}
		}
		if (works.size === 0) return false;
		const order = takeTurns(works.values());
		let plan: Plan;
		try {
			plan = await this.build(order, false);
		} catch (error) {
			if (!(error instanceof ViewFailed)) throw error;
			plan = await this.build(order, true);
		}
		this.deliver(plan);
		return plan.deferred.length > 0;
	}

	private async run(tx: Db, w: Work): Promise<ViewResult> {
		if (w.users) return runUsers(tx, w.users);
		if (w.ownDomain) {
			// Every run, not only the first: a group may have left the community since.
			const own = this.ownGroups(w.community, w.did);
			const result = await runView(tx, w.view!, w.args as never, w.did, LISTING_VIEWS.has(w.view!) ? own : null);
			return { ...result, rows: withinRows(w.view!, result.rows, (g) => own.includes(g)) };
		}
		const lens = this.lensOf && LISTING_VIEWS.has(w.view!) ? this.lensOf(w.community, w.did) : null;
		return runView(tx, w.view!, w.args as never, w.did, lens);
	}

	/** A community's own groups, for a stream on its own domain. None without a lens: nothing is shown rather than everything. */
	private ownGroups(community: string | null, did: string): readonly string[] {
		return (this.lensOf && community ? this.lensOf(community, did, true) : null) ?? [];
	}

	/** The groups an own-domain connection may touch. */
	ownGroupsOf(conn: Pick<Connection, 'community' | 'did'>): readonly string[] {
		return this.ownGroups(conn.community, conn.did);
	}

	/** Whether a group is one a connection may see: any for most, its community's own on its own domain. */
	insideOf(conn: Pick<Connection, 'ownDomain' | 'community' | 'did'>): (groupDid: string) => boolean {
		if (!conn.ownDomain) return () => true;
		const own = this.ownGroups(conn.community, conn.did);
		return (g) => own.includes(g);
	}

	/**
	 * Runs `order` in one snapshot and lays its answers out in frames. Pipelined (`isolated`
	 * false), a view that raises aborts the transaction, so this throws `ViewFailed` and the caller
	 * builds again isolated: one view at a time, each in a savepoint, a failure costing only its own
	 * subscriptions. Anything else that throws (the database is unreachable) fails the pass.
	 */
	private async build(order: readonly Work[], isolated: boolean): Promise<Plan> {
		const plan: Plan = { frames: new Map(), retained: 0, deferred: [] };
		let failed = false;
		const done = this.db.begin('isolation level repeatable read read only', async (tx) => {
			if (!isolated) {
				for (let i = 0; i < order.length && !failed; i += PIPELINE) {
					const batch = order.slice(i, i + PIPELINE).filter((w) => this.admit(plan, w));
					const results = await Promise.allSettled(batch.map((w) => this.run(tx, w)));
					if (results.some((r) => r.status === 'rejected')) {
						// The transaction is aborted now; ending the callback rolls it back.
						failed = true;
						return;
					}
					results.forEach((r, j) => this.place(plan, batch[j]!, (r as PromiseFulfilledResult<ViewResult>).value));
				}
				return;
			}
			for (const w of order) {
				if (!this.admit(plan, w)) continue;
				let result: ViewResult;
				try {
					result = (await tx.savepoint((sp) => this.run(sp, w))) as ViewResult;
				} catch (error) {
					// If the transaction itself is gone, this throws too and fails the pass.
					await tx`SELECT 1`;
					this.log.warn('realtime: a view failed', { view: w.view ?? 'users', code: errorCode(error) });
					this.failWork(plan, w, FAILED);
					continue;
				}
				this.place(plan, w, result);
			}
		});
		try {
			await done;
		} catch (error) {
			// Postgres.js rejects the transaction with the first query's error even once the
			// callback has returned. If that was a view, build again isolated; if the database is
			// gone, the isolated build fails too, and the pass with it.
			if (failed) throw new ViewFailed();
			throw error;
		}
		if (failed) throw new ViewFailed();
		return plan;
	}

	private frameOf(plan: Plan, conn: Connection): Frame {
		let frame = plan.frames.get(conn);
		if (!frame) plan.frames.set(conn, (frame = { entries: [], bytes: 0 }));
		return frame;
	}

	/**
	 * Whether to run `w` now. Not when nobody is left to send it to; not when this pass has built
	 * all it may (it waits for the next); and not when every frame it would go to is already full
	 * (its subscriptions get an error part: this connection asked for more at once than it can take).
	 */
	private admit(plan: Plan, w: Work): boolean {
		const targets = w.targets.filter(live);
		if (targets.length === 0) return false;
		if (plan.retained >= this.limits.passMaxBytes) {
			plan.deferred.push(...targets);
			return false;
		}
		if (targets.every(({ conn }) => this.frameOf(plan, conn).bytes >= this.rowsMax)) {
			this.failWork(plan, w, TOO_MUCH);
			return false;
		}
		return true;
	}

	/** Every subscription of `w` gets an error part and is dropped once it is sent. */
	private failWork(plan: Plan, w: Work, message: string): void {
		for (const target of w.targets) if (live(target)) this.failEntry(this.frameOf(plan, target.conn), target, message);
	}

	private failEntry(frame: Frame, { conn, sub }: Target, message: string): void {
		const text = errorPart(sub.id, message);
		frame.entries.push({ sub, text, bytes: byteLength(text), after: () => this.forget(conn, sub) });
	}

	/**
	 * Lays one answer out in the frames of the subscriptions it is for. The size of each part is
	 * known before any frame is built: a part larger than a whole queue is an error part
	 * ("too large"), and one that would take a connection's frame for this pass past
	 * `queueMaxBytes` is too ("too much at once", retried by the client), so no frame is ever built
	 * larger than a stream may hold.
	 */
	private place(plan: Plan, w: Work, result: ViewResult): void {
		const json = encodeWire(result.rows);
		const hash = createHash('sha1').update(json).digest('base64');
		const jsonBytes = byteLength(json);
		const max = this.rowsMax;
		let kept = false;
		for (const target of w.targets) {
			if (!live(target)) continue;
			const { sub } = target;
			const frame = this.frameOf(plan, target.conn);
			if (!sub.fresh && sub.hash === hash) {
				frame.entries.push({
					sub,
					text: null,
					bytes: 0,
					after: () => {
						sub.scope = result.scope;
						this.answered(sub);
					}
				});
				continue;
			}
			const prefix = `{"id":${JSON.stringify(sub.id)},"rows":`;
			const bytes = prefix.length + jsonBytes + 1;
			if (bytes > max) {
				this.failEntry(frame, target, TOO_LARGE);
				continue;
			}
			if (frame.bytes + bytes + 1 > max) {
				this.failEntry(frame, target, TOO_MUCH);
				continue;
			}
			frame.entries.push({
				sub,
				text: `${prefix}${json}}`,
				bytes,
				after: () => {
					sub.scope = result.scope;
					sub.hash = hash;
					this.answered(sub);
					this.settle(sub);
				}
			});
			frame.bytes += bytes + 1;
			kept = true;
		}
		if (kept) plan.retained += jsonBytes;
	}

	/**
	 * Sends each connection its frame. Its size is checked first against the room the
	 * connection's reader has left (not enough: the reader is behind, and the stream is dropped)
	 * and against what every stream together may hold (not enough: the streams furthest behind
	 * are dropped until it fits).
	 */
	private deliver(plan: Plan): void {
		let total: number | null = null;
		for (const [conn, frame] of plan.frames) {
			if (conn.closed) continue;
			// Unsubscribed (or replaced under the same ID) while the pass ran.
			const entries = frame.entries.filter((e) => conn.subs.get(e.sub.id) === e.sub);
			const parts = entries.filter((e) => e.text !== null);
			if (parts.length > 0) {
				const bytes = FRAME_OVERHEAD + parts.reduce((n, e) => n + e.bytes, 0) + parts.length - 1;
				total ??= [...this.connections.values()].reduce((n, c) => n + this.queued(c), 0);
				const room = conn.controller?.desiredSize;
				if (room != null && bytes > room) {
					this.log.info('realtime: dropping a connection that fell behind', { connection: conn.id });
					this.close(conn, 'overflow');
					continue;
				}
				total = this.makeRoom(conn, bytes, total);
				if (total === null) continue;
				if (!this.send(conn, sseEvent('rows', `{"subs":[${parts.map((e) => e.text).join(',')}]}`))) continue;
				total += bytes;
			}
			for (const e of entries) e.after();
		}
		for (const target of plan.deferred) {
			if (!live(target) || target.sub.fresh || target.sub.stale) continue;
			target.sub.stale = true;
			this.staleCount++;
		}
	}

	/**
	 * Drops the streams furthest behind until `bytes` more fit under `queueTotalMaxBytes`. The new
	 * total queued, or null if `conn` itself was dropped.
	 */
	private makeRoom(conn: Connection, bytes: number, total: number): number | null {
		if (total + bytes <= this.limits.queueTotalMaxBytes) return total;
		const behind = [...this.connections.values()].map((c) => ({ c, q: this.queued(c) })).sort((a, b) => b.q - a.q);
		for (const { c, q } of behind) {
			if (total + bytes <= this.limits.queueTotalMaxBytes) break;
			this.log.warn('realtime: dropping the stream furthest behind to stay under the memory bound', { connection: c.id });
			this.close(c, 'overflow');
			total -= q;
			if (c === conn) return null;
		}
		return total;
	}
}
