/**
 * Member handles for the platform's /account page: the change itself (`change.ts`) bound to this
 * deployment, and what the page shows about a person's handle.
 *
 * - `remember` writes the new handle to the accounts row and the social profile at once, so every
 *   community's app shows it on the next request, not after the next sign-in.
 * - `checkAnswer` asks `https://<handle>/.well-known/atproto-did` the way a PDS will, so a domain
 *   whose wildcard is broken is caught before the person's server is asked. Only on an https
 *   deployment; a development one cannot be reached that way.
 * - With `DEV_AUTH=1` there is no OAuth session and no PDS, so the PDS is a stand-in (`devPds`)
 *   that accepts the change, which is all a browser check can exercise without a real network.
 */

import { communities } from '../site.ts';
import { devAuthEnabled, platformUrl, socialEnabled } from '../config.ts';
import { sql } from '../db/index.ts';
import { createSafeFetch } from '../atproto/safe-fetch.ts';
import { isValidHandle } from './syntax.ts';
import { PdsRefusal, type ChangeDeps, type HandlePds } from './change.ts';

const log = (line: string, fields?: Record<string, unknown>) => console.warn(line, fields ?? '');

/** The handle as the app shows it, everywhere, from now. */
export async function remember(did: string, handle: string): Promise<void> {
	const [account] = await sql<{ id: string }[]>`
		UPDATE accounts SET handle = ${handle}, updated_at = now() WHERE did = ${did} RETURNING id
	`;
	if (!account || !socialEnabled) return;
	try {
		const [{ socialRuntime }, { readAccountProfile, syncAccountProfile }] = await Promise.all([
			import('../social/runtime.ts'),
			import('../social/identity/profile.ts')
		]);
		const profile = await readAccountProfile(sql, account.id);
		if (profile) await syncAccountProfile((await socialRuntime()).index, profile, Date.now());
	} catch (error) {
		// The profile catches up on the person's next social request (`identity/profile.ts`).
		log('[handles] could not update the social profile now', { error: error instanceof Error ? error.message : String(error) });
	}
}

const answerFetch = createSafeFetch({ trustedHosts: [], timeoutMs: 8_000, maxBytes: 4096 });

async function checkAnswer(handle: string, did: string): Promise<boolean> {
	const res = await answerFetch(`https://${handle}/.well-known/atproto-did`, { redirect: 'manual' });
	if (!res.ok) return false;
	return (await res.text()).trim() === did;
}

export function changeDeps(): ChangeDeps {
	return {
		communities: communities(),
		...(platformUrl.protocol === 'https:' && !devAuthEnabled ? { checkAnswer } : {}),
		...(devAuthEnabled ? {} : { resolveHandle: resolveCurrentHandle }),
		remember,
		log
	};
}

/**
 * Development only: a PDS that makes the change, standing in for the real call. A name starting
 * `refuse-` is refused and one starting `ask-` behaves like a server that will not grant the
 * permission, so both failure screens can be seen in a browser.
 */
export function devPds(): HandlePds {
	return {
		async updateHandle(handle) {
			if (!devAuthEnabled) throw new Error('The stand-in PDS is for DEV_AUTH only.');
			if (handle.startsWith('refuse-')) throw new PdsRefusal(400, 'HandleNotAvailable');
			if (handle.startsWith('ask-')) throw new PdsRefusal(403, 'needs-permission');
		}
	};
}

/**
 * The handle the person's DID document names now, checked both ways (null when it does not
 * resolve back to them). With `DEV_AUTH=1`, what the accounts row says.
 */
export async function resolveCurrentHandle(did: string): Promise<string | null> {
	if (devAuthEnabled) {
		const [row] = await sql<{ handle: string | null }[]>`SELECT handle FROM accounts WHERE did = ${did}`;
		const handle = row?.handle ?? null;
		// The stand-in for "does it resolve": a name on a community domain must still answer.
		return handle && onCommunityDomain(handle) && communities().handleFor(handle) !== did ? null : handle;
	}
	const { getOAuth } = await import('../atproto/index.ts');
	const oauth = await getOAuth();
	const info = await oauth.client.identityResolver.resolve(did, { noCache: true });
	return info.handle === 'handle.invalid' ? null : info.handle;
}

/** Whether a handle sits directly under a domain some community has, or had and still lists. */
export function onCommunityDomain(handle: string): { communityId: string; host: string } | null {
	const parent = handle.slice(handle.indexOf('.') + 1);
	const service = communities();
	for (const c of service.all()) {
		for (const d of service.core.domains(c.id)) if (d.host === parent) return { communityId: c.id, host: d.host };
	}
	return null;
}

/**
 * The domains the person's account server gives handles under (`describeServer`'s
 * `availableUserDomains`), for "go back to a handle from your server". Empty when it cannot say.
 */
export async function serverHandleDomains(pdsUrl: string | null): Promise<string[]> {
	if (devAuthEnabled) return ['.pack.dogpark.test'];
	if (!pdsUrl || !URL.canParse(pdsUrl)) return [];
	const { PDS_URL } = await import('$app/env/private');
	const fetcher = createSafeFetch({ trustedHosts: [new URL(PDS_URL).host], timeoutMs: 5_000, maxBytes: 64 * 1024 });
	try {
		const res = await fetcher(new URL('/xrpc/com.atproto.server.describeServer', pdsUrl), { headers: { accept: 'application/json' } });
		if (!res.ok) return [];
		const json = (await res.json()) as { availableUserDomains?: unknown };
		const list = Array.isArray(json.availableUserDomains) ? json.availableUserDomains : [];
		return list
			.filter((d): d is string => typeof d === 'string' && /^\.[a-z0-9.-]{3,200}$/.test(d))
			.slice(0, 5);
	} catch {
		return [];
	}
}

export { isValidHandle };
