/**
 * Our own PDS's admin API, for invite codes. The PDS always needs one (`PDS_INVITE_REQUIRED=true`):
 * /signup mints one per person who passes Turnstile, and site admins make them at /admin/invites.
 * Both work whenever `PDS_ADMIN_PASSWORD` is set.
 *
 * The admin password is basic auth for `com.atproto.admin.*` and `createInviteCode`; it never
 * leaves the server and is never logged. Nothing here touches SvelteKit, so tests hand in a fake.
 */

export interface PdsInviteUse {
	usedBy: string;
	usedAt: string;
}

export interface PdsInviteCode {
	code: string;
	/** How many accounts it may create in all (the PDS's `available`, which never goes down). */
	useCount: number;
	/** How many it may still create: `useCount` less the uses so far. */
	remaining: number;
	disabled: boolean;
	createdAt: string;
	uses: PdsInviteUse[];
}

/** What the site needs from the PDS. `createPdsAdmin` is the real one. */
export interface PdsAdmin {
	createInviteCode(useCount: number): Promise<string>;
	/** The most recent codes, newest first, up to `limit`. */
	listInviteCodes(limit: number): Promise<PdsInviteCode[]>;
	disableInviteCodes(codes: string[]): Promise<void>;
}

export class PdsAdminError extends Error {
	constructor(
		readonly code: 'not_configured' | 'unreachable' | 'refused',
		message: string,
		options?: { cause?: unknown }
	) {
		super(message, options);
		this.name = 'PdsAdminError';
	}
}

export function createPdsAdmin(options: { pdsUrl: string; adminPassword: string; fetch?: typeof fetch }): PdsAdmin {
	const doFetch = options.fetch ?? fetch;
	const auth = `Basic ${Buffer.from(`admin:${options.adminPassword}`).toString('base64')}`;

	async function call(method: 'GET' | 'POST', nsid: string, opts: { params?: Record<string, string>; body?: unknown } = {}) {
		if (!options.adminPassword) {
			throw new PdsAdminError('not_configured', 'PDS_ADMIN_PASSWORD is not set, so the site cannot make invite codes.');
		}
		const url = new URL(`/xrpc/${nsid}`, options.pdsUrl);
		for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, v);
		let res: Response;
		try {
			res = await doFetch(url, {
				method,
				headers: { authorization: auth, ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) },
				body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
				signal: AbortSignal.timeout(10_000)
			});
		} catch (err) {
			throw new PdsAdminError('unreachable', 'Our PDS could not be reached. Try again in a minute.', { cause: err });
		}
		const text = await res.text();
		let body: Record<string, unknown> = {};
		try {
			body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
		} catch {
			body = {};
		}
		if (!res.ok) {
			const detail = [body.error, body.message].filter((v) => typeof v === 'string').join(': ');
			throw new PdsAdminError('refused', `Our PDS refused ${nsid} (${res.status}${detail ? `, ${detail.slice(0, 200)}` : ''}).`);
		}
		return body;
	}

	return {
		async createInviteCode(useCount) {
			const body = await call('POST', 'com.atproto.server.createInviteCode', { body: { useCount } });
			if (typeof body.code !== 'string' || !body.code) throw new PdsAdminError('refused', 'Our PDS answered without a code.');
			return body.code;
		},

		async listInviteCodes(limit) {
			const out: PdsInviteCode[] = [];
			let cursor: string | undefined;
			while (out.length < limit) {
				const body = await call('GET', 'com.atproto.admin.getInviteCodes', {
					params: { sort: 'recent', limit: String(Math.min(500, limit - out.length)), ...(cursor ? { cursor } : {}) }
				});
				const codes = Array.isArray(body.codes) ? (body.codes as Record<string, unknown>[]) : [];
				for (const c of codes) {
					if (typeof c.code !== 'string') continue;
					const useCount = typeof c.available === 'number' ? c.available : 0;
					const uses = (Array.isArray(c.uses) ? (c.uses as Record<string, unknown>[]) : [])
						.filter((u) => typeof u.usedBy === 'string')
						.map((u) => ({ usedBy: u.usedBy as string, usedAt: typeof u.usedAt === 'string' ? u.usedAt : '' }));
					out.push({
						code: c.code,
						useCount,
						remaining: Math.max(0, useCount - uses.length),
						disabled: c.disabled === true,
						createdAt: typeof c.createdAt === 'string' ? c.createdAt : '',
						uses
					});
				}
				cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : undefined;
				if (!cursor || codes.length === 0) break;
			}
			return out;
		},

		async disableInviteCodes(codes) {
			if (codes.length === 0) return;
			await call('POST', 'com.atproto.admin.disableInviteCodes', { body: { codes, accounts: [] } });
		}
	};
}
