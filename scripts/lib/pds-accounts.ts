/**
 * Makes sure an account the site itself owns exists on a PDS, with the password the caller holds:
 * the service account (`app.<handle domain>`) and the lexicon account (`lexicons.<handle domain>`).
 * `scripts/deploy.ts` runs it against Dog Park's PDS (through `fly proxy`), and the local network
 * (`scripts/atproto-dev/network.mjs`, under Node, which strips the types) against its own, so the
 * same code is proven locally before the owner runs it. Only erasable TypeScript here, for Node.
 */

interface XrpcResult {
	status: number;
	body: Record<string, unknown>;
}

async function xrpc(
	base: string,
	method: 'GET' | 'POST',
	nsid: string,
	opts: { params?: Record<string, string>; body?: unknown; auth?: string } = {}
): Promise<XrpcResult> {
	const url = new URL(`/xrpc/${nsid}`, base);
	for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, v);
	const res = await fetch(url, {
		method,
		headers: {
			...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
			...(opts.auth ? { authorization: opts.auth } : {})
		},
		body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
	});
	const text = await res.text();
	let body: Record<string, unknown> = {};
	try {
		body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
	} catch {
		body = { message: text.slice(0, 200) };
	}
	return { status: res.status, body };
}

/** The DID a handle names on this PDS, or null. */
export async function resolveHandle(base: string, handle: string): Promise<string | null> {
	const res = await xrpc(base, 'GET', 'com.atproto.identity.resolveHandle', { params: { handle } });
	return res.status === 200 && typeof res.body.did === 'string' ? res.body.did : null;
}

export interface SiteAccount {
	/** The handle it must end up with. */
	handle: string;
	/**
	 * The handle it is created under. The PDS refuses a reserved first label (`app` is one) to
	 * createAccount, even with an invite from the admin; com.atproto.admin.updateAccountHandle sets
	 * it. So such an account is created under another, fixed name and renamed.
	 */
	createAs: string;
	email: string;
	password: string;
	/**
	 * The DID an earlier run made for it, if any. An account found under either handle with any
	 * other DID belongs to somebody else (`lexicons` is not a reserved name, and anyone who passes
	 * the sign-up form gets an invite code),
	 * and is never touched: resetting its password would take over a member's account.
	 */
	knownDid?: string;
}

/**
 * Makes sure `account` exists on the PDS at `base` and that its password is `account.password`, and
 * answers its DID. Safe to run again. `adminPassword` is the PDS's admin password (basic auth for
 * com.atproto.admin.*). `onCreated` is told the DID the moment the account is made, before it is
 * renamed, so a caller can keep it (a run stopped between the two then finds it as its own).
 * Passwords are never logged.
 */
export async function ensureAccount(
	base: string,
	adminPassword: string,
	account: SiteAccount,
	opts: { log?: (line: string) => void; onCreated?: (did: string) => void } = {}
): Promise<string> {
	const log = opts.log ?? ((line: string) => console.log(`   ${line}`));
	const admin = `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}`;
	const mine = (did: string, handle: string) => {
		if (did === account.knownDid) return did;
		throw new Error(
			`${handle} already exists as ${did}, which is not the account an earlier run made` +
				`${account.knownDid ? ` (${account.knownDid})` : ''}. Someone else holds that name: nothing was changed.`
		);
	};
	let did = await resolveHandle(base, account.handle);
	if (did) {
		log(`${account.handle} exists: ${mine(did, account.handle)}`);
	} else {
		did = account.createAs !== account.handle ? await resolveHandle(base, account.createAs) : null;
		if (did) {
			log(`${account.createAs} exists from an earlier run: ${mine(did, account.createAs)}`);
		} else if (account.knownDid) {
			throw new Error(`${account.handle} was made earlier as ${account.knownDid}, but neither name resolves now. Look at it by hand before going on.`);
		} else {
			// The PDS requires an invite code for every account (infra/pds/README.md): a one-use code.
			const invite = await xrpc(base, 'POST', 'com.atproto.server.createInviteCode', { auth: admin, body: { useCount: 1 } });
			if (invite.status !== 200) throw new Error(`createInviteCode: ${invite.status} ${String(invite.body.message ?? invite.body.error ?? '')}`);
			const created = await xrpc(base, 'POST', 'com.atproto.server.createAccount', {
				body: { handle: account.createAs, email: account.email, password: account.password, inviteCode: invite.body.code }
			});
			if (created.status !== 200 || typeof created.body.did !== 'string') {
				throw new Error(`createAccount ${account.createAs}: ${created.status} ${String(created.body.error ?? '')} ${String(created.body.message ?? '')}`);
			}
			did = created.body.did;
			opts.onCreated?.(did);
			log(`created ${account.createAs}: ${did}`);
		}
		if (account.createAs !== account.handle) {
			const renamed = await xrpc(base, 'POST', 'com.atproto.admin.updateAccountHandle', { auth: admin, body: { did, handle: account.handle } });
			if (renamed.status !== 200) throw new Error(`updateAccountHandle ${account.handle}: ${renamed.status} ${String(renamed.body.message ?? '')}`);
			log(`renamed to ${account.handle}`);
		}
	}
	// The password the caller holds is the truth: if signing in with it fails, set it.
	const session = await xrpc(base, 'POST', 'com.atproto.server.createSession', { body: { identifier: account.handle, password: account.password } });
	if (session.status !== 200) {
		const reset = await xrpc(base, 'POST', 'com.atproto.admin.updateAccountPassword', { auth: admin, body: { did, password: account.password } });
		if (reset.status !== 200) throw new Error(`updateAccountPassword ${account.handle}: ${reset.status}`);
		log(`password of ${account.handle} set from the value given`);
	}
	return did;
}
