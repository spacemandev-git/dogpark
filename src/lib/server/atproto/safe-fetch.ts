/**
 * The `fetch` the OAuth client uses for every server a sign-in names. A handle, a DID document and
 * a PDS's metadata can point at any host, including ones inside our own network (Fly's 6PN, the
 * cloud metadata address, the Postgres app). So for any host that is not in our own configuration:
 *
 * - http or https only, no credentials in the URL, the usual ports;
 * - every address the name resolves to must be on the public internet (one private answer is
 *   enough to refuse), and under Bun the connection is pinned to the address that was checked, so
 *   a DNS answer that changes in between cannot redirect it (dev runs Vite under Node, which has
 *   no way to pin; the check still runs there);
 * - redirects are never followed (the library asks for that itself on the requests that matter);
 * - the whole exchange is limited in time, and the body in size.
 *
 * The PDS and PLC directory named in the configuration (`trustedHosts`) are called as they are,
 * which is how the local network on localhost works.
 *
 * The library itself does none of this: `@atproto/oauth-client` takes any `fetch` and uses it as
 * given (the SSRF guard lives in `oauth-client-node`, which does not load under Bun).
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const DEFAULT_PORTS = new Set(['', '80', '443']);
const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp', '.flycast'];
const DNS_TIMEOUT_MS = 3_000;

export interface SafeFetchOptions {
	/** `host` or `host:port` of servers from our own configuration. */
	trustedHosts: Iterable<string>;
	timeoutMs?: number;
	/** Largest body read from a host that is not trusted. */
	maxBytes?: number;
	/** For tests: resolves a hostname. */
	resolve?: (hostname: string) => Promise<string[]>;
	/** For tests: the fetch underneath (Bun's `fetch` also carries `preconnect`, which is never used). */
	fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

// ── address classification ───────────────────────────────────────────────────────────────────

function parseIPv4(text: string): number[] | null {
	const parts = text.split('.');
	if (parts.length !== 4) return null;
	const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
	return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

function parseIPv6(text: string): number[] | null {
	let s = text.toLowerCase();
	const zone = s.indexOf('%');
	if (zone >= 0) s = s.slice(0, zone);
	let tail: number[] = [];
	const lastColon = s.lastIndexOf(':');
	if (s.slice(lastColon + 1).includes('.')) {
		const v4 = parseIPv4(s.slice(lastColon + 1));
		if (!v4) return null;
		tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
		s = s.slice(0, lastColon + 1);
		if (!s.endsWith('::')) s = s.slice(0, -1);
	}
	const halves = s.split('::');
	if (halves.length > 2) return null;
	const group = (part: string) =>
		part === '' ? [] : part.split(':').map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
	const head = group(halves[0]);
	const rest = halves.length === 2 ? group(halves[1]) : [];
	const total = head.length + rest.length + tail.length;
	if ([...head, ...rest].some(Number.isNaN)) return null;
	if (halves.length === 1 && total !== 8) return null;
	if (halves.length === 2 && total > 7) return null;
	return [...head, ...new Array<number>(8 - total).fill(0), ...rest, ...tail];
}

function publicIPv4([a, b, c]: number[]): boolean {
	if (a === 0 || a === 10 || a === 127) return false; // this network, private, loopback
	if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
	if (a === 169 && b === 254) return false; // link-local, cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return false; // private
	if (a === 192 && b === 168) return false; // private
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
	if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
	if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
	if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
	if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
	if (a >= 224) return false; // multicast, reserved, broadcast
	return true;
}

function publicIPv6(g: number[]): boolean {
	const embedded = [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff];
	const zeroTo = (n: number) => g.slice(0, n).every((x) => x === 0);
	if (zeroTo(8)) return false; // ::
	if (zeroTo(7) && g[7] === 1) return false; // ::1
	if (zeroTo(5) && g[5] === 0xffff) return publicIPv4(embedded); // IPv4-mapped
	if (zeroTo(6)) return false; // IPv4-compatible
	if (g[0] === 0x64 && g[1] === 0xff9b) return false; // NAT64: may wrap anything
	if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false; // discard-only
	if (g[0] === 0x2001 && g[1] < 0x200) return false; // IETF assignments, Teredo
	if (g[0] === 0x2001 && g[1] === 0xdb8) return false; // documentation
	if (g[0] === 0x2002) return false; // 6to4: may wrap any IPv4 address
	if (g[0] === 0x3fff && g[1] < 0x1000) return false; // documentation 3fff::/20, never routed
	if ((g[0] & 0xfe00) === 0xfc00) return false; // unique local (Fly's 6PN is fdaa::/16)
	if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return false; // link-local, site-local
	if ((g[0] & 0xff00) === 0xff00) return false; // multicast
	return (g[0] & 0xe000) === 0x2000; // only global unicast 2000::/3 remains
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

// ── fetching ─────────────────────────────────────────────────────────────────────────────────

export class RefusedHostError extends TypeError {
	override readonly name = 'RefusedHostError';
}

const systemResolve = async (host: string): Promise<string[]> =>
	(await lookup(host, { all: true, verbatim: true })).map((r) => r.address);

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new RefusedHostError(message)), ms);
			})
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** The checked address to connect to, or a `RefusedHostError`. */
export async function vetHost(url: URL, resolve = systemResolve): Promise<string> {
	if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RefusedHostError(`Refused ${url.protocol} URL.`);
	if (url.username || url.password) throw new RefusedHostError('Refused a URL with credentials.');
	if (!DEFAULT_PORTS.has(url.port)) throw new RefusedHostError(`Refused port ${url.port} on ${url.hostname}.`);
	const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	const literal = isIP(host) !== 0;
	if (!literal && (host === 'localhost' || !host.includes('.') || INTERNAL_SUFFIXES.some((s) => host.endsWith(s)))) {
		throw new RefusedHostError(`Refused ${host}: not a public name.`);
	}
	let addresses: string[];
	try {
		addresses = literal ? [host] : await withTimeout(resolve(host), DNS_TIMEOUT_MS, `${host} did not resolve in time.`);
	} catch (err) {
		if (err instanceof RefusedHostError) throw err;
		throw new RefusedHostError(`${host} could not be found.`);
	}
	if (addresses.length === 0) throw new RefusedHostError(`${host} could not be found.`);
	for (const address of addresses) {
		if (!isPublicAddress(address)) throw new RefusedHostError(`Refused ${host}: it is not on the public internet.`);
	}
	return addresses.find((address) => isIP(address) === 4) ?? addresses[0];
}

/** Errors the body stream once more than `max` bytes have come through. */
function capBody(res: Response, max: number, abort: () => void): Response {
	if (!res.body) return res;
	let seen = 0;
	const capped = res.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				seen += chunk.byteLength;
				if (seen > max) {
					abort();
					controller.error(new RefusedHostError('The response was larger than allowed.'));
					return;
				}
				controller.enqueue(chunk);
			}
		})
	);
	return new Response(capped, { status: res.status, statusText: res.statusText, headers: res.headers });
}

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

export function createSafeFetch(options: SafeFetchOptions): typeof fetch {
	const trusted = new Set([...options.trustedHosts].map((host) => host.toLowerCase()));
	const timeoutMs = options.timeoutMs ?? 10_000;
	const maxBytes = options.maxBytes ?? 1024 * 1024;
	const inner = options.fetch ?? fetch;

	const safeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);

		if (trusted.has(url.host.toLowerCase())) {
			return inner(new Request(request, { signal }));
		}

		const address = await vetHost(url, options.resolve);
		const hangUp = new AbortController();
		const headers = new Headers(request.headers);
		const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
		let target = url.href;
		const extra: Record<string, unknown> = {};
		if (isBun && url.protocol === 'https:') {
			// Connect to the vetted address; the name still travels in Host and in TLS (SNI and the
			// certificate check), so nothing else about the request changes.
			const pinned = new URL(url.href);
			pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
			target = pinned.href;
			headers.set('host', url.host);
			extra.tls = { serverName: url.hostname };
		}
		const res = await inner(target, {
			method: request.method,
			headers,
			body,
			redirect: 'manual',
			signal: AbortSignal.any([signal, hangUp.signal]),
			...extra
		} as RequestInit);
		if (res.status >= 300 && res.status < 400 && request.redirect !== 'manual') {
			hangUp.abort();
			throw new RefusedHostError(`Refused to follow a redirect from ${url.host}.`);
		}
		return capBody(res, maxBytes, () => hangUp.abort());
	};
	return safeFetch as typeof fetch;
}
