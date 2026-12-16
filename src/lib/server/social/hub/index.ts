/**
 * The realtime hub: what signed-in clients read live and do directly, on Postgres. It serves the
 * 28 views of `@dogpark/index` contract.ts over server-sent events (`views.ts`,
 * `fanout.ts`), runs the 13 client calls (`calls.ts`), mounts `/api/realtime/*` (`routes.ts`),
 * and sweeps the chat bookkeeping that has done its job.
 *
 * Wiring (the runtime does it): the index publishes what it commits to `hub.changes`; the hub's
 * own calls commit, then wait for `index.refresh` (so the index's in-memory tables, which the API
 * checks a chat upload against, already hold a chat a client sees), hand pushes to `index.feed`,
 * fan the changes out, and only then answer the caller. A call whose COMMIT may or may not have
 * landed (the connection failed under it) is refreshed and fanned out the same way, then fails.
 * Sign-out everywhere, a ban, or one
 * session's sign-out reach `closeFor`.
 */

import type postgres from 'postgres';
import type { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Logger, Viewer } from '@dogpark/api';
import type { ChatMessageRow, ClientReducerName, ClientReducers, NotificationRow } from '@dogpark/index';
import type { Db } from '../../db/client.ts';
import { CommitUncertain, type Change, type ChangeSink } from '../db/index.ts';
import { runCall, sweepChatBookkeeping } from './calls.ts';
import { Fanout, type FanoutLimits, type LensOf } from './fanout.ts';
import { realtimeRoutes } from './routes.ts';

export { Refused } from './calls.ts';
export { DEFAULT_LIMITS, type FanoutLimits, type LensOf } from './fanout.ts';

/**
 * What the hub needs of the Postgres index (`PgServiceIndex` in `../index/index.ts`), named here
 * by shape so either can be built and tested without the other.
 */
export interface HubIndex {
	/** Resolves once the index's in-memory copy of the tables these changes touched matches the database. */
	refresh(changes: readonly Change[]): Promise<void>;
	/** Hands a stored notification or a sent chat message to the push service. After commit only. */
	feed: { notification(row: NotificationRow): void; chatMessage(row: ChatMessageRow): void };
}

export interface Hub {
	/** Where the index publishes what it committed. Returns at once; never throws into the writer. */
	changes: ChangeSink;
	/** `/api/realtime/*`, mounted by the runtime like the other route parts. */
	routes(auth: AuthMiddleware): Hono<AppEnv>;
	/** Ends every stream of one person (sign-out everywhere, a ban), or one session's; `lapsed`: the client may reconnect. */
	closeFor(did: string, sessionId?: string | null, lapsed?: boolean): void;
	stop(): void;
}

/** The hub, with what tests and diagnostics look at. */
export interface RunningHub extends Hub {
	/** Runs a client call as `did`, as the call route does (commit, refresh, feed, fan out). */
	call<R extends ClientReducerName>(did: string, reducer: R, args: ClientReducers[R]): Promise<void>;
	stats(): { connections: number; subscriptions: number; people: number };
	/** Resolves once everything published so far has been fanned out. */
	settled(): Promise<void>;
}

export interface HubOptions {
	/** The app's root client (not a transaction): each call is its own transaction. */
	db: Db;
	index: HubIndex;
	now: () => number;
	log: Logger;
	limits?: Partial<FanoutLimits>;
	/** How often the chat bookkeeping is swept. An hour by default. */
	sweepEveryMs?: number;
	/**
	 * The groups a community's app lists to a person: its own, and the outside groups they added
	 * there. Read whenever a listing view runs. Without it nothing is narrowed: the runtime always
	 * passes one (which lists nothing on the platform's own site).
	 */
	lensOf?: LensOf;
}

const SWEEP_EVERY_MS = 60 * 60 * 1000;

export function createHub(options: HubOptions): RunningHub {
	const { index, now, log } = options;
	const db = options.db as postgres.Sql;
	if (typeof db.begin !== 'function' || 'savepoint' in db) throw new Error('createHub needs the root client, not a transaction.');
	const fanout = new Fanout(db, log, options.limits, options.lensOf ?? null);

	const sweep = setInterval(() => {
		sweepChatBookkeeping(db, now()).catch((error: unknown) => log.warn('realtime: sweep failed', { error }));
	}, options.sweepEveryMs ?? SWEEP_EVERY_MS);
	(sweep as { unref?: () => void }).unref?.();

	const call = async <R extends ClientReducerName>(did: string, reducer: R, args: ClientReducers[R], within: readonly string[] | null = null): Promise<void> => {
		let gated = false;
		/** Brings the index's copy in line with what a call changed. Never throws: the call has committed (or may have). */
		const refresh = async (changes: readonly Change[]) => {
			if (changes.length === 0) return;
			try {
				await index.refresh(changes);
			} catch (error) {
				// The index tries its read-back again on its own until it lands.
				log.error('realtime: the index did not take a call’s changes', { reducer, error });
			}
		};
		const announce = async (changes: readonly Change[]) => {
			const fannedOut = fanout.publish(changes);
			if (gated) {
				gated = false;
				fanout.exitCommit();
			}
			await fannedOut;
		};
		try {
			let outcome;
			try {
				outcome = await runCall(
					db,
					{
						me: did,
						now: now(),
						within,
						beforeCommit: () => {
							// Once per call, though a call rolled back by a deadlock reaches here again.
							if (gated) return;
							gated = true;
							fanout.enterCommit();
						}
					},
					reducer,
					args
				);
			} catch (error) {
				if (error instanceof CommitUncertain) {
					// It may have been saved: the index and the live views read the database, so let
					// them look. Nothing is pushed for a message that may not exist.
					await refresh(error.changes);
					await announce(error.changes).catch((e: unknown) => log.error('realtime: could not fan out a call’s changes', { reducer, error: e }));
				}
				throw error;
			}
			// The write has committed: from here on nothing may fail the call.
			await refresh(outcome.changes);
			for (const row of outcome.notifications) {
				try {
					index.feed.notification(row);
				} catch (error) {
					log.warn('realtime: push feed failed', { error });
				}
			}
			for (const row of outcome.chatMessages) {
				try {
					index.feed.chatMessage(row);
				} catch (error) {
					log.warn('realtime: push feed failed', { error });
				}
			}
			await announce(outcome.changes);
		} finally {
			if (gated) fanout.exitCommit();
		}
	};

	return {
		changes: {
			publish(changes) {
				try {
					void fanout.publish(changes);
				} catch (error) {
					log.error('realtime: could not queue changes', { error });
				}
			}
		},
		routes: (auth) => realtimeRoutes(fanout, (viewer: Viewer, reducer, args, within) => call(viewer.did, reducer, args, within), auth),
		closeFor: (did, sessionId, lapsed) => fanout.closeFor(did, sessionId, lapsed),
		stop() {
			clearInterval(sweep);
			fanout.stop();
		},
		call,
		stats: () => fanout.stats(),
		settled: () => fanout.publish([])
	};
}
