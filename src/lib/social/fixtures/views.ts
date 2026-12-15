/** Builds screen-ready view models from the fixture rows, the way the live data layer will from stores. */

import { hasPower, type GroupSummary, type ProfilePost, type PublicProfile, type RsvpStatus, type SharedEventPreview } from '@dogpark/shared';
import type { EventRow, GroupRow, PostRow, RoleRow, UserRow } from '@dogpark/index';
import { flairsFor, memberRoleIds, parseFacets, parseLocation, parseMedia, powersFor } from '../rows.ts';
import type { AttendeeView, ChannelPreview, GroupView, MemberView, Viewer } from '../types.ts';
import {
  ALL_GROUPS,
  CHANNELS,
  CHANNEL_UNREAD,
  EVENTS,
  GROUP_STATUS,
  INVITES,
  MEMBERSHIPS,
  ME,
  MY_GROUPS,
  MY_RSVPS,
  MAP,
  MY_LOCATION,
  NOW,
  PEOPLE,
  POSTS,
  ROLES,
  RSVPS,
} from './index.ts';

export const VIEWER: Viewer = { user: ME, location: MY_LOCATION, map: MAP };
/** The same person before they have shared a location. */
export const VIEWER_NO_LOCATION: Viewer = { ...VIEWER, location: null };

export function groupView(group: GroupRow, overrides: Partial<GroupView> = {}): GroupView {
  const roles = ROLES[group.did] ?? [];
  const status = GROUP_STATUS[group.did] ?? 'none';
  const roleIds = status === 'member' ? memberRoleIds(MEMBERSHIPS.find((m) => m.groupDid === group.did && m.memberDid === ME.did)) : [];
  return { group, roles, status, roleIds, powers: powersFor(roleIds, roles), ...overrides };
}

export const MY_GROUP_VIEWS: ReadonlyMap<string, GroupView> = new Map(MY_GROUPS.map((g) => [g.did, groupView(g)]));

export function groupByHandle(handle: string): GroupRow | undefined {
  return ALL_GROUPS.find((g) => g.handle === handle);
}

export function flairsIn(groupDid: string): (did: string) => RoleRow[] {
  const roles = ROLES[groupDid] ?? [];
  return (did) => flairsFor(memberRoleIds(MEMBERSHIPS.find((m) => m.groupDid === groupDid && m.memberDid === did)), roles);
}

export const flairsOf = (groupDid: string, did: string) => flairsIn(groupDid)(did);

export function memberViews(groupDid: string): MemberView[] {
  return MEMBERSHIPS.filter((m) => m.groupDid === groupDid).flatMap((m) => {
    const user = PEOPLE.get(m.memberDid);
    return user ? [{ user, membership: m }] : [];
  });
}

export function canSeePost(groupDid: string, hidden: boolean, authorDid: string): boolean {
  if (!hidden) return true;
  return authorDid === ME.did || hasPower(MY_GROUP_VIEWS.get(groupDid)?.powers, 'moderate');
}

export const HOME_FEED = POSTS.filter((p) => MY_GROUP_VIEWS.has(p.groupDid) && canSeePost(p.groupDid, p.hidden, p.authorDid))
  .sort((a, b) => b.createdAt - a.createdAt)
  .map((post) => ({ post, group: MY_GROUP_VIEWS.get(post.groupDid)!.group }));

export const HOME_EVENTS = EVENTS.filter((e) => MY_GROUP_VIEWS.has(e.groupDid) && (e.endsAt || e.startsAt) >= NOW && !e.cancelled)
  .sort((a, b) => a.startsAt - b.startsAt)
  .map((event) => ({ event, group: MY_GROUP_VIEWS.get(event.groupDid)!.group, rsvp: MY_RSVPS.get(event.uri) ?? null }));

export const ALL_MY_EVENTS = EVENTS.filter((e) => MY_GROUP_VIEWS.has(e.groupDid)).map((event) => ({
  event,
  group: MY_GROUP_VIEWS.get(event.groupDid)!.group,
  rsvp: MY_RSVPS.get(event.uri) ?? null,
}));

export const rsvpOf = (eventUri: string): RsvpStatus | null => MY_RSVPS.get(eventUri) ?? null;

export const CHANNEL_PREVIEWS: ChannelPreview[] = CHANNELS.filter((c) => MY_GROUP_VIEWS.has(c.groupDid)).map((channel) => ({
  channel,
  group: MY_GROUP_VIEWS.get(channel.groupDid)!.group,
  unread: CHANNEL_UNREAD[channel.id] ?? 0,
}));

export function attendeesOf(event: EventRow): AttendeeView[] {
  return RSVPS.filter((r) => r.eventUri === event.uri).flatMap((r) => {
    const user = PEOPLE.get(r.attendeeDid);
    return user ? [{ user, status: r.status as RsvpStatus, isGuest: r.isGuest, checkedInAt: r.checkedInAt }] : [];
  });
}

/** Event admins: its hosts and holders of `manageEvents`. */
export function isEventAdmin(event: EventRow): boolean {
  return event.hosts.includes(ME.did) || hasPower(MY_GROUP_VIEWS.get(event.groupDid)?.powers, 'manageEvents');
}

export const invitesOf = (groupDid: string) => INVITES.filter((i) => i.groupDid === groupDid);
export const holdersOf = (groupDid: string) => (roleId: string) => MEMBERSHIPS.filter((m) => m.groupDid === groupDid && memberRoleIds(m).includes(roleId)).length;

/** The share-link preview of an event, as the API's GET /api/events/shared/:token returns it. */
export function sharedPreviewOf(e: EventRow, viewer: SharedEventPreview['viewer']): SharedEventPreview {
  return {
    event: {
      uri: e.uri,
      groupDid: e.groupDid,
      groupName: ALL_GROUPS.find((g) => g.did === e.groupDid)?.name ?? '',
      name: e.name,
      description: e.description,
      bannerUrl: e.bannerUrl,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      timezone: e.timezone,
      location: parseLocation(e.location),
      showAttendees: e.showAttendees,
      requiresApproval: e.requiresApproval,
      goingCount: e.goingCount,
      cancelled: e.cancelled,
    },
    viewer,
  };
}

const groupSummaryOf = (g: GroupRow): GroupSummary => ({
  did: g.did,
  handle: g.handle,
  name: g.name,
  description: g.description,
  avatarUrl: g.avatarUrl,
  bannerUrl: g.bannerUrl,
  community: null,
  visibility: g.visibility as GroupSummary['visibility'],
  joinPolicy: g.joinPolicy as GroupSummary['joinPolicy'],
  listed: g.listed,
  memberCount: g.memberCount,
});

const profilePostOf = (p: PostRow): ProfilePost => ({
  uri: p.uri,
  groupDid: p.groupDid,
  text: p.text,
  facets: parseFacets(p.facets),
  createdAt: p.createdAt,
  editedAt: p.editedAt,
  commentCount: p.commentCount,
  mediaCount: parseMedia(p.media).length,
});

/** A profile as the API returns it: the person's public groups, the events they're going to that the viewer may see, and their newest posts. */
export function profileOf(user: UserRow, groups: readonly GroupRow[], events: readonly EventRow[], posts: readonly PostRow[], memberPage: string | null = null): PublicProfile {
  return {
    user: { did: user.did, handle: user.handle, displayName: user.displayName, avatarUrl: user.avatarUrl, bio: user.bio },
    memberPage,
    groups: groups.map(groupSummaryOf),
    events: events.map((e) => sharedPreviewOf(e, null).event),
    posts: posts.filter((p) => !p.hidden).map(profilePostOf),
  };
}
