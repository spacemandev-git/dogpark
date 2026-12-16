/**
 * Writes handed back (docs/federation.md, "Writes"). A member of another deployment is served by
 * this home's own routes, which write through the gateway as that member. Only their own app can
 * act at their account server, so for such a request the gateway below does not write: it holds
 * the route where it is, answers the request `202 { write }`, and goes on when the app says how the
 * write went (`completeWrite`), with the answer the route then gives, or the next write.
 *
 * The app's answer is believed as little as possible: a record's URI is worked out from the
 * request, and after a join or an accepted invite the group host is asked whether the person is a
 * member. A write the app never answers fails the request after 30 seconds.
 *
 * Which request a gateway call belongs to comes from `AsyncLocalStorage`; the wrapped gateway is
 * only ever given to the app that serves `/federation/`, so no ordinary request meets it.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import {
  MEMBER_WRITES,
  recordUri,
  WRITE_WANTED_STATUS,
  WRITES_PER_REQUEST,
  type ApiErrorCode,
  type CompleteWriteRequest,
  type MemberWriteMethod,
  type SpaceRef,
  type WriteWanted,
} from '@dogpark/shared';
import type { Gateway, WrittenRecord } from '../../atproto/gateway.ts';
import { ApiError, forbidden } from '../../errors.ts';
import type { FederationSession } from './sessions.ts';

/** How long a home holds a request open for its write. */
export const WRITE_WAIT_MS = 30_000;
/** Writes one person may have waiting at once, across their requests. */
export const OPEN_WRITES_PER_PERSON = 6;

/** One federated request, from its start to its answer. */
export interface Flight {
  session: FederationSession;
  /** Writes it has asked for so far. */
  asked: number;
  /** The route's own answer, when it comes. */
  done: Promise<Response>;
  /** A write asked for while nobody was listening yet. */
  unannounced: PendingWrite | null;
  listener: ((write: PendingWrite) => void) | null;
}

interface PendingWrite {
  id: string;
  flight: Flight;
  method: MemberWriteMethod;
  input: Record<string, unknown>;
  settle(answer: CompleteWriteRequest): void;
  fail(error: ApiError): void;
}

const MEMBER_WRITE_SET: ReadonlySet<string> = new Set(MEMBER_WRITES);
/** Things a visitor's request may ask that touch only their own app: nothing to do here. */
const NOTHING_TO_DO: ReadonlySet<string> = new Set(['welcome', 'putProfile', 'deleteProfile']);
/** Writes made without an actor, as the service account; never on a visitor's request. */
const SERVICE_WRITES: ReadonlySet<string> = new Set(['deleteGroupForCommunity']);
/** Codes the app may answer a failed write with. Anything else is the group host failing. */
const KNOWN_FAILURES: ReadonlySet<ApiErrorCode> = new Set(['InvalidRequest', 'Forbidden', 'NotFound', 'Conflict', 'RateLimited', 'SpacesUnsupported', 'UpstreamFailure']);

const CID_RE = /^[a-z2-7]{8,128}$/;

/** Plain text of at most 300 characters, for a message another server wrote. */
function plainMessage(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 300) : '';
  return text || 'That could not be done just now.';
}

export function createHandBack() {
  const storage = new AsyncLocalStorage<Flight>();
  const pending = new Map<string, PendingWrite>();

  const openWritesOf = (did: string) => [...pending.values()].filter((w) => w.flight.session.did === did).length;

  const announce = (write: PendingWrite) => {
    const { flight } = write;
    const listener = flight.listener;
    if (listener) {
      flight.listener = null;
      listener(write);
    } else flight.unannounced = write;
  };

  /** Asks the member's app to make `method`, and waits for its answer. */
  const askApp = (flight: Flight, method: MemberWriteMethod, input: Record<string, unknown>): Promise<CompleteWriteRequest> => {
    flight.asked++;
    if (flight.asked > WRITES_PER_REQUEST) return Promise.reject(new ApiError('Conflict', 'That needs more writes than one request may make.'));
    if (openWritesOf(flight.session.did) >= OPEN_WRITES_PER_PERSON) {
      return Promise.reject(new ApiError('RateLimited', 'Too many of your posts are still being written. Wait a moment and try again.'));
    }
    return new Promise<CompleteWriteRequest>((resolve, reject) => {
      const id = randomBytes(18).toString('base64url');
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        reject(new ApiError('UpstreamFailure', 'Your app did not say whether that was written. It may still show up in a moment.'));
      }, WRITE_WAIT_MS);
      timer.unref?.();
      const write: PendingWrite = {
        id,
        flight,
        method,
        input,
        settle: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
        fail: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      pending.set(id, write);
      announce(write);
    });
  };

  const failure = (answer: CompleteWriteRequest): ApiError | null => {
    if (answer.ok) return null;
    const code = KNOWN_FAILURES.has(answer.error as ApiErrorCode) ? (answer.error as ApiErrorCode) : 'UpstreamFailure';
    return new ApiError(code, plainMessage(answer.message));
  };

  /** Whether the group host has `did` among the group's members: the app's word is not enough. */
  const memberAtHost = async (gateway: Gateway, groupDid: string, did: string): Promise<boolean> => {
    const state = await gateway.readGroup(groupDid);
    return !!state?.members.some((m) => m.did === did);
  };

  const notAdmitted = () => new ApiError('UpstreamFailure', 'Your app said you joined, but the group has not let you in. Try again in a moment.');

  /** The member write, handed to their app, and what the route is told came of it. */
  const handBackWrite = async (gateway: Gateway, flight: Flight, method: MemberWriteMethod, args: Record<string, unknown>): Promise<unknown> => {
    const { actor, ...rest } = args;
    // Routes act as the viewer; anything else is a bug that must not reach the member's app.
    if (actor !== flight.session.did) throw forbidden();
    // What goes to the app is plain JSON, as it will see it.
    const input = JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
    const answer = await askApp(flight, method, input);
    const failed = failure(answer);
    if (failed) throw failed;
    const result = answer.ok ? answer.result : null;
    switch (method) {
      case 'putRecord': {
        const { space, collection, rkey } = rest as { space: SpaceRef; collection: string; rkey: string };
        const cid = result && typeof result === 'object' && typeof (result as { cid?: unknown }).cid === 'string' ? (result as { cid: string }).cid : '';
        // Where the record went follows from the request; the app only says it is done.
        const written: WrittenRecord = { uri: recordUri({ ...space, repo: flight.session.did, collection, rkey }), cid: CID_RE.test(cid) ? cid : '' };
        return written;
      }
      case 'requestJoin': {
        const groupDid = String(rest.groupDid);
        const member = await memberAtHost(gateway, groupDid, flight.session.did);
        if (result === 'admitted' && !member) throw notAdmitted();
        return member ? 'admitted' : 'pending';
      }
      case 'respondToInvite': {
        if (rest.accept !== true) return 'declined';
        if (!(await memberAtHost(gateway, String(rest.groupDid), flight.session.did))) throw notAdmitted();
        return 'admitted';
      }
      default:
        return undefined;
    }
  };

  return {
    /** The gateway the federated app is built with. Outside a federated request it is `gateway` itself. */
    wrap(gateway: Gateway): Gateway {
      return new Proxy(gateway, {
        get(target, prop, receiver) {
          const value: unknown = Reflect.get(target, prop, receiver);
          if (typeof prop !== 'string' || typeof value !== 'function') return value;
          const call = value as (...args: unknown[]) => unknown;
          return (...args: unknown[]) => {
            const flight = storage.getStore();
            if (!flight) return call.apply(target, args);
            if (NOTHING_TO_DO.has(prop)) return Promise.resolve(prop === 'putProfile' ? { uri: '', cid: '' } : undefined);
            if (MEMBER_WRITE_SET.has(prop)) return handBackWrite(target, flight, prop as MemberWriteMethod, (args[0] ?? {}) as Record<string, unknown>);
            const first = args[0];
            // Every other call made as somebody runs a group: that is done in the group's own app.
            if (SERVICE_WRITES.has(prop) || (first !== null && typeof first === 'object' && 'actor' in first)) {
              return Promise.reject(forbidden('That is done in the group’s own app.'));
            }
            return call.apply(target, args);
          };
        },
      });
    },

    /** Runs `serve` as a federated request of `session`, and answers with its response or its first write. */
    start(session: FederationSession, serve: () => Response | Promise<Response>): Promise<Response> {
      const flight: Flight = { session, asked: 0, done: Promise.resolve(null as unknown as Response), unannounced: null, listener: null };
      flight.done = storage.run(flight, () => Promise.resolve().then(serve));
      return answerOf(flight);
    },

    /**
     * `completeWrite` from `session`: settles the write `id` and answers what the request then
     * gives. Null when there is no such write for this session (another session's included, so an
     * ID found elsewhere cannot be used).
     */
    complete(session: FederationSession, answer: CompleteWriteRequest): Promise<Response> | null {
      const write = pending.get(answer.id);
      if (!write || write.flight.session.did !== session.did || write.flight.session.sessionId !== session.sessionId) return null;
      pending.delete(answer.id);
      write.settle(answer);
      return answerOf(write.flight);
    },

    /** Fails every waiting write of sessions that ended (a block, a sign-out). */
    endFor(sessionIds: ReadonlySet<string>): void {
      for (const write of [...pending.values()]) {
        if (!sessionIds.has(write.flight.session.sessionId)) continue;
        pending.delete(write.id);
        write.fail(new ApiError('AuthRequired', 'Your session here has ended.'));
      }
    },
  };

  function answerOf(flight: Flight): Promise<Response> {
    const next = flight.unannounced;
    if (next) {
      flight.unannounced = null;
      return Promise.resolve(wanted(next));
    }
    return new Promise<Response>((resolve) => {
      const listener = (write: PendingWrite) => resolve(wanted(write));
      flight.listener = listener;
      const finish = (response: Response) => {
        // A later wait of the same request may have put its own listener there.
        if (flight.listener === listener) flight.listener = null;
        resolve(response);
      };
      flight.done.then(finish, () => finish(Response.json({ error: 'InternalError', message: 'Something went wrong.' }, { status: 500 })));
    });
  }

  function wanted(write: PendingWrite): Response {
    const body: WriteWanted = { write: { id: write.id, method: write.method, input: write.input } };
    return Response.json(body, { status: WRITE_WANTED_STATUS, headers: { 'Cache-Control': 'no-store' } });
  }
}

export type HandBack = ReturnType<typeof createHandBack>;
