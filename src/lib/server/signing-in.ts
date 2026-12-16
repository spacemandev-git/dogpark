/**
 * The steps every way of signing in shares (the OAuth callback, /dev/login, the hand-off and
 * "continue as" on the platform): starting a session on this host, and handing a person on the
 * platform to the community host that sent them.
 */

import { redirect, type Cookies } from '@sveltejs/kit';
import { bindingToken, hashBinding } from './atproto/binding.ts';
import { originOfHost, publicUrl } from './config.ts';
import { clearCookie, readCookie, setCookie } from './cookies.ts';
import { isBindingHash, issueHandoff } from './core/handoff.ts';
import { createSession, deleteSession } from './core/sessions.ts';
import type { Account } from './core/types.ts';
import { sql } from './db/index.ts';
import { communities, customDomainIdOf } from './site.ts';
import { signedOut } from './social/identity/signed-out.ts';
import { acceptPath, needsTerms } from './terms.ts';

/** Where a community's /login asked to be sent back to, checked: a community host here, and a binding hash. */
export interface HandoffTarget {
	host: string;
	binding: string;
	id: string;
	name: string;
	/**
	 * The host is the community's own domain, not one of ours: whoever owns it controls what answers
	 * there, so the pages that send someone there say so (docs/custom-domains.md).
	 */
	ownDomain: boolean;
	/** `<slug>.<platform host>`, where all of a person's things are. */
	platformAddress: string;
}

export function handoffTarget(host: unknown, binding: unknown): HandoffTarget | null {
	if (typeof host !== 'string' || !isBindingHash(typeof binding === 'string' ? binding : null)) return null;
	const site = communities().siteFor(host);
	if (site.kind !== 'community') return null;
	const exact = host.trim().toLowerCase();
	// Only a host the community answers on exactly: the code is bound to it, and the browser's
	// binding cookie lives there.
	if (!site.community.hosts.includes(exact)) return null;
	return { host: exact, binding: binding as string, id: site.community.id, name: site.community.name, ownDomain: customDomainIdOf(exact) !== null, platformAddress: communities().core.subdomainHost(site.community.slug) };
}

/**
 * From a community host to the same page on the platform (`/login`, `/signup`): the browser gets
 * a binding token in this host's cookie, and the platform gets this host and the token's hash.
 * `extra` is whatever else that page reads from its address.
 */
export function sendToPlatform(cookies: Cookies, host: string, path: '/login' | '/signup', returnTo: string, extra: Record<string, string> = {}): never {
	const token = bindingToken(readCookie(cookies, 'handoff'));
	setCookie(cookies, 'handoff', token);
	redirect(303, `${publicUrl}${path}?${new URLSearchParams({ host, bind: hashBinding(token), returnTo, ...extra })}`, { external: true });
}

/**
 * Where to send the browser so it ends up signed in on the community's host: there, with a code
 * made for it, or first to /terms/accept, which comes back here once the person has agreed.
 */
export async function handOff(
	account: Pick<Account, 'id' | 'termsVersion'>,
	target: Pick<HandoffTarget, 'host' | 'binding'>,
	returnTo: string
): Promise<string> {
	if (needsTerms(account)) return acceptPath({ host: target.host, bind: target.binding, returnTo });
	const code = await issueHandoff(sql, { accountId: account.id, host: target.host, bindingHash: target.binding, returnTo });
	return `${originOfHost(target.host)}/auth/handoff?code=${encodeURIComponent(code)}`;
}

/**
 * Starts a session for `account` on this request's host and sets its cookie. A browser that was
 * signed in here as someone else stops being so. Throws `SuspendedError` for a suspended account.
 */
export async function startSession(
	event: { cookies: Cookies; locals: App.Locals; request: Request },
	account: Pick<Account, 'id' | 'isSuspended'>
): Promise<void> {
	const session = await createSession(sql, account, {
		host: event.locals.host,
		domainId: customDomainIdOf(event.locals.host),
		userAgent: event.request.headers.get('user-agent')
	});
	await deleteSession(sql, readCookie(event.cookies, 'session'));
	setCookie(event.cookies, 'session', session.token);
	const previous = event.locals.user;
	if (previous) await signedOut({ did: previous.did, sessionId: previous.sessionId });
}
