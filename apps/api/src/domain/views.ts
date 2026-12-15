/** Builds the response shapes of `api.ts` from index rows. */

import {
  parseLocationColumn,
  type EventLocation,
  type EventSummary,
  type GroupSummary,
  type JoinPolicy,
  type KeyBackup,
  type MeResponse,
  type UserSummary,
  type Visibility,
} from '@dogpark/shared';
import type { EventRow, GroupRow, ServiceIndexReads } from '@dogpark/stdb';
import type { Deps } from '../context.ts';
import { notFound } from '../errors.ts';
import { MAP_MAX_ZOOM, MAP_TILE_PATH } from '../map/tiles.ts';

export function userSummary(index: ServiceIndexReads, did: string): UserSummary {
  const user = index.getUser(did);
  return user
    ? { did, handle: user.handle, displayName: user.displayName, avatarUrl: user.avatarUrl }
    : { did, handle: '', displayName: '', avatarUrl: '' };
}

export function groupSummary(row: GroupRow): GroupSummary {
  return {
    did: row.did,
    handle: row.handle,
    name: row.name,
    description: row.description,
    avatarUrl: row.avatarUrl,
    bannerUrl: row.bannerUrl,
    visibility: (row.visibility === 'public' ? 'public' : 'private') as Visibility,
    joinPolicy: (['open', 'approval', 'invite'].includes(row.joinPolicy) ? row.joinPolicy : 'approval') as JoinPolicy,
    listed: row.listed,
    memberCount: row.memberCount,
  };
}

export function parseKeyBackup(json: string): KeyBackup | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as KeyBackup;
  } catch {
    return null;
  }
}

export function meResponse(deps: Pick<Deps, 'index' | 'config' | 'media'>, did: string): MeResponse {
  const user = deps.index.getUser(did);
  if (!user) throw notFound('Your account');
  const priv = deps.index.getUserPrivate(did);
  return {
    did,
    handle: user.handle,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    location: parseLocationColumn(priv?.location ?? ''),
    onboarded: priv?.onboarded ?? false,
    e2ee: { publicKey: user.e2eePublicKey || null, hasBackup: !!priv?.keyBackup },
    stdb: { uri: deps.config.stdb.publicUri, database: deps.config.stdb.database },
    mediaToken: deps.media.tokenFor(did),
    map: { tileUrl: MAP_TILE_PATH, attribution: deps.config.map.attribution, maxZoom: MAP_MAX_ZOOM },
    siteAdmin: deps.config.siteAdminDids.includes(did),
  };
}

function parseLocation(json: string): EventLocation | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as EventLocation;
  } catch {
    return null;
  }
}

export function eventSummary(index: ServiceIndexReads, event: EventRow): EventSummary {
  return {
    uri: event.uri,
    groupDid: event.groupDid,
    groupName: index.getGroup(event.groupDid)?.name ?? '',
    name: event.name,
    description: event.description,
    bannerUrl: event.bannerUrl,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timezone: event.timezone,
    location: parseLocation(event.location),
    showAttendees: event.showAttendees,
    requiresApproval: event.requiresApproval,
    goingCount: event.goingCount,
    cancelled: event.cancelled,
  };
}
