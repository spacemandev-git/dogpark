/**
 * What happens when an atproto account signs in: its account row is made or brought up to date,
 * and a site admin named in the environment becomes one.
 *
 * The rule that matters: any atproto account may sign in, and a PDS can say anything about its
 * own accounts, so an email it calls "confirmed" is believed only from an issuer in
 * `SignInPolicy.trustedEmailIssuers` (our own PDS and Bluesky's by default), and only for an
 * account on one of that issuer's own PDSes (`pdsBelongsToIssuer`). Only a believed email
 * can make someone a site admin through `ADMIN_EMAILS`. A DID in `SITE_ADMIN_DIDS` needs no such
 * trust: the sign-in itself proves the DID.
 *
 * Site admin is worked out again at every sign-in: someone no longer named by either loses it.
 * Someone on the federation block lists (/admin/federation) is refused (`BlockedError`).
 *
 * One transaction, under an advisory lock on the DID, so two sign-ins at once cannot make two rows.
 */

import { inTransaction, type Db } from '../db/client.ts';
import { recordAudit } from './audit.ts';
import type { Account, SignInIdentity, SignInPolicy, SignInResult } from './types.ts';

export function normalizeEmail(email: string | null | undefined): string | null {
	const value = email?.trim().toLowerCase() ?? '';
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

/** `https://Example.com/` and `https://example.com` are the same issuer. */
export function normalizeOrigin(url: string): string {
	try {
		return new URL(url).origin.toLowerCase();
	} catch {
		return url.trim().toLowerCase().replace(/\/+$/, '');
	}
}

/** Bluesky's entryway, whose accounts live on its `*.host.bsky.network` PDSes. */
export const BLUESKY_ISSUER = 'https://bsky.social';

/**
 * Whether the account's PDS is one of the issuer's own. The email comes from the PDS, not the
 * issuer, and any PDS may name any authorization server in its metadata, so a trusted issuer
 * vouches only for its own hosts: the issuer's own origin (our PDS, a self-hosted one), and for
 * Bluesky its `https://*.host.bsky.network` PDSes.
 */
export function pdsBelongsToIssuer(pdsUrl: string | null, issuer: string): boolean {
	if (!pdsUrl) return false;
	const pds = normalizeOrigin(pdsUrl);
	const iss = normalizeOrigin(issuer);
	if (pds === iss) return true;
	if (iss !== BLUESKY_ISSUER) return false;
	try {
		const url = new URL(pds);
		return url.protocol === 'https:' && url.port === '' && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.host\.bsky\.network$/.test(url.hostname);
	} catch {
		return false;
	}
}

/**
 * True when the identity's email is confirmed by an issuer we believe, about an account on that
 * issuer's own PDS.
 */
export function isEmailTrusted(identity: SignInIdentity, policy: SignInPolicy): boolean {
	if (!identity.emailConfirmed || !normalizeEmail(identity.email)) return false;
	const issuer = normalizeOrigin(identity.issuer);
	if (!policy.trustedEmailIssuers.some((trusted) => normalizeOrigin(trusted) === issuer)) return false;
	return pdsBelongsToIssuer(identity.pdsUrl, issuer);
}

/**
 * A site admin blocked this person, or everyone on their account server, at /admin/federation.
 * Those blocks are for people from other deployments, but they keep someone out of this site
 * altogether, so the ordinary sign-in refuses them as well.
 */
export class BlockedError extends Error {
	constructor() {
		super('This account is blocked here.');
		this.name = 'BlockedError';
	}
}

/** Whether the federation block lists name this DID or the host of its PDS (or a host above it). */
async function isBlocked(db: Db, did: string, pdsUrl: string | null): Promise<boolean> {
	let host = '';
	try {
		host = pdsUrl ? new URL(pdsUrl).hostname.toLowerCase() : '';
	} catch {
		host = '';
	}
	const [row] = await db<{ blocked: boolean }[]>`
		SELECT EXISTS (SELECT 1 FROM federation_people WHERE did = ${did} AND blocked_at IS NOT NULL)
			OR EXISTS (
				SELECT 1 FROM federation_blocked_hosts
				WHERE ${host} <> '' AND (host = ${host} OR right(${host}, length(host) + 1) = '.' || host)
			) AS blocked
	`;
	return row?.blocked ?? false;
}

/** The first part of a handle, as a name until the person gives one. */
function nameFromHandle(handle: string | null): string {
	return handle?.split('.')[0] ?? '';
}

export async function completeSignIn(db: Db, identity: SignInIdentity, policy: SignInPolicy): Promise<SignInResult> {
	if (!/^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(identity.did)) throw new Error('That is not a DID.');
	const email = normalizeEmail(identity.email);
	const trusted = isEmailTrusted(identity, policy);
	const issuer = normalizeOrigin(identity.issuer);

	return inTransaction(db, async (tx) => {
		await tx`SELECT pg_advisory_xact_lock(hashtextextended(${'signin:' + identity.did}, 0))`;
		// The operators named by DID are never shut out of their own site by a block.
		if (!policy.adminDids.includes(identity.did) && (await isBlocked(tx, identity.did, identity.pdsUrl))) throw new BlockedError();
		const [existing] = await tx<Account[]>`SELECT id FROM accounts WHERE did = ${identity.did} FOR UPDATE`;

		let [account] = existing
			? await tx<Account[]>`
					UPDATE accounts SET
						handle = ${identity.handle}, pds_url = ${identity.pdsUrl}, issuer = ${issuer},
						email = ${email}, email_verified = ${trusted},
						last_login_at = now(), updated_at = now()
					WHERE id = ${existing.id}
					RETURNING *
				`
			: await tx<Account[]>`
					INSERT INTO accounts (did, handle, pds_url, issuer, email, email_verified, name, last_login_at)
					VALUES (
						${identity.did}, ${identity.handle}, ${identity.pdsUrl}, ${issuer},
						${email}, ${trusted}, ${nameFromHandle(identity.handle)}, now()
					)
					RETURNING *
				`;

		const byEmail = trusted && email !== null && policy.adminEmails.includes(email);
		const byDid = policy.adminDids.includes(identity.did);
		let promoted = false;
		if ((byEmail || byDid) && !account.isSiteAdmin) {
			[account] = await tx<Account[]>`
				UPDATE accounts SET is_site_admin = true, updated_at = now() WHERE id = ${account.id} RETURNING *
			`;
			promoted = true;
			await recordAudit(tx, {
				actorId: null,
				action: 'admin.bootstrap',
				targetAccountId: account.id,
				detail: byDid ? { via: 'did' } : { via: 'email', issuer }
			});
		} else if (!byEmail && !byDid && account.isSiteAdmin) {
			// Taken out of the configuration, or the email is no longer believed: no longer an admin.
			[account] = await tx<Account[]>`
				UPDATE accounts SET is_site_admin = false, updated_at = now() WHERE id = ${account.id} RETURNING *
			`;
			await recordAudit(tx, { actorId: null, action: 'admin.remove', targetAccountId: account.id, detail: {} });
		}
		return { account, created: !existing, promoted };
	});
}
