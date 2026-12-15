/**
 * What happens when an atproto account signs in: its account row is made or brought up to date,
 * and a site admin named in the environment becomes one.
 *
 * The rule that matters: any atproto account may sign in, and a PDS can say anything about its
 * own accounts, so an email it calls "confirmed" is believed only from an issuer in
 * `SignInPolicy.trustedEmailIssuers` (our own PDS and Bluesky's by default). Only a believed email
 * can make someone a site admin through `ADMIN_EMAILS`. A DID in `SITE_ADMIN_DIDS` needs no such
 * trust: the sign-in itself proves the DID.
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

/** True when the identity's email is both confirmed and confirmed by someone we believe. */
export function isEmailTrusted(identity: SignInIdentity, policy: SignInPolicy): boolean {
	if (!identity.emailConfirmed || !normalizeEmail(identity.email)) return false;
	const issuer = normalizeOrigin(identity.issuer);
	return policy.trustedEmailIssuers.some((trusted) => normalizeOrigin(trusted) === issuer);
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
		}
		return { account, created: !existing, promoted };
	});
}
