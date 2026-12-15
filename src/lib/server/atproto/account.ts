/**
 * What we ask an account's PDS once someone has signed in, through their DPoP-bound OAuth session:
 * their email and whether it is confirmed (`com.atproto.server.getSession`), and, on our own PDS,
 * sending and checking the email confirmation code.
 *
 * Where the issuer comes from matters more than anything else here, because whether an email is
 * believed (and so whether an old profile can be claimed) depends on it. It is the `iss` of the
 * session's token set, which `@atproto/oauth-client` fills from the authorization server that
 * issued the tokens, after checking (`OAuthServerAgent.verifyIssuer`, on every code exchange and
 * every refresh) that the account's DID document names a PDS whose protected-resource metadata
 * names exactly that authorization server. It never comes from anything the person typed or from
 * the callback's query string (the library also refuses a callback whose `iss` differs).
 */

import * as v from 'valibot';
import { normalizeOrigin } from '../core/signin.ts';
import type { SignInIdentity } from '../core/types.ts';

/** The parts of `OAuthSession` used here, so tests can stand in for it. */
export interface AccountSession {
	readonly did: string;
	fetchHandler(pathname: string, init?: RequestInit): Promise<Response>;
	getTokenInfo(refresh?: boolean | 'auto'): Promise<{ iss: string; aud: string; scope: string }>;
}

export class PdsError extends Error {
	constructor(
		readonly status: number,
		readonly code: string | null,
		message: string
	) {
		super(message);
		this.name = 'PdsError';
	}
}

const getSessionSchema = v.object({
	did: v.pipe(v.string(), v.maxLength(253)),
	handle: v.optional(v.pipe(v.string(), v.maxLength(253))),
	email: v.optional(v.pipe(v.string(), v.maxLength(320))),
	emailConfirmed: v.optional(v.boolean())
});

export interface AccountFacts {
	/** Null when the PDS did not share it (no email scope granted, or no email on the account). */
	email: string | null;
	emailConfirmed: boolean;
	/** The handle the PDS reports; not verified, so not used for anything but display fallbacks. */
	handle: string | null;
}

/**
 * One XRPC call. A procedure without input (`requestEmailConfirmation`) is a POST with no body at
 * all: the PDS refuses one that sends `{}`.
 */
async function xrpc(
	session: AccountSession,
	nsid: string,
	call: { method: 'GET' } | { method: 'POST'; body?: unknown } = { method: 'GET' }
): Promise<unknown> {
	const body = call.method === 'POST' && call.body !== undefined ? JSON.stringify(call.body) : undefined;
	const res = await session.fetchHandler(`/xrpc/${nsid}`, {
		method: call.method,
		headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
		body
	});
	const text = await res.text();
	if (text.length > 64 * 1024) throw new PdsError(res.status, null, `${nsid}: the answer was too large.`);
	let json: unknown = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		// Not JSON; the status says enough.
	}
	if (!res.ok) {
		const code = json && typeof json === 'object' && typeof (json as { error?: unknown }).error === 'string'
			? ((json as { error: string }).error.slice(0, 100))
			: null;
		throw new PdsError(res.status, code, `${nsid} failed with ${res.status}${code ? ` (${code})` : ''}.`);
	}
	return json;
}

export async function readAccount(session: AccountSession): Promise<AccountFacts> {
	const parsed = v.safeParse(getSessionSchema, await xrpc(session, 'com.atproto.server.getSession'));
	if (!parsed.success) throw new PdsError(502, null, 'The PDS answered getSession with something unexpected.');
	if (parsed.output.did !== session.did) throw new PdsError(502, null, 'The PDS answered for another account.');
	const email = parsed.output.email?.trim().toLowerCase() || null;
	return {
		email,
		// "Confirmed" means nothing without an address to go with it.
		emailConfirmed: email !== null && parsed.output.emailConfirmed === true,
		handle: parsed.output.handle ?? null
	};
}

/**
 * The identity `completeSignIn` takes. `verifiedHandle` is the handle resolved from the DID and
 * checked both ways (or null if it does not check out).
 */
export async function identityFor(
	session: AccountSession,
	facts: AccountFacts,
	verifiedHandle: string | null
): Promise<SignInIdentity> {
	const info = await session.getTokenInfo(false);
	return {
		did: session.did,
		handle: verifiedHandle,
		pdsUrl: normalizeOrigin(info.aud),
		issuer: normalizeOrigin(info.iss),
		email: facts.email,
		emailConfirmed: facts.emailConfirmed
	};
}

/** Whether the session's granted scope lets us send and check confirmation codes. */
export async function canManageEmail(session: AccountSession): Promise<boolean> {
	const { scope } = await session.getTokenInfo(false);
	return scopeAllowsEmailManage(scope);
}

/** `account:email?action=manage`, in either of the spellings the scope syntax allows. */
export function scopeAllowsEmailManage(scope: string): boolean {
	return scope.split(' ').some((item) => {
		const [resource, query = ''] = item.split('?', 2);
		const params = new URLSearchParams(query);
		const attr = resource === 'account:email' ? 'email' : resource === 'account' ? params.get('attr') : null;
		return attr === 'email' && params.getAll('action').includes('manage');
	});
}

export async function requestEmailConfirmation(session: AccountSession): Promise<void> {
	await xrpc(session, 'com.atproto.server.requestEmailConfirmation', { method: 'POST' });
}

export async function confirmEmail(session: AccountSession, email: string, token: string): Promise<void> {
	await xrpc(session, 'com.atproto.server.confirmEmail', { method: 'POST', body: { email, token } });
}
