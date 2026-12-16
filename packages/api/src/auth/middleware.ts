/**
 * `AuthMiddleware`: the viewer of a request is the identity the webapp hands the app
 * (`app.fetch(request, { identity })`, read here as `c.env.identity`). The API reads no cookie and
 * no header of its own: the site's session is the only sign-in, and the site's hook has already
 * refused a cross-site state-changing request before the app sees it.
 *
 * The first time a member comes through in this process the gateway is told about them
 * (`Gateway.welcome`), and their user rows are made if the site has not made them yet. What
 * reaches their PDS (the welcome, the profile record) happens only on a request from the site's
 * own pages (`fromOwnPages`), never on a GET another site sent them to.
 */

import { isDid, NSID, type ProfileRecord } from '@dogpark/shared';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, AuthMiddleware, Deps, RequestIdentity, Viewer } from '../context.ts';
import { ApiError } from '../errors.ts';
import type { RateLimiter } from '../http/rate-limit.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const CONSENT_MESSAGE = 'Sign in once more to let this app post in groups for you.';
export const UNSUPPORTED_MESSAGE =
  'Your account’s server does not let this app post in groups for you, so groups are not available with this account.';

/** A display name to start with, until the site writes the member's own: the first label of the handle. */
export function defaultDisplayName(handle: string): string {
  return (handle.split('.')[0] ?? handle).slice(0, 64);
}

/** Makes the user rows of someone the API has not seen, from what the identity says. */
export async function ensureUserRows(deps: Pick<Deps, 'index' | 'now'>, identity: Pick<RequestIdentity, 'did' | 'handle'>): Promise<void> {
  const { index } = deps;
  if (!index.getUser(identity.did)) {
    const at = deps.now();
    await index.putUser({
      did: identity.did,
      handle: identity.handle,
      displayName: defaultDisplayName(identity.handle),
      avatarUrl: '',
      bio: '',
      e2eePublicKey: '',
      createdAt: at,
      updatedAt: at,
    });
  }
  if (!index.getUserPrivate(identity.did)) {
    await index.putUserPrivate({ did: identity.did, onboarded: false, keyBackup: '', location: '' });
  }
}

/**
 * Keeps the member's `space.dogpark.profile` record, in their public repo, in step with what the
 * site makes public about them. The record is readable by anyone and, once a relay has it, cannot
 * be recalled, so it carries a name and bio only while the site lists the member
 * (`PeopleDirectory.listed`: the site's directory and their public page already show both). For
 * any other member (private, banned, an organiser, not listed for another reason) the record is
 * removed, and nothing identifying is written; it carries nothing else the product needs (other
 * members' names come from the index, and the chat key is not in it).
 *
 * Written in the background, never before onboarding, and a failure is logged and tried on a later
 * request. What was last written is remembered in memory only: the first time a member comes
 * through in a process their record is put in line once (put again if listed, deleted if not), so a
 * change made while the process was down is not missed. The PDS makes no commit for a put of an
 * identical record or a delete of a missing one, so that costs nothing anyone can see.
 */
export function createProfilePublisher(deps: Pick<Deps, 'index' | 'gateway' | 'log' | 'directory'>) {
  /** What this process last made each member's record: their row as of `updatedAt`, or no record. */
  const done = new Map<string, { listed: true; updatedAt: number } | { listed: false }>();
  const running = new Set<string>();

  const publish = async (did: string): Promise<void> => {
    const user = deps.index.getUser(did);
    if (!user) return;
    const record: ProfileRecord = { $type: NSID.profile, displayName: user.displayName, createdAt: new Date(user.createdAt).toISOString() };
    if (user.bio) record.bio = user.bio;
    await deps.gateway.putProfile(did, record);
    done.set(did, { listed: true, updatedAt: user.updatedAt });
  };

  const remove = async (did: string): Promise<void> => {
    await deps.gateway.deleteProfile(did);
    done.set(did, { listed: false });
  };

  return {
    /** Writes or removes the record in the background when it no longer matches. Never throws. */
    refresh(did: string): void {
      const user = deps.index.getUser(did);
      if (!user || running.has(did)) return;
      if (!deps.index.getUserPrivate(did)?.onboarded) return;
      const listed = deps.directory.listed ? deps.directory.listed(did) : false;
      // The site has not read its members yet: neither publish nor remove on a guess.
      if (listed === null) return;
      const last = done.get(did);
      if (listed && last?.listed && user.updatedAt <= last.updatedAt) return;
      if (!listed && last && !last.listed) return;
      running.add(did);
      (listed ? publish(did) : remove(did))
        .catch((error: unknown) => deps.log.info('profile record not brought in line', { did, error: (error as Error)?.message }))
        .finally(() => running.delete(did));
    },
  };
}

export type ProfilePublisher = ReturnType<typeof createProfilePublisher>;

/**
 * Whether a request came from this site's own pages, so it may do what reaches beyond our
 * database. Anything but GET/HEAD/OPTIONS has already been held to the site's `Origin` by its
 * hook. A GET has not: the session cookie is `SameSite=Lax`, so a link on another site that a
 * signed-in member follows to `/api/me` arrives with it. Such a GET may read and may make the
 * member's rows here (invisible bookkeeping, done for any request), but must not write to their
 * PDS: no inbox made, no profile record published. Browsers mark their own fetches
 * `Sec-Fetch-Site: same-origin`; a GET without that waits for one that has it, or for the
 * member's next write.
 */
export function fromOwnPages(method: string, secFetchSite: string | undefined): boolean {
  return !SAFE_METHODS.has(method) || secFetchSite === 'same-origin';
}

export function createAuthMiddleware(
  deps: Pick<Deps, 'index' | 'gateway' | 'log' | 'now' | 'directory'>,
  writeLimiter: RateLimiter,
  profiles: ProfilePublisher = createProfilePublisher(deps),
): AuthMiddleware {
  /** Members the gateway has been told about in this process. */
  const welcomed = new Map<string, Promise<void>>();

  const welcome = (identity: RequestIdentity): Promise<void> => {
    let done = welcomed.get(identity.did);
    if (!done) {
      done = deps.gateway.welcome({ did: identity.did, handle: identity.handle }).catch((error: unknown) => {
        // Tried again on their next request.
        welcomed.delete(identity.did);
        deps.log.info('welcome failed', { did: identity.did, error: (error as Error)?.message });
      });
      welcomed.set(identity.did, done);
    }
    return done;
  };

  const resolve = async (c: Parameters<MiddlewareHandler<AppEnv>>[0]): Promise<Viewer> => {
    const identity = c.env?.identity ?? null;
    if (!identity || !isDid(identity.did)) throw new ApiError('AuthRequired', 'Sign in to continue.');
    if (identity.access === 'consent') throw new ApiError('SocialConsentNeeded', CONSENT_MESSAGE);
    if (identity.access !== 'granted') throw new ApiError('SocialUnsupported', UNSUPPORTED_MESSAGE);
    // A member of another deployment (`fed:`, federation/home) gets rows from the home when they
    // first join or write, not for looking: the index holds every user row in memory.
    const visiting = identity.sessionId.startsWith('fed:');
    if (!visiting) await ensureUserRows(deps, identity);
    if (fromOwnPages(c.req.method, c.req.header('sec-fetch-site'))) {
      await welcome(identity);
      profiles.refresh(identity.did);
    }
    if (!SAFE_METHODS.has(c.req.method)) writeLimiter.check(identity.did);
    return {
      did: identity.did,
      handle: deps.index.getUser(identity.did)?.handle ?? identity.handle,
      onboarded: visiting || (deps.index.getUserPrivate(identity.did)?.onboarded ?? false),
      sessionId: identity.sessionId,
    };
  };

  return {
    requireViewer: async (c, next) => {
      c.set('viewer', await resolve(c));
      await next();
    },
    requireOnboarded: async (c, next) => {
      const viewer = await resolve(c);
      if (!viewer.onboarded) throw new ApiError('NotOnboarded', 'Finish setting up first.');
      c.set('viewer', viewer);
      await next();
    },
    optionalViewer: async (c, next) => {
      const identity = c.env?.identity ?? null;
      // A member without the social permissions sees what a visitor sees.
      if (identity?.access === 'granted') c.set('viewer', await resolve(c));
      await next();
    },
  };
}
