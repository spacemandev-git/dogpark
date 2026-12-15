/**
 * How the live gateway acts as a person. The site signs people in and keeps each member's atproto
 * OAuth session (sealed in its own database, refreshed under its own lock); this package never
 * holds a token. The composition root hands the gateway an implementation of `PersonSessions`
 * built on the site's OAuth client (`createPersonSessions` in the webapp's
 * `src/lib/server/social/identity/`).
 *
 * A `PersonSession` is what `host.ts` and `@atproto/lex-space` need of an account: its DID and a
 * fetch handler that sends a request to that account's own PDS, DPoP-bound and authorised as them.
 * Everything a person does goes through it: their records (`com.atproto.repo.*`,
 * `com.atproto.space.*`), service auth (`com.atproto.server.getServiceAuth`, which is how the
 * group host's `getGroupAuth` learns who asks), and calls to the group host proxied by their PDS
 * (`atproto-proxy`).
 */

/** Sends `init` to `path` on the account's PDS (`/xrpc/<nsid>?…`), as that account. */
export type FetchHandler = (path: string, init: RequestInit) => Promise<Response>;

export interface PersonSession {
  readonly did: `did:${string}:${string}`;
  fetchHandler: FetchHandler;
}

export interface PersonSessions {
  /**
   * The person's stored session, refreshed first if it is due. Null when the site holds none for
   * them or it can no longer be used (revoked, or a refresh the PDS refused): they must sign in
   * again. Requests sent through it go only to that person's PDS, through the site's SSRF guard.
   */
  restore(did: string): Promise<PersonSession | null>;
}
