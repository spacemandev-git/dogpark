/**
 * Members of other deployments signed in at this home: one session per token, fifteen minutes.
 * Kept in memory only (one process, see CLAUDE.md): a restart forgets them, and each app then asks
 * for a new one with the member's next request. Tokens are kept as their hashes, so the map never
 * holds anything that would let someone in.
 */

import { createHash, randomBytes } from 'node:crypto';

export const SESSION_TTL_MS = 15 * 60_000;
/** Sessions one person may hold at once: a few apps, a few browsers each. The oldest goes first. */
export const SESSIONS_PER_PERSON = 20;

export interface FederationSession {
  did: string;
  handle: string;
  /** Their app, `did:web:<host>`. */
  app: string;
  /** The account server's host, for a block of its host. */
  pdsHost: string;
  /** `fed:<hash>`: the same for each token of one sign-in at one app, so a live stream survives a new token. */
  sessionId: string;
  expiresAt: number;
  /** What their app said to call them, cleaned, and their picture as a path here or empty: their user rows, once they write. */
  displayName: string;
  picture: string;
}

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');

/** The stable session ID of one sign-in: `fed:` keeps it apart from every site session's ID. */
export function federationSessionId(did: string, app: string, client: string): string {
  return `fed:${hash(`${did}\u0000${app}\u0000${client}`)}`;
}

export function createSessions(now: () => number) {
  const byToken = new Map<string, FederationSession>();

  const sweep = () => {
    const at = now();
    for (const [key, session] of byToken) if (session.expiresAt <= at) byToken.delete(key);
  };

  const ending = (pick: (session: FederationSession) => boolean): FederationSession[] => {
    const ended: FederationSession[] = [];
    for (const [key, session] of byToken) {
      if (!pick(session)) continue;
      byToken.delete(key);
      ended.push(session);
    }
    return ended;
  };

  return {
    /** A new session's token, given out once. */
    create(session: Omit<FederationSession, 'expiresAt' | 'sessionId'> & { client: string }): { token: string; session: FederationSession } {
      sweep();
      const { client, ...rest } = session;
      const made: FederationSession = { ...rest, sessionId: federationSessionId(rest.did, rest.app, client), expiresAt: now() + SESSION_TTL_MS };
      const theirs = [...byToken.entries()].filter(([, s]) => s.did === made.did).sort((a, b) => a[1].expiresAt - b[1].expiresAt);
      for (const [key] of theirs.slice(0, Math.max(0, theirs.length - SESSIONS_PER_PERSON + 1))) byToken.delete(key);
      const token = randomBytes(32).toString('base64url');
      byToken.set(hash(token), made);
      return { token, session: made };
    },
    get(token: string): FederationSession | null {
      if (!token || token.length > 128) return null;
      const key = hash(token);
      const session = byToken.get(key);
      if (!session) return null;
      if (session.expiresAt <= now()) {
        byToken.delete(key);
        return null;
      }
      return session;
    },
    /** When the last token of one sign-in ends, or 0 when it holds none. */
    liveUntil(sessionId: string): number {
      let until = 0;
      for (const session of byToken.values()) if (session.sessionId === sessionId) until = Math.max(until, session.expiresAt);
      return until;
    },
    /** Ends one token's session. Answers whether another token still holds the same sign-in. */
    end(token: string): { session: FederationSession | null; others: boolean } {
      const key = hash(token);
      const session = byToken.get(key) ?? null;
      byToken.delete(key);
      const others = !!session && [...byToken.values()].some((s) => s.sessionId === session.sessionId);
      return { session, others };
    },
    /** Ends every session of a person, and answers them. */
    endFor: (did: string) => ending((s) => s.did === did),
    /** Ends every session whose account server is `host` or under it. */
    endForHost: (host: string) => ending((s) => hostUnder(s.pdsHost, host)),
  };
}

export type Sessions = ReturnType<typeof createSessions>;

/** Whether `host` is `blocked` or a name under it: blocking a provider's host blocks its every server. */
export function hostUnder(host: string, blocked: string): boolean {
  return host === blocked || host.endsWith(`.${blocked}`);
}
