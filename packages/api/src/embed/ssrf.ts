/**
 * Fetching a URL a user gave us without letting it reach anything private.
 *
 * Every hop (the first URL and each redirect) is checked: http or https only, no credentials, a
 * usual port, a hostname that is not obviously internal, and every address it resolves to must be
 * public. The connection is then pinned to the checked address: the request goes to the IP
 * literal, with the original `Host` header, and for https Bun's `tls.serverName` keeps SNI and
 * certificate checks on the real hostname. So a DNS answer that changes between the check and the
 * connection (rebinding) cannot redirect the request. Redirects are followed by hand, at most
 * MAX_REDIRECTS, and the whole exchange is bounded in time and in bytes read.
 *
 * `guardedFetch` gives the same checks to the atproto libraries, which call servers named by a
 * person's handle and DID document.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { stopReading } from '../http/streams.ts';

export const USER_AGENT = 'Mozilla/5.0 (compatible; DogParkPreview/1.0; +https://dogpark.space)';
export const MAX_REDIRECTS = 4;
const DNS_TIMEOUT_MS = 3_000;
const DEFAULT_PORTS = new Set(['', '80', '443', '8080', '8443']);
/** Names that only mean something inside a network. Resolution would catch most; this is belt and braces. */
const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];

export class BlockedUrl extends Error {
  override readonly name = 'BlockedUrl';
}

export interface FetchGuard {
  /** Resolves a hostname to addresses. Defaults to the system resolver. */
  resolve?: (hostname: string) => Promise<string[]>;
  /**
   * Lets a test reach its local server: called for a host whose address would otherwise be
   * refused, or whose port is unusual. Never set outside tests.
   */
  allow?: (hostname: string, address: string, port: string) => boolean;
}

// ----- Address classification --------------------------------------------------------------------

function parseIPv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

/** Eight 16-bit groups, or null. Accepts `::` compression and a dotted IPv4 tail. */
export function parseIPv6(text: string): number[] | null {
  let s = text.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    const v4 = parseIPv4(s.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    // Keep a `::` before the tail; drop a single separating colon.
    s = s.slice(0, lastColon + 1);
    if (!s.endsWith('::')) s = s.slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const group = (part: string) => (part === '' ? [] : part.split(':').map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN)));
  const head = group(halves[0]!);
  const rest = halves.length === 2 ? group(halves[1]!) : [];
  const total = head.length + rest.length + tail.length;
  if ([...head, ...rest].some(Number.isNaN)) return null;
  if (halves.length === 1 && total !== 8) return null;
  if (halves.length === 2 && total > 7) return null;
  return [...head, ...new Array<number>(8 - total).fill(0), ...rest, ...tail];
}

function publicIPv4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return false; // this network, private, loopback
  if (a === 100 && b! >= 64 && b! <= 127) return false; // CGNAT 100.64/10
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b! >= 16 && b! <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF assignments, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a! >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function publicIPv6(g: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  if (g.every((x) => x === 0)) return false; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return false; // ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return publicIPv4(embedded); // IPv4-mapped
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return false; // IPv4-compatible (deprecated)
  if (g0 === 0x64 && g1 === 0xff9b) return publicIPv4(embedded) && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0; // NAT64
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return false; // discard-only
  if (g0 === 0x2001 && g1 < 0x200) return false; // IETF protocol assignments, Teredo
  if (g0 === 0x2001 && g1 === 0xdb8) return false; // documentation
  if (g0 === 0x2002) return false; // 6to4: may wrap any IPv4 address
  if (g0 === 0x3fff && g1 < 0x1000) return false; // documentation 3fff::/20, never routed
  if ((g0 & 0xfe00) === 0xfc00) return false; // unique local (Fly's 6PN is fdaa::/16)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return false; // link-local, site-local
  if ((g0 & 0xff00) === 0xff00) return false; // multicast
  return (g0 & 0xe000) === 0x2000; // only global unicast 2000::/3 remains
}

/** Whether an address is on the public internet. Anything unparseable is not. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) {
    const v4 = parseIPv4(address);
    return v4 !== null && publicIPv4(v4);
  }
  if (kind === 6) {
    const v6 = parseIPv6(address);
    return v6 !== null && publicIPv6(v6);
  }
  return false;
}

// ----- URL checks --------------------------------------------------------------------------------

/** Parses and normalizes a link someone posted. Throws `BlockedUrl` for anything we will not fetch. */
export function checkUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length > 2048) throw new BlockedUrl('The link is too long.');
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new BlockedUrl('That is not a link.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedUrl('Only http and https links can be previewed.');
  if (url.username || url.password) throw new BlockedUrl('Links with a user name or password cannot be previewed.');
  url.hash = '';
  return url;
}

async function resolveWithTimeout(resolve: (host: string) => Promise<string[]>, host: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolve(host),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new BlockedUrl('The site could not be found in time.')), DNS_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const systemResolve = async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);

/** The one address to connect to for `url`, after checking every address the name has. */
export async function vetUrl(url: URL, guard: FetchGuard = {}): Promise<string> {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = url.port;
  const literal = isIP(host) !== 0;
  if (!literal && (host === 'localhost' || !host.includes('.') || INTERNAL_SUFFIXES.some((s) => host.endsWith(s)))) {
    if (!guard.allow?.(host, '', port)) throw new BlockedUrl('Links to private networks cannot be previewed.');
  }
  let addresses: string[];
  try {
    addresses = literal ? [host] : await resolveWithTimeout(guard.resolve ?? systemResolve, host);
  } catch (error) {
    if (error instanceof BlockedUrl) throw error;
    throw new BlockedUrl('The site could not be found.');
  }
  if (addresses.length === 0) throw new BlockedUrl('The site could not be found.');
  // Every address must pass, or a name with one public and one private answer could be used.
  for (const address of addresses) {
    const ok = (isPublicAddress(address) && DEFAULT_PORTS.has(port)) || guard.allow?.(host, address, port) === true;
    if (!ok) throw new BlockedUrl('Links to private networks cannot be previewed.');
  }
  // Every address passed, so any will do. IPv4 when the name has one: not every network this runs
  // on routes IPv6, and a connection pinned to one address cannot fall back to the other family.
  return addresses.find((address) => isIP(address) === 4) ?? addresses[0]!;
}

/**
 * A `fetch` for calls to servers named by other people's data: a handle, a DID document, the PDS
 * a member says is theirs. Each request is checked like `safeFetch`'s (public addresses only, and
 * the connection pinned to the address that was checked), and a redirect is never followed, which
 * the atproto libraries ask for themselves on most requests. `trusted` are the hosts of our own
 * configuration (`host` or `host:port`), which may be private and are called as they are.
 */
export interface GuardedFetchOptions {
  /**
   * Send a request body as the stream it is instead of reading it first. For the one caller that
   * passes a member's upload on to another deployment (`federation/app/`), which bounds it itself.
   */
  streamBody?: boolean;
  /**
   * How long a call may take, its whole answer included. Null for none, only for a caller that
   * streams an answer on and bounds it itself. Default `GUARDED_TIMEOUT_MS`.
   */
  timeoutMs?: number | null;
  /**
   * The most bytes of an answer read, counted after it is decompressed; past it the read fails and
   * the connection is dropped. Null for none, as for `timeoutMs`. Default `GUARDED_MAX_BYTES`.
   */
  maxBytes?: number | null;
}

/** Enough for any DID document or handle answer, the most common call. */
export const GUARDED_TIMEOUT_MS = 10_000;
export const GUARDED_MAX_BYTES = 256 * 1024;

export function guardedFetch(trusted: ReadonlySet<string>, guard: FetchGuard = {}, options: GuardedFetchOptions = {}): typeof fetch {
  const timeoutMs = options.timeoutMs === undefined ? GUARDED_TIMEOUT_MS : options.timeoutMs;
  const maxBytes = options.maxBytes === undefined ? GUARDED_MAX_BYTES : options.maxBytes;
  const guarded = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (trusted.has(url.host)) return fetch(request);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TypeError(`Refused to call ${url.protocol} addresses.`);
    let address: string;
    try {
      address = await vetUrl(url, guard);
    } catch {
      throw new TypeError(`Refused to call ${url.host}: it is not a server on the public internet.`);
    }
    const target = new URL(url.href);
    target.hostname = isIP(address) === 6 ? `[${address}]` : address;
    const headers = new Headers(request.headers);
    headers.set('host', url.host);
    // What is sent to another person's server is a small JSON or form body, unless the caller streams an upload.
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const body = !hasBody ? undefined : options.streamBody ? request.body : await request.arrayBuffer();
    const hangUp = new AbortController();
    // The deadline runs on through the body: a server that answers at once and then trickles, or
    // never ends, is cut off all the same.
    const deadline = timeoutMs === null ? null : AbortSignal.timeout(timeoutMs);
    const res = await fetch(target.href, {
      method: request.method,
      headers,
      body,
      ...(options.streamBody && body ? { duplex: 'half' } : {}),
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, hangUp.signal, ...(deadline ? [deadline] : [])]),
      tls: { serverName: url.hostname.replace(/^\[|\]$/g, '') },
    } as RequestInit);
    if (res.status >= 300 && res.status < 400 && request.redirect !== 'manual') {
      // Where it points was not checked, and following it would undo the check that was made.
      hangUp.abort();
      throw new TypeError(`Refused to follow a redirect from ${url.host}.`);
    }
    return bounded(res, url.host, maxBytes, deadline, hangUp);
  };
  return guarded as typeof fetch;
}

/**
 * `res` with its body counted as it is read, after Bun has decompressed it: a few hundred bytes
 * of brotli can stand for gigabytes. Past `maxBytes`, or at the deadline, the read fails and the
 * connection is dropped (Bun drains a cancelled body; only aborting stops it).
 */
function bounded(res: Response, host: string, maxBytes: number | null, deadline: AbortSignal | null, hangUp: AbortController): Response {
  if (!res.body || (maxBytes === null && deadline === null)) return res;
  const reader = res.body.getReader();
  let size = 0;
  let onDeadline: (() => void) | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (!deadline) return;
      onDeadline = () => {
        controller.error(new TypeError(`${host} took too long to answer.`));
        hangUp.abort();
      };
      deadline.addEventListener('abort', onDeadline, { once: true });
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        if (onDeadline) deadline?.removeEventListener('abort', onDeadline);
        controller.close();
        return;
      }
      size += value.byteLength;
      if (maxBytes !== null && size > maxBytes) {
        if (onDeadline) deadline?.removeEventListener('abort', onDeadline);
        hangUp.abort();
        controller.error(new TypeError(`The answer from ${host} was too large.`));
        return;
      }
      controller.enqueue(value);
    },
    cancel() {
      if (onDeadline) deadline?.removeEventListener('abort', onDeadline);
      hangUp.abort();
    },
  });
  // The body is already decoded, so its encoding and length no longer describe it.
  const headers = new Headers(res.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

// ----- Fetching ----------------------------------------------------------------------------------

export interface SafeResponse {
  /** The URL that answered, after redirects. */
  url: URL;
  status: number;
  contentType: string;
  body: Uint8Array;
  /** True when the body was cut off at `maxBytes`. */
  truncated: boolean;
}

export interface SafeFetchOptions extends FetchGuard {
  accept: string;
  maxBytes: number;
  timeoutMs: number;
  /** Stops before reading the body when the content type is not wanted. */
  wantBody?: (contentType: string) => boolean;
  /** Stops instead of following a redirect to a URL the caller handles itself (status 0, empty body). */
  stopAt?: (next: URL) => boolean;
}

export async function safeFetch(start: URL, options: SafeFetchOptions): Promise<SafeResponse> {
  const deadline = AbortSignal.timeout(options.timeoutMs);
  let url = start;
  for (let hop = 0; ; hop++) {
    // Bun's fetch drains the rest of a body after `cancel()`; only aborting closes the connection.
    // So every early stop below aborts, which bounds what a hostile server can make us receive.
    const hangUp = new AbortController();
    const signal = AbortSignal.any([deadline, hangUp.signal]);
    const address = await vetUrl(url, options);
    // Connect to the vetted address itself; the name only travels in Host and SNI.
    const target = new URL(url.href);
    target.hostname = isIP(address) === 6 ? `[${address}]` : address;
    const hostHeader = url.port ? `${url.hostname}:${url.port}` : url.hostname;
    let res: Response;
    try {
      res = await fetch(target.href, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { Host: hostHeader, 'User-Agent': USER_AGENT, Accept: options.accept, 'Accept-Language': 'en' },
        tls: { serverName: url.hostname.replace(/^\[|\]$/g, '') },
      } as RequestInit);
    } catch (error) {
      throw new BlockedUrl(deadline.aborted ? 'The site took too long to answer.' : `The site could not be reached: ${(error as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
      hangUp.abort();
      if (hop >= MAX_REDIRECTS) throw new BlockedUrl('The link redirects too many times.');
      let next: URL;
      try {
        next = checkUrl(new URL(res.headers.get('location')!, url).href);
      } catch {
        throw new BlockedUrl('The link redirects somewhere that cannot be previewed.');
      }
      if (options.stopAt?.(next)) return { url: next, status: 0, contentType: '', body: new Uint8Array(0), truncated: false };
      url = next;
      continue;
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (options.wantBody && !options.wantBody(contentType)) {
      hangUp.abort();
      return { url, status: res.status, contentType, body: new Uint8Array(0), truncated: false };
    }
    const declared = Number(res.headers.get('content-length') ?? '');
    try {
      const { body, truncated } = await readCapped(res, options.maxBytes, Number.isFinite(declared) ? declared : -1);
      return { url, status: res.status, contentType, body, truncated };
    } catch (error) {
      throw new BlockedUrl(deadline.aborted ? 'The site took too long to answer.' : `The site stopped answering: ${(error as Error).message}`);
    } finally {
      hangUp.abort();
    }
  }
}

/** Reads at most `max` bytes. The caller aborts the request afterwards to drop the rest. */
async function readCapped(res: Response, max: number, declared: number): Promise<{ body: Uint8Array; truncated: boolean }> {
  if (!res.body) return { body: new Uint8Array(0), truncated: false };
  const reader = res.body.getReader();
  // Start at the declared size when there is one, so a normal response is read without copying.
  let buffer = new Uint8Array(Math.min(max, declared >= 0 ? declared : 64 * 1024));
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = max - size;
      if (value.length > room) {
        truncated = true;
      }
      const take = value.subarray(0, room);
      if (size + take.length > buffer.length) {
        const grown = new Uint8Array(Math.min(max, Math.max(buffer.length * 2, size + take.length)));
        grown.set(buffer.subarray(0, size));
        buffer = grown;
      }
      buffer.set(take, size);
      size += take.length;
      if (truncated || size >= max) {
        truncated = truncated || !(await isDone(reader));
        break;
      }
    }
  } finally {
    stopReading(reader);
  }
  return { body: buffer.subarray(0, size), truncated };
}

async function isDone(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<boolean> {
  const next = await reader.read();
  return next.done || next.value.length === 0;
}
