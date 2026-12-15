/**
 * Accepting the operator's terms. Nobody uses the hosted Dog Park without having agreed to the
 * version now in force: new accounts agree on /signup, and everyone else (a Bluesky account's first
 * sign-in, or anyone after the terms change) is sent to /terms/accept.
 *
 * Two places ask, so that no page has to remember to: `handOff` (signing-in.ts), which is the only
 * way to a session on a community's host, and `requireUser` (guards.ts) on the platform. A
 * self-hosted install has no terms here, and is never asked.
 */

import { operator } from './operator.ts';

export { acceptTerms } from './core/terms.ts';

export function needsTerms(account: { termsVersion: string | null }): boolean {
	return operator !== null && account.termsVersion !== operator.terms;
}

/** True when `version`, as a form sent it, is the version now in force. */
export function isCurrentTerms(version: unknown): version is string {
	return operator !== null && version === operator.terms;
}

/** /terms/accept, and where to go from there. */
export function acceptPath(next: { returnTo: string; host?: string; bind?: string }): string {
	return `/terms/accept?${new URLSearchParams({ ...(next.host && next.bind ? { host: next.host, bind: next.bind } : {}), returnTo: next.returnTo })}`;
}
