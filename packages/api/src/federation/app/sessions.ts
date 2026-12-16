/**
 * A member's sessions at other deployments (docs/federation.md, "Session"), in memory: one per
 * member, site session and home. The member's account server vouches for them with a token for
 * that home alone; the home answers with a session of a quarter of an hour, renewed here before it
 * ends and once more when the home says it has. One renewal at a time per session, so a page that
 * makes ten requests at once makes one `createSession`.
 *
 * The `client` the home is told is kept for one site session (a keyed hash of it), so a live stream
 * there keeps its identity across tokens and nothing about the session itself leaves this server.
 * Signing out here, or a ban, forgets the sessions and ends their streams.
 */

import { FEDERATION_NSID, FEDERATION_VERSION, serviceDidOf, type CreateFederationSessionRequest, type FederationTerms } from '@dogpark/shared';
import type { Gateway } from '../../atproto/gateway.ts';
import type { Logger, Secrets } from '../../context.ts';
import { ApiError } from '../../errors.ts';
import { misbehaved, unreachable, type HomeClient } from './client.ts';

export interface Member {
  did: string;
  /** The site session the request came with. */
  sessionId: string;
}

/** The home's terms changed, or were never accepted: the browser shows them and asks. */
export class TermsNeeded extends Error {
  override readonly name = 'TermsNeeded';
  constructor(
    readonly home: string,
    readonly terms: FederationTerms | null,
  ) {
    super(`${home} asks you to accept its terms first.`);
  }
}

export interface SessionsDeps {
  client: HomeClient;
  gateway: Pick<Gateway, 'serviceAuth'>;
  /** The member's name and picture here, the picture as an absolute https URL or empty. */
  profileOf(did: string): { displayName: string; avatarUrl: string };
  termsOf(did: string, home: string): Promise<string | null>;
  /** This deployment, `did:web:<host>`. */
  app: string;
  secrets: Pick<Secrets, 'sign'>;
  now: () => number;
  log: Logger;
}

interface Held {
  token: string;
  expiresAt: number;
  home: string;
  member: string;
  sessionId: string;
}

/** Renewed this long before the home says it ends, so a token never lapses in flight. */
const RENEW_MARGIN_MS = 60_000;
const SESSIONS_MAX = 20_000;

export function createHomeSessions(deps: SessionsDeps) {
  const { client, now, log } = deps;
  const held = new Map<string, Held>();
  const pending = new Map<string, Promise<Held>>();
  const streams = new Map<string, Set<{ sessionId: string; stop: AbortController }>>();

  const clientOf = (sessionId: string) => deps.secrets.sign('federation-client', sessionId);
  const keyOf = (member: Member, home: string) => `${member.did}\n${member.sessionId}\n${home}`;

  async function create(member: Member, home: string): Promise<Held> {
    // The token is for the host we meant to call, never for whatever deployment its answer names: a
    // home that later describes itself as another deployment (this one included) would otherwise be
    // handed a token it could use there as the member.
    const aud = serviceDidOf(home);
    if (aud === deps.app) throw unreachable(home);
    const { home: described, service } = await client.describe(home);
    if (described !== home || service.service !== aud) throw misbehaved(home, 'it says it is another deployment');
    const terms = service.terms ? await deps.termsOf(member.did, home) : null;
    if (service.terms && terms !== service.terms.version) throw new TermsNeeded(home, service.terms);
    const vouch = await deps.gateway.serviceAuth({ actor: member.did, aud, lxm: FEDERATION_NSID.createSession });
    const profile = deps.profileOf(member.did);
    const body: CreateFederationSessionRequest = {
      version: FEDERATION_VERSION,
      app: deps.app,
      client: clientOf(member.sessionId),
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      terms,
    };
    const out = await client.json(home, `/xrpc/${FEDERATION_NSID.createSession}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${vouch}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const answer = (out.body ?? {}) as Record<string, unknown>;
    if (out.status !== 200) {
      if (answer.error === 'TermsRequired') throw new TermsNeeded(home, service.terms);
      if (answer.error === 'Blocked') throw new ApiError('Forbidden', `${service.name} (${home}) does not let you in.`);
      if (answer.error === 'FederationOff') throw new ApiError('Forbidden', `${service.name} (${home}) does not take members of other servers.`);
      if (answer.error === 'VersionUnsupported') throw new ApiError('UpstreamFailure', `${service.name} (${home}) does not speak this app’s version of the protocol.`);
      if (answer.error === 'SocialConsentNeeded') throw new ApiError('SocialConsentNeeded', 'Sign in once more to let this app vouch for you at other servers.');
      log.warn('federation: a home refused a session', { home, status: out.status, error: typeof answer.error === 'string' ? answer.error.slice(0, 64) : '' });
      throw unreachable(home);
    }
    const expiresAt = typeof answer.expiresAt === 'string' ? Date.parse(answer.expiresAt) : NaN;
    if (typeof answer.token !== 'string' || !answer.token || answer.did !== member.did || !Number.isFinite(expiresAt)) {
      throw new ApiError('UpstreamFailure', `${home} answered with a session that is not yours.`);
    }
    return { token: answer.token, expiresAt, home, member: member.did, sessionId: member.sessionId };
  }

  /** One request to the home at a time per session; everyone else waits for it. */
  function renewing(member: Member, home: string): Promise<Held> {
    const key = keyOf(member, home);
    let p = pending.get(key);
    if (!p) {
      p = create(member, home).then(
        (h) => {
          if (held.size >= SESSIONS_MAX) held.clear();
          held.set(key, h);
          return h;
        },
      );
      const settled = p.finally(() => pending.delete(key));
      settled.catch(() => undefined);
      pending.set(key, p);
    }
    return p;
  }

  function endAt(h: Held): void {
    void client
      .json(h.home, `/xrpc/${FEDERATION_NSID.deleteSession}`, { method: 'POST', headers: { authorization: `Bearer ${h.token}` } })
      .catch(() => undefined);
  }

  return {
    /** The member's session token at `home`, made or renewed when needed. */
    async token(member: Member, home: string): Promise<string> {
      const h = held.get(keyOf(member, home));
      if (h && h.expiresAt - RENEW_MARGIN_MS > now()) return h.token;
      return (await renewing(member, home)).token;
    },

    /** After a 401 to `stale`: a new session, unless another request already made one. */
    async renew(member: Member, home: string, stale: string): Promise<string> {
      const h = held.get(keyOf(member, home));
      if (h && h.token !== stale && h.expiresAt - RENEW_MARGIN_MS > now()) return h.token;
      held.delete(keyOf(member, home));
      return (await renewing(member, home)).token;
    },

    /** Ends with the member's site session, or with all of them (`sessionId` null). */
    stream(member: Member): { signal: AbortSignal; done(): void } {
      const stop = new AbortController();
      const entry = { sessionId: member.sessionId, stop };
      let set = streams.get(member.did);
      if (!set) streams.set(member.did, (set = new Set()));
      set.add(entry);
      return {
        signal: stop.signal,
        done() {
          set.delete(entry);
          if (set.size === 0 && streams.get(member.did) === set) streams.delete(member.did);
        },
      };
    },

    /** Signing out or a ban: forgets the sessions, ends the streams, and tells each home (best effort). */
    forget(did: string, sessionId: string | null): void {
      for (const [key, h] of held) {
        if (h.member !== did || (sessionId !== null && h.sessionId !== sessionId)) continue;
        held.delete(key);
        endAt(h);
      }
      for (const entry of streams.get(did) ?? []) if (sessionId === null || entry.sessionId === sessionId) entry.stop.abort();
    },
  };
}

export type HomeSessions = ReturnType<typeof createHomeSessions>;
