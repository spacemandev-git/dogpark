/**
 * Custom domains' TLS certificates through Fly's Machines API (`/v1/apps/<app>/certificates`): the
 * app adds a hostname to itself and Fly gets a Let's Encrypt certificate for it. And where a
 * domain must point: Fly answers that (`dns_requirements`) with every certificate, the same for
 * every hostname of one app, so it is read from the platform's own certificate.
 *
 * Every call is bounded (a timeout and a cap on the answer) and its answer validated; the token is
 * never logged. Nothing here imports SvelteKit, so a test hands in its own `fetch`.
 */

import {
	CommunityError,
	type CertificateInfo,
	type Certificates,
	type DnsRecord,
	type DomainTarget
} from '@dogpark/communities';

export interface FlyCertificatesOptions {
	token: string;
	app: string;
	/** `https://api.machines.dev`, or `http://_api.internal:4280` from inside Fly's network. */
	apiUrl: string;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 256 * 1024;

/** Fly's certificate as far as we read it. Anything else in the answer is ignored. */
interface FlyCertificate {
	hostname: string;
	/** Fly's words for a person ("Ready", "Awaiting certificates"). Shown, never decided on. */
	status: string;
	/** Fly holds a working certificate for the name. */
	active: boolean;
	rateLimitedUntil: string | null;
	errors: string[];
	acmeChallenge: { name: string; target: string } | null;
	requirements: { a: string[]; aaaa: string[]; cname: string | null };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 255): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => text(x)).filter((x): x is string => x !== null).slice(0, 16) : []);

function parseCertificate(body: unknown): FlyCertificate {
	if (!isObj(body) || !text(body.hostname) || !text(body.status, 64)) throw new Error('Fly answered a certificate it does not describe.');
	const req = isObj(body.dns_requirements) ? body.dns_requirements : {};
	const challenge = isObj(req.acme_challenge) ? req.acme_challenge : null;
	const errors = Array.isArray(body.validation_errors)
		? body.validation_errors
				.map((e) => text(e, 500) ?? (isObj(e) ? text(e.message, 500) : null))
				.filter((e): e is string => e !== null)
				.slice(0, 5)
		: [];
	const held = Array.isArray(body.certificates) ? body.certificates.filter(isObj).filter((c) => c.source === 'fly') : [];
	return {
		hostname: text(body.hostname)!.toLowerCase(),
		status: text(body.status, 64)!,
		active: held.some((c) => c.status === 'active' || (Array.isArray(c.issued) && c.issued.length > 0)),
		rateLimitedUntil: text(body.rate_limited_until, 64),
		errors,
		acmeChallenge: challenge && text(challenge.name) && text(challenge.target) ? { name: text(challenge.name)!, target: text(challenge.target)! } : null,
		requirements: { a: texts(req.a), aaaa: texts(req.aaaa), cname: text(req.cname)?.toLowerCase().replace(/\.$/, '') ?? null }
	};
}

/** What Fly's answer means for us: the table in docs/custom-domains.md, "From the detail object". */
export function certificateInfo(cert: FlyCertificate, now = Date.now()): CertificateInfo {
	const records: DnsRecord[] = [];
	// A wildcard can only be proved by a DNS challenge, so its record is the community's to add.
	if (cert.hostname.startsWith('*.') && cert.acmeChallenge) {
		records.push({ type: 'CNAME', name: cert.acmeChallenge.name, value: cert.acmeChallenge.target });
	}
	const limited = cert.rateLimitedUntil !== null && Date.parse(cert.rateLimitedUntil) > now;
	const state: CertificateInfo['state'] = cert.active ? 'issued' : limited || cert.errors.length > 0 ? 'failed' : 'pending';
	const detail =
		state === 'issued'
			? ''
			: [...cert.errors, ...(limited ? [`Too many failed tries; Fly tries again after ${cert.rateLimitedUntil}.`] : []), ...(state === 'pending' ? [cert.status] : [])]
					.join(' ')
					.slice(0, 500);
	return { state, ...(detail ? { detail } : {}), ...(records.length ? { records } : {}) };
}

export class FlyApiError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'FlyApiError';
	}
}

/** The Machines API, bounded. Answers the parsed JSON, or null for a 404 or an empty body. */
async function call(opts: FlyCertificatesOptions, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
	const doFetch = opts.fetch ?? fetch;
	// A token from `fly tokens create` begins with `FlyV1 ` and is sent as it is; any other is a bearer.
	const authorization = opts.token.startsWith('FlyV1 ') ? opts.token : `Bearer ${opts.token}`;
	const res = await doFetch(`${opts.apiUrl}/v1/apps/${encodeURIComponent(opts.app)}${path}`, {
		method,
		headers: { authorization, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		redirect: 'error',
		signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
	});
	const raw = await readCapped(res);
	if (res.status === 404) return null;
	if (!res.ok) {
		// Fly's error text says what was wrong with the request; it never echoes the token.
		let said = '';
		try {
			const parsed = JSON.parse(raw) as unknown;
			said = (isObj(parsed) && (text(parsed.error, 300) ?? text(parsed.message, 300))) || '';
		} catch {
			// not JSON
		}
		throw new FlyApiError(res.status, `Fly answered ${res.status}${said ? `: ${said}` : ''}`);
	}
	if (!raw) return null;
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		throw new Error('Fly answered something that is not JSON.');
	}
}

async function readCapped(res: Response): Promise<string> {
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_ANSWER_BYTES) {
			await reader.cancel().catch(() => undefined);
			throw new Error('Fly answered more than expected.');
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** `*` in a wildcard host is sent as %2A, as Fly asks. */
const certPath = (host: string) => `/certificates/${encodeURIComponent(host).replace(/\*/g, '%2A')}`;

export function flyCertificates(opts: FlyCertificatesOptions): Certificates {
	const check = async (host: string): Promise<CertificateInfo> => {
		const body = await call(opts, 'GET', certPath(host));
		return body === null ? { state: 'none' } : certificateInfo(parseCertificate(body));
	};
	return {
		async request(host) {
			try {
				const body = await call(opts, 'POST', '/certificates/acme', { hostname: host });
				if (body !== null) return certificateInfo(parseCertificate(body));
			} catch (error) {
				// Asking again for a hostname the app already has: answer what it has.
				if (!(error instanceof FlyApiError && (error.status === 409 || error.status === 422))) throw error;
			}
			return check(host);
		},
		check,
		async remove(host) {
			await call(opts, 'DELETE', certPath(host));
		}
	};
}

/** Custom domains are off here (no FLY_CERTS_TOKEN): nothing is ever requested. */
export function unavailableCertificates(): Certificates {
	const off = () => new CommunityError('domains-disabled', 'Custom domains are not available on this server.');
	return {
		request: async () => {
			throw off();
		},
		check: async () => ({ state: 'none' }),
		remove: async () => undefined
	};
}

/**
 * Where a custom domain must point. Filled from Fly's answer for `platformHost`'s own certificate by
 * `load()` (the scheduler calls it at start and with each certificate refresh); until then, the
 * app's `<app>.fly.dev` name and no addresses, so an apex domain cannot be verified yet.
 */
export function flyDomainTarget(opts: FlyCertificatesOptions & { platformHost: string }): DomainTarget & { load(): Promise<void> } {
	let cnames: string[] = [`${opts.app}.fly.dev`];
	let addresses: string[] = [];
	return {
		get cnames() {
			return cnames;
		},
		get addresses() {
			return addresses;
		},
		async load() {
			const body = await call(opts, 'GET', certPath(opts.platformHost));
			if (body === null) throw new Error(`Fly has no certificate for ${opts.platformHost} on this app, so where domains point is unknown.`);
			const { requirements } = parseCertificate(body);
			const next = [...new Set([...(requirements.cname ? [requirements.cname] : []), `${opts.app}.fly.dev`])];
			cnames = next;
			addresses = [...requirements.a, ...requirements.aaaa];
		}
	};
}
