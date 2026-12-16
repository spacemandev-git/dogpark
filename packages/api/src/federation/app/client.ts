/**
 * How this app calls another deployment (a home): always `https://<home host>`, always through the
 * guarded fetch (public addresses only, pinned, no redirects). JSON answers are bounded in time and
 * size; streams (live updates, files, uploads) pass through without being held in memory, and stop
 * when the caller's signal does. In development a home may be on a development network
 * (`local-network.ts`); in production never.
 */

import { deploymentHost, FEDERATION_NSID, FEDERATION_VERSION, hostOfService, isHttpUrl, type FederationService, type FederationTerms } from '@dogpark/shared';
import { guardedFetch, type FetchGuard } from '../../embed/ssrf.ts';
import { ApiError } from '../../errors.ts';
import { readResponseCapped } from '../../http/streams.ts';
import { localNetworkGuard } from '../local-network.ts';

/** The most JSON a home's answer may be. */
export const HOME_JSON_MAX_BYTES = 1024 * 1024;
const JSON_TIMEOUT_MS = 15_000;
/** How long a home may take to start answering a stream or a file. */
const HEADERS_TIMEOUT_MS = 30_000;
const DESCRIBE_TTL_MS = 10 * 60_000;
const DESCRIBE_MISS_TTL_MS = 60_000;
const CACHE_MAX = 2_000;

export interface HomeClientOptions {
  /** Outside production: a development network's names are let through. */
  local: boolean;
  now: () => number;
  /** In place of the guarded fetch, for tests with a fake home. */
  fetch?: typeof fetch;
  /** Passed to the guarded fetch, for tests. */
  guard?: FetchGuard;
}

/** A home, as its own host described it. */
export interface Described {
  /** The host its DID names: where everything is asked. */
  home: string;
  service: FederationService;
  /** The community the host first asked belongs to, as that host said, or null. */
  community: string | null;
}

export interface JsonAnswer {
  status: number;
  /** Parsed JSON, or null for an empty answer. */
  body: unknown;
  headers: Headers;
}

export interface HomeClient {
  readonly local: boolean;
  /** A home's host as written by a person or another server, or null when it cannot be one. */
  hostOf(value: string): string | null;
  /** Sends a request and answers as soon as the headers are in; the body is the caller's to read or cancel. */
  send(home: string, path: string, init?: RequestInit): Promise<Response>;
  /** A JSON request, its answer read whole (at most `HOME_JSON_MAX_BYTES`). */
  json(home: string, path: string, init?: RequestInit): Promise<JsonAnswer>;
  /** `describe`, asked at `host` and again at the host it names; only the second answer counts. Cached. */
  describe(host: string): Promise<Described>;
  /** The cached description of `home`, if there is one, without asking. */
  known(home: string): Described | undefined;
}

export const unreachable = (host: string, cause?: unknown) =>
  new ApiError('UpstreamFailure', `We could not reach ${host}. Try again in a while.`, { cause });

export const misbehaved = (host: string, what: string) => new ApiError('UpstreamFailure', `${host} gave an answer we could not use (${what}).`);

const str = (v: unknown): v is string => typeof v === 'string';

function parseTerms(v: unknown): FederationTerms | null | undefined {
  if (v === null) return null;
  const t = (v ?? {}) as Record<string, unknown>;
  // The browser is given these to open, so a page is all they may be.
  if (!str(t.version) || !t.version || t.version.length > 100 || !isHttpUrl(t.url) || !isHttpUrl(t.privacyUrl)) return undefined;
  return { version: t.version, url: t.url, privacyUrl: t.privacyUrl };
}

function parseService(v: unknown): FederationService | null {
  const s = (v ?? {}) as Record<string, unknown>;
  const terms = parseTerms(s.terms);
  if (typeof s.version !== 'number' || !str(s.service) || !str(s.name) || terms === undefined) return null;
  if (s.community !== null && !str(s.community)) return null;
  return { version: s.version, service: s.service, name: s.name.trim().slice(0, 100) || s.service, terms, community: s.community };
}

export function createHomeClient(options: HomeClientOptions): HomeClient {
  const { local, now } = options;
  // Nothing of ours is trusted here: a home is always somebody else's server.
  // No overall limit: answers (files, live streams) are passed on to the browser as they come; `json` bounds its own.
  const outward = options.fetch ?? guardedFetch(new Set(), options.guard ?? localNetworkGuard(local), { streamBody: true, timeoutMs: null, maxBytes: null });
  const described = new Map<string, { value: Promise<Described>; until: number; settled?: Described }>();

  const hostOf = (value: string) => deploymentHost(value, local);

  async function send(home: string, path: string, init: RequestInit = {}): Promise<Response> {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), HEADERS_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, late.signal]) : late.signal;
    const headers = new Headers(init.headers);
    // A home refuses an upload, or a POST with no body, that names no origin: to its web server it
    // looks like a form another site sent (docs/federation.md, "A member's requests").
    headers.set('origin', `https://${home}`);
    try {
      return await outward(`https://${home}${path}`, {
        ...init,
        headers,
        signal,
        redirect: 'manual',
        ...(init.body instanceof ReadableStream ? { duplex: 'half' } : {}),
      } as RequestInit);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      throw unreachable(home, e);
    } finally {
      clearTimeout(timer);
    }
  }

  async function json(home: string, path: string, init: RequestInit = {}): Promise<JsonAnswer> {
    const deadline = AbortSignal.timeout(JSON_TIMEOUT_MS);
    const headers = new Headers(init.headers);
    headers.set('accept', 'application/json');
    const res = await send(home, path, { ...init, headers, signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw unreachable(home);
    }
    let text: string | null;
    try {
      text = await readResponseCapped(res, HOME_JSON_MAX_BYTES);
    } catch (e) {
      throw unreachable(home, e);
    }
    if (text === null) throw misbehaved(home, 'too large');
    if (text === '') return { status: res.status, body: null, headers: res.headers };
    try {
      return { status: res.status, body: JSON.parse(text), headers: res.headers };
    } catch {
      throw misbehaved(home, 'not JSON');
    }
  }

  async function askDescribe(host: string): Promise<FederationService> {
    const out = await json(host, `/xrpc/${FEDERATION_NSID.describe}`);
    if (out.status !== 200) throw unreachable(host);
    const service = parseService(out.body);
    if (!service) throw misbehaved(host, 'no description');
    if (service.version < 1 || service.version > FEDERATION_VERSION) {
      throw new ApiError('UpstreamFailure', `${host} speaks a newer version of this protocol than this app does.`);
    }
    return service;
  }

  async function describeNow(host: string): Promise<Described> {
    const first = await askDescribe(host);
    const home = hostOfService(first.service, local);
    if (!home) throw misbehaved(host, 'its name is not a host');
    // Any host can claim any deployment: only the deployment's own host has the last word.
    const service = home === host ? first : await askDescribe(home);
    if (service.service !== first.service) throw misbehaved(host, 'it names a deployment that does not answer for it');
    return { home, service, community: first.community };
  }

  return {
    local,
    hostOf,
    send,
    json,
    describe(host) {
      const hit = described.get(host);
      if (hit && hit.until > now()) return hit.value;
      if (described.size >= CACHE_MAX) described.clear();
      const value = describeNow(host);
      const entry: { value: Promise<Described>; until: number; settled?: Described } = { value, until: Number.POSITIVE_INFINITY };
      described.set(host, entry);
      value.then(
        (d) => {
          entry.until = now() + DESCRIBE_TTL_MS;
          entry.settled = d;
        },
        () => (entry.until = now() + DESCRIBE_MISS_TTL_MS),
      );
      return value;
    },
    known(home) {
      const hit = described.get(home);
      return hit?.settled?.home === home ? hit.settled : undefined;
    },
  };
}
