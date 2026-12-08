/**
 * The signed-in person: profile, onboarding, last location, encrypted-chat keys, notification
 * settings; user search and other people's public profiles.
 */

import {
  isDefaultNotifySettings,
  LIMITS,
  NOTIFY_SCOPES,
  notifySettingsJson,
  parseNotifySettings,
  normalizePersonLocation,
  NSID,
  PROFILE_EVENTS,
  PROFILE_POSTS,
  sanitizeFacets,
  type KeyBackup,
  type LatLng,
  type MediaRef,
  type ProfilePost,
  type ProfileRecord,
  type PublicProfile,
} from '@dogpark/shared';
import type { GroupRow, PostRow, UserRow } from '@dogpark/stdb';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { invalid, notFound } from '../errors.ts';
import type { RateLimiter } from '../http/rate-limit.ts';
import { canReadGroup, isMember, requireGroup } from '../domain/access.ts';
import { mediaIdFromUrl, mediaRefFromRow } from '../domain/groups.ts';
import { eventSummary, groupSummary, meResponse, parseKeyBackup, userSummary } from '../domain/views.ts';
import { readJson, readQuery, type Fields } from '../http/validate.ts';

const B64U_RE = /^[A-Za-z0-9_-]+$/;

/** An event without an end counts as on for this long after it starts, as client-core's `upcoming` does. */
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

function readDisplayName(body: Fields, required: true): string;
function readDisplayName(body: Fields, required: false): string | undefined;
function readDisplayName(body: Fields, required: boolean): string | undefined {
  const value = required
    ? body.string('displayName', { max: LIMITS.displayNameMax })
    : body.optString('displayName', { max: LIMITS.displayNameMax, min: 1 });
  return value;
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
  const { index, gateway, media, now } = deps;
  const app = new Hono<AppEnv>();

  const locationColumn = (point: LatLng) => JSON.stringify({ latitude: point.latitude, longitude: point.longitude, at: now() });

  /** The avatar the profile record holds now, recovered from the URL the user row keeps. */
  const currentAvatar = (user: UserRow): MediaRef | undefined => {
    const id = mediaIdFromUrl(deps, user.avatarUrl);
    return id ? mediaRefFromRow(index, id) : undefined;
  };

  const writeProfile = async (user: UserRow, avatar: MediaRef | undefined) => {
    const record: ProfileRecord = { $type: NSID.profile, displayName: user.displayName, createdAt: new Date(user.createdAt).toISOString() };
    if (user.bio) record.bio = user.bio;
    if (avatar) record.avatar = avatar;
    await gateway.putProfile(user.did, record);
  };

  app.get('/api/me', auth.requireViewer, (c) => c.json(meResponse(deps, c.var.viewer.did)));

  app.post('/api/me/onboarding', auth.requireViewer, async (c) => {
    const body = await readJson(c);
    const displayName = readDisplayName(body, true);
    const did = c.var.viewer.did;
    const location = body.has('location') && !body.isNull('location') ? readLocation(body.raw('location')) : null;
    if (location) locationLimiter.check(did);
    const user = index.getUser(did)!;
    const updated = { ...user, displayName, updatedAt: now() };
    await writeProfile(updated, currentAvatar(user));
    await index.putUser(updated);
    const priv = index.getUserPrivate(did);
    await index.putUserPrivate({
      did,
      zip: '',
      zipUpdatedAt: 0,
      onboarded: true,
      keyBackup: priv?.keyBackup ?? '',
      // Onboarding again without a location keeps the one already shared.
      location: location ? locationColumn(location) : (priv?.location ?? ''),
    });
    return c.json(meResponse(deps, did));
  });

  app.patch('/api/me/profile', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const did = c.var.viewer.did;
    const user = index.getUser(did)!;
    const displayName = readDisplayName(body, false) ?? user.displayName;
    const bio = body.has('bio') ? (body.optString('bio', { max: LIMITS.bioMax }) ?? '') : user.bio;
    let avatar = currentAvatar(user);
    let avatarUrl = user.avatarUrl;
    if (body.isNull('avatarMediaId')) {
      avatar = undefined;
      avatarUrl = '';
    } else if (body.has('avatarMediaId')) {
      const id = body.string('avatarMediaId', { max: 128 });
      avatar = media.refsFor([id], did, { kind: 'profile', id: '' })[0];
      if (avatar?.kind !== 'image') throw invalid('A profile picture must be an image.');
      avatarUrl = media.url(id);
    }
    const updated = { ...user, displayName, bio, avatarUrl, updatedAt: now() };
    await writeProfile(updated, avatar);
    await index.putUser(updated);
    return c.json(meResponse(deps, did));
  });

  app.put('/api/me/location', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const location = readLocation(body.data);
    const did = c.var.viewer.did;
    locationLimiter.check(did);
    const priv = index.getUserPrivate(did)!;
    await index.putUserPrivate({ ...priv, zip: '', zipUpdatedAt: 0, location: locationColumn(location) });
    return c.json(meResponse(deps, did));
  });

  app.delete('/api/me/location', auth.requireOnboarded, async (c) => {
    const did = c.var.viewer.did;
    const priv = index.getUserPrivate(did)!;
    if (priv.location || priv.zip) await index.putUserPrivate({ ...priv, zip: '', zipUpdatedAt: 0, location: '' });
    return c.json(meResponse(deps, did));
  });

  app.put('/api/me/e2ee', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const publicKey = base64urlBytes(body.raw('publicKey'), 'publicKey', 32, 32);
    const keyBackup = readKeyBackup(body.raw('keyBackup'));
    const did = c.var.viewer.did;
    const priv = index.getUserPrivate(did)!;
    await index.putUserPrivate({ ...priv, zip: '', zipUpdatedAt: 0, keyBackup: JSON.stringify(keyBackup) });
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
    // Only for something the caller belongs to; anything else answers as if it did not exist.
    if (scope === 'group' && !isMember(index, target, did)) throw notFound('That group');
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

  app.get('/api/users/search', auth.requireOnboarded, (c) => {
    const query = readQuery(c);
    const q = query.string('q', { max: 100 }).replace(/^@/, '').toLowerCase();
    const limit = query.optInt('limit', { min: 1, max: 50 }) ?? 10;
    const groupDid = query.optDid('groupDid');
    if (groupDid && !canReadGroup(index, requireGroup(index, groupDid), c.var.viewer.did)) {
      return c.json({ users: [] });
    }
    const scored: { score: number; did: string }[] = [];
    for (const user of index.allUsers()) {
      if (groupDid && !isMember(index, groupDid, user.did)) continue;
      const handle = user.handle.toLowerCase();
      const name = user.displayName.toLowerCase();
      let score = 0;
      if (handle === q) score = 100;
      else if (handle.startsWith(q)) score = 60;
      else if (name.startsWith(q)) score = 50;
      else if (name.split(/\s+/).some((word) => word.startsWith(q))) score = 40;
      else if (handle.includes(q) || name.includes(q)) score = 20;
      if (score > 0) scored.push({ score, did: user.did });
    }
    scored.sort((a, b) => b.score - a.score || a.did.localeCompare(b.did));
    return c.json({ users: scored.slice(0, limit).map((s) => userSummary(index, s.did)) });
  });

  app.get('/api/users/:did/profile', auth.requireOnboarded, async (c) => {
    // A link to a profile is written with the handle, so this takes either.
    const named = (c.req.param('did') ?? '').replace(/^@/, '');
    const user = named.startsWith('did:') ? index.getUser(named) : named.length <= 253 ? index.getUserByHandle(named.toLowerCase()) : undefined;
    if (!user) throw notFound('That person');
    const viewer = c.var.viewer.did;

    // Public groups only. An unlisted one shows only to someone who belongs to it too, since
    // listing it here would be a way to find it that search deliberately does not give.
    const groups: GroupRow[] = [];
    for (const membership of index.listMembershipsOf(user.did)) {
      const group = index.getGroup(membership.groupDid);
      if (!group || group.visibility !== 'public') continue;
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
      groups: groups.map(groupSummary),
      events,
      posts,
    };
    return c.json(profile);
  });

  return app;
}
