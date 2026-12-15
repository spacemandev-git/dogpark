/**
 * The shapes shared by everything on the server. Rows come back from Postgres.js in camelCase
 * (see `db/client.ts`), so `Account` matches the columns of `migrations/0001_accounts.sql`.
 */

export interface Account {
	id: string;
	did: string;
	handle: string | null;
	pdsUrl: string | null;
	issuer: string | null;
	email: string | null;
	emailVerified: boolean;
	name: string;
	bio: string | null;
	avatarVersion: number;
	avatarVersionMax: number;
	isSiteAdmin: boolean;
	isSuspended: boolean;
	suspendedAt: Date | null;
	suspendedBy: string | null;
	suspendReason: string | null;
	/** The version of the operator's terms the person accepted (`terms.ts`), and when. */
	termsVersion: string | null;
	termsAcceptedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	lastLoginAt: Date | null;
}

/** The signed-in person as every page sees them (`event.locals.user`, `page.data.user`). */
export interface SessionUser {
	id: string;
	did: string;
	handle: string | null;
	name: string;
	email: string | null;
	emailVerified: boolean;
	isSiteAdmin: boolean;
	avatarVersion: number;
	termsVersion: string | null;
	/**
	 * The `sessions` row this request came with: tells one browser from another (the social API's
	 * viewer carries it). An ID, not the cookie's token, so it is no credential.
	 */
	sessionId: string;
}

/** What a PDS told us about the account that just signed in. */
export interface SignInIdentity {
	did: string;
	handle: string | null;
	pdsUrl: string | null;
	/** Origin of the OAuth authorization server that vouched for this sign-in. */
	issuer: string;
	email: string | null;
	/** The PDS's own claim. Whether we believe it depends on the issuer: see `SignInPolicy`. */
	emailConfirmed: boolean;
}

export interface SignInPolicy {
	/** Issuer origins whose `emailConfirmed` is believed, lowercase, no trailing slash. */
	trustedEmailIssuers: string[];
	/** Lowercase emails that become site admin on a trusted, verified sign-in. */
	adminEmails: string[];
	/** DIDs that become site admin when they sign in. A DID is proven by the sign-in itself. */
	adminDids: string[];
}

export interface SignInResult {
	account: Account;
	/** True if this sign-in made the account row. */
	created: boolean;
	/** True if this sign-in made the account a site admin (`ADMIN_EMAILS`, `SITE_ADMIN_DIDS`). */
	promoted: boolean;
}
