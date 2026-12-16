/**
 * The signed-in person: onboarding, last location, encrypted-chat keys, notification settings;
 * people search and other people's public profiles (with the path of their page in the site's
 * member directory, when it lists them).
 *
 * A member's name, bio and picture are their Dog Park profile, edited at `/profile` on the site;
 * the site keeps their user row in step with it, and the API offers no way to change them. Their
 * public `space.dogpark.profile` record (for other atproto apps) follows the row while the site
 * lists them, and is removed while it does not (`auth/middleware.ts`).
 */

import {
  isDefaultNotifySettings,
  LIMITS,
  NOTIFY_SCOPES,
  notifySettingsJson,
  parseNotifySettings,
  normalizePersonLocation,
  PROFILE_EVENTS,
  PROFILE_POSTS,
  sanitizeFacets,
  type KeyBackup,
  type LatLng,
  type ProfilePost,
  type PublicProfile,
} from '@dogpark/shared';
import type { GroupRow, PostRow } from '@dogpark/index';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { invalid, notFound } from '../errors.ts';
import type { RateLimiter } from '../http/rate-limit.ts';
import { canReadGroup, isMember, requireGroup } from '../domain/access.ts';
import { listedGroups, requestCommunity } from '../domain/community.ts';
import { eventSummary, groupSummary, meResponse, parseKeyBackup, userSummary } from '../domain/views.ts';
import { readJson, readQuery } from '../http/validate.ts';

const B64U_RE = /^[A-Za-z0-9_-]+$/;
/** People search reads past members the directory keeps out this many times before it answers short. */
const SEARCH_ROUNDS = 5;

/** An event without an end counts as on for this long after it starts, as `@dogpark/client`'s `upcoming` does. */
const EVENT_ASSUMED_LENGTH_MS = 6 * 60 * 60 * 1000;

function profilePost(row: PostRow): ProfilePost {
  let facets: unknown = [];
  let media: unknown = [];
  try {
    facets = JSON.parse(row.facets || '[]');
    media = JSON.parse(row.media || '[]');
  } catch {
    // A malformed column shows the text alone.
  }
  return {
    uri: row.uri,
    groupDid: row.groupDid,
    text: row.text,
    facets: sanitizeFacets(row.text, facets),
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    commentCount: row.commentCount,
    mediaCount: Array.isArray(media) ? media.length : 0,
  };
}

const LOCATION_INVALID = 'Your location could not be read. Allow location access and try again.';

/** A location from a client, rounded to about 100 metres before anything keeps it. */
function readLocation(raw: unknown): LatLng {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  // Numbers only: the shared parser also reads the decimal strings records carry, which a client never sends.
  if (!v || typeof v.latitude !== 'number' || typeof v.longitude !== 'number') throw invalid(LOCATION_INVALID);
  const point = normalizePersonLocation(v);
  if (!point) throw invalid(LOCATION_INVALID);
  return point;
}

function base64urlBytes(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== 'string' || !B64U_RE.test(value)) throw invalid(`${name} must be base64url.`);
  const bytes = Buffer.from(value, 'base64url').length;
  if (bytes < min || bytes > max) throw invalid(`${name} has the wrong length.`);
  return value;
}

export function readKeyBackup(raw: unknown): KeyBackup {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('keyBackup must be an object.');
  const v = raw as Record<string, unknown>;
  const int = (x: unknown, min: number, max: number) => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;
  if (v.v !== 1 || v.kdf !== 'scrypt') throw invalid('keyBackup is in an unknown format.');
  if (!int(v.n, 1024, 2 ** 22) || ((v.n as number) & ((v.n as number) - 1)) !== 0 || !int(v.r, 1, 32) || !int(v.p, 1, 16)) {
    throw invalid('keyBackup has unusable scrypt parameters.');
  }
  return {
    v: 1,
    kdf: 'scrypt',
    n: v.n as number,
    r: v.r as number,
    p: v.p as number,
    salt: base64urlBytes(v.salt, 'keyBackup.salt', 16, 64),
    nonce: base64urlBytes(v.nonce, 'keyBackup.nonce', 24, 24),
    ciphertext: base64urlBytes(v.ciphertext, 'keyBackup.ciphertext', 32, 256),
  };
}

/**
 * `locationLimiter` bounds location reports per person: each is a database write, and a quick
 * series of made-up points could be used to find the edge of a group's area.
 */
export function meRoutes(deps: Deps, auth: AuthMiddleware, locationLimiter: RateLimiter): Hono<AppEnv> {
  const { index, directory, now, communities } = deps;

  /**
   * Whose members people search finds in a community's app: its home group's, who are its
   * members. A community still being made has no home group yet, so its groups' members stand in.
   * Only groups the viewer may read: a private community's members are for its members to find.
   */
  const peopleGroupsOf = (communityId: string | null, viewer: string): readonly string[] => {
    if (!communityId) return [];
    const home = communities.byId(communityId)?.homeGroupDid;
    return (home ? [home] : communities.groupsOf(communityId)).filter((did) => {
      const group = index.getGroup(did);
      return group !== undefined && canReadGroup(index, group, viewer);
    });
  };
  const app = new Hono<AppEnv>();

  const locationColumn = (point: LatLng) => JSON.stringify({ latitude: point.latitude, longitude: point.longitude, at: now() });

  app.get('/api/me', auth.requireViewer, (c) => c.json(meResponse(deps, c.var.viewer.did)));

  app.post('/api/me/onboarding', auth.requireViewer, async (c) => {
    const body = await readJson(c);
    const did = c.var.viewer.did;
    const location = body.has('location') && !body.isNull('location') ? readLocation(body.raw('location')) : null;
    if (location) locationLimiter.check(did);
    const priv = index.getUserPrivate(did);
    await index.putUserPrivate({
      did,
      onboarded: true,
      keyBackup: priv?.keyBackup ?? '',
      // Onboarding again without a location keeps the one already shared.
      location: location ? locationColumn(location) : (priv?.location ?? ''),
    });
    // Touching the row has the profile record written on the next request, now that it may be.
    const user = index.getUser(did);
    if (user && !priv?.onboarded) await index.putUser({ ...user, updatedAt: Math.max(now(), user.updatedAt + 1) });
    return c.json(meResponse(deps, did));
  });

  app.put('/api/me/location', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const location = readLocation(body.data);
    const did = c.var.viewer.did;
    locationLimiter.check(did);
    const priv = index.getUserPrivate(did)!;
    await index.putUserPrivate({ ...priv, location: locationColumn(location) });
    return c.json(meResponse(deps, did));
  });

  app.delete('/api/me/location', auth.requireOnboarded, async (c) => {
    const did = c.var.viewer.did;
    const priv = index.getUserPrivate(did)!;
    if (priv.location) await index.putUserPrivate({ ...priv, location: '' });
    return c.json(meResponse(deps, did));
  });

  app.put('/api/me/e2ee', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const publicKey = base64urlBytes(body.raw('publicKey'), 'publicKey', 32, 32);
    const keyBackup = readKeyBackup(body.raw('keyBackup'));
    const did = c.var.viewer.did;
    const priv = index.getUserPrivate(did)!;
    await index.putUserPrivate({ ...priv, keyBackup: JSON.stringify(keyBackup) });
    await index.putUser({ ...index.getUser(did)!, e2eePublicKey: publicKey, updatedAt: now() });
    return c.json({ ok: true as const });
  });

  app.put('/api/notify-settings', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const did = c.var.viewer.did;
    const scope = body.oneOf('scope', NOTIFY_SCOPES);
    const target = body.string('target', { max: 1024, trim: false });
    const settings = parseNotifySettings(scope, body.raw('settings'));
    if (!settings) throw invalid('settings has a value that setting cannot take.');
    // Only for something the caller belongs to; anything else answers as if it did not exist. A
    // group they may read (a public one) too: its mentions can reach them, so they can turn them off.
    if (scope === 'group') {
      const group = index.getGroup(target);
      if (!group || !canReadGroup(index, group, did)) throw notFound('That group');
    }
    if (scope === 'chat' && !index.getChatMember(target, did)) throw notFound('That chat');
    if (scope === 'event') {
      const event = index.getEvent(target);
      // A guest who answered through a share link is not a member but is reminded and told of changes too.
      if (!event || (!isMember(index, event.groupDid, did) && !index.getRsvp(target, did))) throw notFound('That event');
    }
    await index.setNotifySetting(did, scope, target, isDefaultNotifySettings(scope, settings) ? '' : notifySettingsJson(scope, settings), now());
    return c.json({ ok: true as const });
  });

  app.get('/api/me/e2ee/backup', auth.requireOnboarded, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ keyBackup: parseKeyBackup(index.getUserPrivate(c.var.viewer.did)?.keyBackup ?? '') });
  });

  app.get('/api/users/search', auth.requireOnboarded, async (c) => {
    const query = readQuery(c);
    const q = query.string('q', { max: 100 }).replace(/^@/, '').toLowerCase();
    const limit = query.optInt('limit', { min: 1, max: 50 }) ?? 10;
    const groupDid = query.optDid('groupDid');
    // Leaving a group's members out would show who they are, so only for a group the viewer may read.
    const excluded = query.optDid('notMemberOf');
    const excludedGroup = excluded ? index.getGroup(excluded) : undefined;
    const notMemberOf = excludedGroup && canReadGroup(index, excludedGroup, c.var.viewer.did) ? excludedGroup.did : undefined;
    if (groupDid && !canReadGroup(index, requireGroup(index, groupDid), c.var.viewer.did)) {
      return c.json({ users: [] });
    }
    if (!q) return c.json({ users: [] });
    // Within a group the viewer can read, its members, whichever community it belongs to;
    // otherwise the community's own members. Matched and ranked by the index, a page at a time.
    const community = requestCommunity(c);
    const pool = groupDid ? [groupDid] : community && directory.everyone ? null : peopleGroupsOf(community?.id ?? null, c.var.viewer.did);
    const found: string[] = [];
    const batch = limit + 10;
    for (let offset = 0, round = 0; found.length < limit && round < SEARCH_ROUNDS; offset += batch, round++) {
      const dids = await index.searchPeople(pool, { query: q, limit: batch, offset, ...(notMemberOf ? { notMemberOf } : {}) });
      // A member who keeps their profile private is not found; they still show where they take part.
      for (const did of dids) if (found.length < limit && directory.findable(did)) found.push(did);
      if (dids.length < batch) break;
    }
    return c.json({ users: found.map((did) => userSummary(index, did)) });
  });

  app.get('/api/users/:did/profile', auth.requireOnboarded, async (c) => {
    // A link to a profile is written with the handle, so this takes either.
    const named = (c.req.param('did') ?? '').replace(/^@/, '');
    const user = named.startsWith('did:') ? index.getUser(named) : named.length <= 253 ? index.getUserByHandle(named.toLowerCase()) : undefined;
    if (!user) throw notFound('That person');
    const viewer = c.var.viewer.did;
    // Only groups listed in this community's app for the viewer, as everywhere else.
    const listed = listedGroups(deps, requestCommunity(c)?.id ?? null, viewer);

    // Public groups only. An unlisted one shows only to someone who belongs to it too, since
    // listing it here would be a way to find it that search deliberately does not give.
    const groups: GroupRow[] = [];
    for (const membership of index.listMembershipsOf(user.did)) {
      const group = index.getGroup(membership.groupDid);
      if (!group || group.visibility !== 'public' || !listed.has(group.did)) continue;
      if (!group.listed && !isMember(index, group.did, viewer)) continue;
      groups.push(group);
    }
    groups.sort((a, b) => b.memberCount - a.memberCount || a.name.localeCompare(b.name));
    const shown = new Set(groups.map((g) => g.did));

    // A group's events and who is going to them are for its members, public group or not
    // (`event_rsvps`), so only the groups the viewer belongs to as well contribute events.
    const at = now();
    const events = groups
      .filter((group) => isMember(index, group.did, viewer))
      .flatMap((group) => index.listEvents(group.did))
      .filter(
        (event) =>
          event.showAttendees &&
          !event.cancelled &&
          (event.endsAt || event.startsAt + EVENT_ASSUMED_LENGTH_MS) >= at &&
          index.getRsvp(event.uri, user.did)?.status === 'going',
      )
      .sort((a, b) => a.startsAt - b.startsAt || a.uri.localeCompare(b.uri))
      .slice(0, PROFILE_EVENTS)
      .map((event) => eventSummary(index, event));

    const posts = shown.size
      ? (await index.listPostsBy(user.did))
          .filter((post) => shown.has(post.groupDid) && !post.hidden)
          .sort((a, b) => b.createdAt - a.createdAt || a.uri.localeCompare(b.uri))
          .slice(0, PROFILE_POSTS)
          .map(profilePost)
      : [];

    const profile: PublicProfile = {
      user: { ...userSummary(index, user.did), bio: user.bio },
      memberPage: directory.memberPage?.(user.did) ?? null,
      groups: groups.map((g) => groupSummary(deps, g)),
      events,
      posts,
    };
    return c.json(profile);
  });

  return app;
}
