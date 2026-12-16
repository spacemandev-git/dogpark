/**
 * `/remote/<home host>/<path>`: a member's request here, passed on to the home's `/federation/<path>`
 * in their session there (docs/federation.md, "A member's requests"), and the writes the home hands
 * back made here, as the member, only when they are what the member asked for.
 *
 * The home is somebody else's server, so what goes there and what comes back are both narrowed:
 * only the routes of `FEDERATED_ROUTES`, only the request headers that matter (never a cookie,
 * never the member's address), and only safe response headers (never `set-cookie`). JSON answers
 * stay JSON. Files are served sandboxed, inline only as pictures, video and sound, and everything
 * else as a download, so a home cannot run script on this app's origin.
 */

import {
  FEDERATED_ROUTES,
  FEDERATION_NSID,
  LIMITS,
  matchFederatedRoute,
  serviceDidOf,
  WRITE_WANTED_STATUS,
  WRITES_PER_REQUEST,
  type CompleteWriteRequest,
  type FederatedRoute,
  type MatchedRoute,
} from '@dogpark/shared';
import type { Gateway } from '../../atproto/gateway.ts';
import type { Logger } from '../../context.ts';
import { ApiError, invalid, notFound } from '../../errors.ts';
import { readResponseCapped, readTextCapped } from '../../http/streams.ts';
import { JSON_BODY_MAX_BYTES } from '../../http/validate.ts';
import { checkMemberWrite, groupOfWrite, type AskedFor, type MemberWrite } from '../member-write.ts';
import { HOME_JSON_MAX_BYTES, misbehaved, type HomeClient } from './client.ts';
import type { HomeSessions, Member } from './sessions.ts';
import { TermsNeeded } from './sessions.ts';
import type { FederationStore } from './store.ts';

/** Answers that are files: served sandboxed, and never as anything a browser would run. */
const FILE_ROUTES: ReadonlySet<FederatedRoute> = new Set(['GET /media/:id', 'GET /media/:id/thumb', 'GET /avatars/:id', 'GET /api/embed/image']);
const STREAM_ROUTE: FederatedRoute = 'GET /api/realtime/stream';
const UPLOAD_ROUTE: FederatedRoute = 'POST /api/media';

/** Request headers a home needs. Nothing else goes: no cookie, no address, no user agent. */
const PASSED_REQUEST_HEADERS = ['content-type', 'accept', 'range', 'if-none-match', 'last-event-id'];
/** Response headers of a file worth passing back. */
const PASSED_FILE_HEADERS = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

/** Bytes of an upload passed on before it is cut off: the largest the media routes take, and room for the form. */
const UPLOAD_MAX_BYTES = LIMITS.uploadHardMaxBytes + 1024 * 1024;

export interface ProxyDeps {
  client: HomeClient;
  sessions: HomeSessions;
  store: FederationStore;
  gateway: Pick<Gateway, 'putRecord' | 'deleteRecord' | 'requestJoin' | 'cancelJoinRequest' | 'leaveGroup' | 'respondToInvite' | 'submitReport' | 'deploymentOf'>;
  /** Our own host, never a home here. */
  own: string;
  log: Logger;
  now: () => number;
  /** Counts a call to a home this member has no group of, which makes us ask a host of their choosing. */
  browsing(did: string): void;
}

/** The answer for a member who has not accepted a home's terms in force. */
export function termsAnswer(e: TermsNeeded): Response {
  return Response.json({ error: 'TermsRequired', message: e.message, terms: e.terms, home: e.home }, { status: 403 });
}

const object = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The type a home's file may be shown as here, and whether inline. */
export function fileType(raw: string | null): { type: string; inline: boolean } {
  const type = (raw ?? '').split(';')[0]!.trim().toLowerCase();
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) return { type: 'application/octet-stream', inline: false };
  const [major] = type.split('/');
  const inline = (major === 'image' && !type.includes('svg')) || major === 'video' || major === 'audio';
  // A type that may not be shown is not passed on at all: a download needs none.
  return inline ? { type, inline } : { type: 'application/octet-stream', inline };
}

/** A home's cache rule, kept to this browser. */
function privateCache(raw: string | null): string {
  const age = /max-age=(\d{1,9})/.exec(raw ?? '')?.[1];
  return age && !/no-store|no-cache/.test(raw ?? '') ? `private, max-age=${Math.min(Number(age), 86_400 * 365)}` : 'private, no-store';
}

/** A body that ends a session's tracking when it ends, either way, and drops the home when the browser goes. */
function relay(body: ReadableStream<Uint8Array>, done: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    done();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: finished, value } = await reader.read();
        if (finished) {
          end();
          controller.close();
        } else controller.enqueue(value);
      } catch (e) {
        end();
        controller.error(e);
      }
    },
    async cancel(reason) {
      end();
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

/** Counts an upload as it passes, and stops it past the limit. */
function bounded(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new ApiError('PayloadTooLarge', 'That file is too large.'));
        else controller.enqueue(chunk);
      },
    }),
  );
}

function parseWanted(body: unknown): { id: string; method: unknown; input: unknown } | null {
  const write = object(object(body)?.write);
  if (!write || typeof write.id !== 'string' || !write.id || write.id.length > 200) return null;
  return { id: write.id, method: write.method, input: write.input };
}

async function perform(gateway: ProxyDeps['gateway'], actor: string, write: MemberWrite): Promise<unknown> {
  switch (write.method) {
    case 'putRecord':
      return gateway.putRecord({ actor, ...write.input });
    case 'deleteRecord':
      await gateway.deleteRecord({ actor, ...write.input });
      return null;
    case 'requestJoin':
      return gateway.requestJoin({ actor, ...write.input });
    case 'cancelJoinRequest':
      await gateway.cancelJoinRequest({ actor, ...write.input });
      return null;
    case 'leaveGroup':
      await gateway.leaveGroup({ actor, ...write.input });
      return null;
    case 'respondToInvite':
      return gateway.respondToInvite({ actor, ...write.input });
    case 'submitReport':
      await gateway.submitReport({ actor, ...write.input });
      return null;
  }
}

export interface RemoteRequest {
  member: Member;
  request: Request;
}

/** Passes one request on. Throws `ApiError` (and `TermsNeeded`) for the API's error handler. */
export async function proxyRemote(deps: ProxyDeps, { member, request }: RemoteRequest): Promise<Response> {
  const { client, sessions, store, gateway } = deps;
  const url = new URL(request.url);
  const parts = /^\/remote\/([^/]+)(\/.*)$/.exec(url.pathname);
  if (!parts) throw notFound('That page');
  let named: string;
  try {
    named = decodeURIComponent(parts[1]!);
  } catch {
    throw notFound('That page');
  }
  const home = client.hostOf(named);
  const path = parts[2]!;
  const match: MatchedRoute | null = matchFederatedRoute(request.method, path);
  if (!home || home === deps.own || !match) throw notFound('That page');
  // A HEAD would hold a stream at the home that nobody reads (the home refuses it too).
  if (match.route === STREAM_ROUTE && request.method !== 'GET') throw invalid('Open the live stream with GET.');

  // A home of one of their groups, or one they are looking at whose terms they accepted (or that has none).
  const homes = await store.homesOf(member.did);
  if (!homes.includes(home)) {
    // A session there tells the home who the member is. For a home they have no group of, that
    // happens only from this app's own pages, never because they followed a link from elsewhere
    // or opened one in a new tab.
    if (request.headers.get('sec-fetch-site') !== 'same-origin' || request.headers.get('sec-fetch-mode') === 'navigate') {
      throw new ApiError('Forbidden', `Open ${home} from this app, by looking it up or adding one of its groups.`);
    }
    deps.browsing(member.did);
    const { home: described, service } = await client.describe(home);
    if (described !== home) throw notFound('That page');
    if (service.terms && (await store.termsOf(member.did, home)) !== service.terms.version) throw new TermsNeeded(home, service.terms);
  }

  const headers = new Headers();
  for (const name of PASSED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  // The body: an upload streams through, bounded; anything else is the site's JSON, read and checked.
  let body: BodyInit | undefined;
  let parsed: Record<string, unknown> | null = null;
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  if (hasBody && match.route === UPLOAD_ROUTE) {
    const length = request.headers.get('content-length');
    if (length !== null) headers.set('content-length', length);
    if (Number(length) > UPLOAD_MAX_BYTES) throw new ApiError('PayloadTooLarge', 'That file is too large.');
    body = request.body ? bounded(request.body, UPLOAD_MAX_BYTES) : undefined;
  } else if (hasBody) {
    const text = await readTextCapped(request, JSON_BODY_MAX_BYTES);
    if (text === null) throw new ApiError('PayloadTooLarge', 'That request is too large.');
    if (text.trim()) {
      try {
        parsed = object(JSON.parse(text));
      } catch {
        parsed = null;
      }
      if (!parsed) throw invalid('The request is not valid JSON.');
      headers.set('content-type', 'application/json');
      body = JSON.stringify(parsed);
    }
  }

  // Ended when the browser goes, and when the member signs out here.
  const tracked = sessions.stream(member);
  const signal = AbortSignal.any([request.signal, tracked.signal]);
  const target = `/federation${path}${url.search}`;
  const replayable = !(body instanceof ReadableStream);
  let handedOn = false;
  try {
    const send = async (pathAndQuery: string, init: RequestInit, canRetry: boolean): Promise<Response> => {
      let token = await sessions.token(member, home);
      const withToken = (t: string) => {
        const h = new Headers(init.headers);
        h.set('authorization', `Bearer ${t}`);
        return { ...init, headers: h, signal };
      };
      let res = await client.send(home, pathAndQuery, withToken(token));
      if (res.status === 401 && canRetry) {
        await res.body?.cancel().catch(() => undefined);
        token = await sessions.renew(member, home, token);
        res = await client.send(home, pathAndQuery, withToken(token));
      } else if (res.status === 401) {
        // An upload cannot be sent twice, but the next try should not meet the same dead session.
        void sessions.renew(member, home, token).catch(() => undefined);
      }
      return res;
    };

    let res = await send(target, { method: request.method, headers, body }, replayable);

    // Writes handed back: made here, as the member, only as they asked.
    const allowed = FEDERATED_ROUTES[match.route];
    const asked: AskedFor = { ...match, member: member.did, query: url.searchParams, body: parsed, now: deps.now() };
    for (let n = 0; res.status === WRITE_WANTED_STATUS; n++) {
      const text = await readResponseCapped(res, HOME_JSON_MAX_BYTES).catch(() => null);
      let answer: unknown = null;
      try {
        answer = text ? JSON.parse(text) : null;
      } catch {
        answer = null;
      }
      const wanted = parseWanted(answer);
      if (!wanted || allowed.length === 0) throw misbehaved(home, 'an answer no request leads to');
      const report = (outcome: CompleteWriteRequest) =>
        send(`/xrpc/${FEDERATION_NSID.completeWrite}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(outcome) }, true);

      let write: MemberWrite;
      try {
        if (n >= WRITES_PER_REQUEST) throw new ApiError('UpstreamFailure', 'more writes than one request leads to');
        write = checkMemberWrite(wanted, asked);
        if ((await gateway.deploymentOf(groupOfWrite(write))) !== serviceDidOf(home)) {
          throw new ApiError('UpstreamFailure', 'a group that does not say it lives there');
        }
      } catch (e) {
        // The home asked for something the member did not: nothing is written, and the home is told so.
        const why = e instanceof ApiError ? String((e.cause as Error | undefined)?.message ?? e.message) : 'refused';
        deps.log.warn('federation: a home asked for a write that was refused', { home, route: match.route, why });
        void report({ id: wanted.id, ok: false, error: 'Forbidden', message: 'The member’s app refused this write.' })
          .then((r) => r.body?.cancel())
          .catch(() => undefined);
        throw new ApiError('UpstreamFailure', `The server at ${home} asked for something you did not. Nothing was written.`);
      }

      let outcome: CompleteWriteRequest;
      try {
        outcome = { id: wanted.id, ok: true, result: await perform(gateway, member.did, write) };
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError('UpstreamFailure', 'That could not be saved just now.');
        outcome = { id: wanted.id, ok: false, error: err.code, message: err.message };
      }
      res = await report(outcome);
    }

    if (res.status === 304) {
      await res.body?.cancel().catch(() => undefined);
      const out = new Headers({ 'cache-control': privateCache(res.headers.get('cache-control')) });
      const etag = res.headers.get('etag');
      if (etag) out.set('etag', etag);
      return new Response(null, { status: 304, headers: out });
    }

    const ok = res.status >= 200 && res.status < 300;
    const contentType = res.headers.get('content-type') ?? '';
    if (ok && FILE_ROUTES.has(match.route)) {
      const { type, inline } = fileType(contentType);
      const out = new Headers({
        'content-type': type,
        'content-disposition': inline ? 'inline' : 'attachment',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'",
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': privateCache(res.headers.get('cache-control')),
      });
      for (const name of PASSED_FILE_HEADERS) {
        const value = res.headers.get(name);
        if (value !== null) out.set(name, value);
      }
      handedOn = true;
      return new Response(res.body ? relay(res.body, tracked.done) : null, { status: res.status, headers: out });
    }
    if (ok && match.route === STREAM_ROUTE && contentType.toLowerCase().startsWith('text/event-stream')) {
      handedOn = true;
      return new Response(res.body ? relay(res.body, tracked.done) : null, {
        status: res.status,
        headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' },
      });
    }

    // Everything else is JSON, or nothing: never HTML, never a file.
    const text = await readResponseCapped(res, HOME_JSON_MAX_BYTES).catch(() => null);
    if (text === null) throw misbehaved(home, 'too large');
    const out = new Headers({ 'x-content-type-options': 'nosniff' });
    const retry = res.headers.get('retry-after');
    if (retry && /^\d{1,6}$/.test(retry)) out.set('retry-after', retry);
    if (!text.trim() && (res.status === 204 || ok)) return new Response(null, { status: res.status === 200 ? 204 : res.status, headers: out });
    let json: unknown;
    try {
      if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) throw new Error('not JSON');
      json = JSON.parse(text);
    } catch {
      if (!ok) throw new ApiError('UpstreamFailure', `The server at ${home} could not answer just now (${res.status}).`);
      throw misbehaved(home, 'not JSON');
    }
    if (res.status === 401) {
      // The renewed session was refused too: our sign-in is fine, theirs is not.
      throw new ApiError('UpstreamFailure', `The server at ${home} did not accept your session. Try again.`);
    }
    const code = object(json)?.error;
    if (code === 'SocialUnsupported' || code === 'SocialConsentNeeded') {
      // These speak of the member's sign-in here, which only this app decides: the browser would
      // close its whole session screen on a home's word.
      throw new ApiError('UpstreamFailure', `The server at ${home} could not answer just now (${res.status}).`);
    }
    out.set('content-type', 'application/json; charset=utf-8');
    const status = res.status >= 200 && res.status <= 599 && res.status !== WRITE_WANTED_STATUS ? res.status : 502;
    return new Response(JSON.stringify(json), { status, headers: out });
  } finally {
    if (!handedOn) tracked.done();
  }
}
