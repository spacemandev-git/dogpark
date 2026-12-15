/**
 * What /account's "Your handle" section shows: the handle and whether it still works, the
 * communities whose domain the person can take a name on, a name reserved and waiting for them to
 * finish in their own server's settings, and where to go back to.
 *
 * Also the result of the last change, kept for the next page view only: a change ends in a
 * redirect (back from the person's PDS), and its message is too specific to put in a URL.
 */

import type { Community } from '@dogpark/communities';
import { communities } from '../site.ts';
import { onCommunityDomain, remember, resolveCurrentHandle, serverHandleDomains } from './index.ts';
import type { ChangeResult } from './change.ts';

export interface HandleOption {
	communityId: string;
	name: string;
	slug: string;
	accent: string;
	iconVersion: number;
	domain: string;
	/** The name they hold on this domain: their handle, or reserved for them to finish by hand. */
	held: string | null;
}

export interface HandleView {
	current: string | null;
	/** False: their handle does not resolve to them any more. Null: could not tell right now. */
	works: boolean | null;
	/** Why it stopped working, when we know. */
	brokenBecause: string | null;
	options: HandleOption[];
	/** Domains their own server gives handles under, such as `.pack.dogpark.space`. */
	serverDomains: string[];
	/** The first part of their handle, to suggest when they go back. */
	suggestedName: string;
}

const RESOLVE_WAIT_MS = 4_000;

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([p, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), ms)))]);
	} finally {
		clearTimeout(timer);
	}
}

export async function handleView(account: { did: string; handle: string | null; pdsUrl: string | null }): Promise<HandleView> {
	const service = communities();
	const [memberOf, resolved, serverDomains] = await Promise.all([
		service.communitiesOf(account.did),
		withTimeout(
			resolveCurrentHandle(account.did).catch(() => undefined),
			RESOLVE_WAIT_MS
		),
		withTimeout(serverHandleDomains(account.pdsUrl), RESOLVE_WAIT_MS).then((d) => d ?? [])
	]);

	let current = account.handle;
	let works: boolean | null = resolved === undefined ? null : resolved !== null;
	// They changed it somewhere else (their server's settings, another app): show the truth.
	if (resolved && resolved !== current) {
		await remember(account.did, resolved);
		current = resolved;
		works = true;
	}

	let brokenBecause: string | null = null;
	if (works === false && current) {
		const on = onCommunityDomain(current);
		const c = on ? service.byId(on.communityId) : null;
		if (c && on) {
			const member = memberOf.includes(c.id);
			brokenBecause = !member
				? `You are no longer a member of ${c.name}, so its handles are not yours to use.`
				: service.memberHandleDomain(c.id) !== on.host
					? `${c.name} no longer gives handles on ${on.host}.`
					: `${c.name} no longer has this name reserved for you.`;
		} else if (current.includes('.')) {
			brokenBecause = 'The domain it is on no longer points to your account.';
		}
	}

	const options: HandleOption[] = [];
	for (const id of memberOf) {
		const c: Community | null = service.byId(id);
		const domain = service.memberHandleDomain(id);
		if (!c || !domain || c.status !== 'active') continue;
		options.push({
			communityId: c.id,
			name: c.name,
			slug: c.slug,
			accent: c.brand.accent,
			iconVersion: c.brand.iconVersion,
			domain,
			held: service.memberHandle(id, account.did)
		});
	}
	options.sort((a, b) => a.name.localeCompare(b.name));

	return {
		current,
		works,
		brokenBecause,
		options,
		serverDomains,
		suggestedName: (current ?? '').split('.')[0] ?? ''
	};
}

const FLASH_MS = 5 * 60_000;
const flashes = new Map<string, { result: ChangeResult; at: number }>();

/** Keeps a change's result for the next view of /account in this platform session. */
export function flash(sessionId: string, result: ChangeResult): void {
	const now = Date.now();
	for (const [k, v] of flashes) if (now - v.at > FLASH_MS) flashes.delete(k);
	flashes.set(sessionId, { result, at: now });
}

export function takeFlash(sessionId: string): ChangeResult | null {
	const f = flashes.get(sessionId);
	flashes.delete(sessionId);
	return f && Date.now() - f.at <= FLASH_MS ? f.result : null;
}
