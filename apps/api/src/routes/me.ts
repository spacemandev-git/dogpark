/** The signed-in person: profile, onboarding, last location, encrypted-chat keys, and user search. */

import { LIMITS, normalizePersonLocation, NSID, type KeyBackup, type LatLng, type MediaRef, type ProfileRecord } from '@dogpark/shared';
import type { UserRow } from '@dogpark/stdb';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { invalid } from '../errors.ts';
import type { RateLimiter } from '../http/rate-limit.ts';
import { canReadGroup, isMember, requireGroup } from '../domain/access.ts';
import { mediaIdFromUrl, mediaRefFromRow } from '../domain/groups.ts';
import { meResponse, parseKeyBackup, userSummary } from '../domain/views.ts';
import { readJson, readQuery, type Fields } from '../http/validate.ts';

const B64U_RE = /^[A-Za-z0-9_-]+$/;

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

  return app;
}
