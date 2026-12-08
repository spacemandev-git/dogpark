/**
 * Turns client-core's views back into the row-shaped view models the screens were written against
 * (`@dogpark/stdb` rows plus parsed fields). Screens draw rows; this file is the one place that
 * knows how client-core's views map onto them.
 */

import type {
  ChannelMessageView,
  ChannelView,
  CommentNode,
  CommentView,
  EventView,
  GroupDetail,
  GroupView,
  MemberView,
  NotificationView,
  Person,
  PostView,
  RoleView,
  RsvpView,
} from '@dogpark/client-core';
import type { EventSummary, GroupSummary, MeResponse, RsvpStatus } from '@dogpark/shared';
import type { ChannelMessageRow, ChannelRow, EventRow, GroupRow, MembershipRow, NotificationRow, PostRow, RoleRow, RsvpRow, UserRow } from '@dogpark/stdb';
import { flairsFor } from '../../lib/rows.ts';
import type { CommentItem, EventItem, MemberItem, PostItem } from '../types.ts';

export function userRow(p: Person, bio = ''): UserRow {
  return { did: p.did, handle: p.handle, displayName: p.displayName, avatarUrl: p.avatarUrl, bio, e2eePublicKey: p.e2eePublicKey, createdAt: 0, updatedAt: 0 };
}

export function meRow(me: MeResponse): UserRow {
  return {
    did: me.did,
    handle: me.handle,
    displayName: me.displayName,
    avatarUrl: me.avatarUrl,
    bio: me.bio,
    e2eePublicKey: me.e2ee.publicKey ?? '',
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Columns the row type still carries from a posting rule that is gone; the database cannot drop them. */
const RETIRED_GROUP_COLUMNS = { zipMode: 'off', zipList: '[]' } as const;

export function groupRow(g: GroupView): GroupRow {
  return {
    did: g.did,
    handle: g.handle,
    name: g.name,
    description: g.description,
    avatarUrl: g.avatarUrl,
    bannerUrl: g.bannerUrl,
    visibility: g.visibility,
    joinPolicy: g.joinPolicy,
    listed: g.listed,
    ...RETIRED_GROUP_COLUMNS,
    memberCount: g.memberCount,
    postSeq: g.postSeq,
    createdAt: g.createdAt,
    updatedAt: g.createdAt,
    area: g.area ? JSON.stringify(g.area) : '',
  };
}

export function summaryGroupRow(g: GroupSummary): GroupRow {
  return {
    did: g.did,
    handle: g.handle,
    name: g.name,
    description: g.description,
    avatarUrl: g.avatarUrl,
    bannerUrl: g.bannerUrl,
    visibility: g.visibility,
    joinPolicy: g.joinPolicy,
    listed: g.listed,
    ...RETIRED_GROUP_COLUMNS,
    memberCount: g.memberCount,
    postSeq: 0,
    createdAt: 0,
    updatedAt: 0,
    area: '',
  };
}

/** A group the index does not show this person (a private group they are not in), named as well as we can. */
export function stubGroupRow(did: string, name = 'A group'): GroupRow {
  return summaryGroupRow({ did, handle: '', name, description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'approval', listed: false, memberCount: 0 });
}

export function roleRow(groupDid: string, r: RoleView): RoleRow {
  return {
    id: `${groupDid}#${r.roleId}`,
    groupDid,
    roleId: r.roleId,
    name: r.name,
    description: r.description,
    color: r.color ?? '',
    emoji: r.emoji,
    powers: JSON.stringify(r.powers),
    permissions: JSON.stringify(r.permissions),
    canAssign: JSON.stringify(r.canAssign),
    isDefault: r.isDefault,
    isBot: r.isBot,
    position: r.position,
  };
}

/** A group's roles as rows, and each member's role IDs, for drawing flairs next to names. */
export interface FlairIndex {
  roles: RoleRow[];
  byMember: ReadonlyMap<string, string[]>;
}

export const NO_FLAIRS: FlairIndex = { roles: [], byMember: new Map() };

export function flairIndex(detail: GroupDetail | null | undefined, groupDid: string): FlairIndex {
  if (!detail) return NO_FLAIRS;
  return {
    roles: detail.roles.map((r) => roleRow(groupDid, r)),
    byMember: new Map(detail.members.map((m) => [m.did, m.roles.map((r) => r.roleId)])),
  };
}

export function flairsOf(index: FlairIndex, did: string): RoleRow[] {
  return flairsFor(index.byMember.get(did) ?? [], index.roles);
}

export function memberItem(groupDid: string, m: MemberView): MemberItem {
  const membership: MembershipRow = {
    id: `${groupDid}#${m.did}`,
    groupDid,
    memberDid: m.did,
    roles: JSON.stringify(m.roles.map((r) => r.roleId)),
    joinedAt: m.joinedAt,
    confirmed: m.confirmed,
  };
  return { membership, user: userRow(m.person), roles: m.roles.filter((r) => !r.isDefault).map((r) => roleRow(groupDid, r)) };
}

export function postRow(p: PostView): PostRow {
  return {
    uri: p.uri,
    groupDid: p.groupDid,
    seq: p.seq,
    authorDid: p.author.did,
    text: p.text,
    facets: JSON.stringify(p.facets),
    media: JSON.stringify(p.media),
    embed: p.embed ? JSON.stringify(p.embed) : '',
    createdAt: p.createdAt,
    editedAt: p.editedAt,
    commentCount: p.commentCount,
    hidden: p.hidden,
    // The poll travels as `PostItem.poll`, already parsed with my vote; screens never read these.
    poll: '',
    pollTally: '',
  };
}

export function postItem(p: PostView, group: GroupRow, flairs: FlairIndex): PostItem {
  return { post: postRow(p), author: userRow(p.author), group, flairs: flairsOf(flairs, p.author.did), facets: p.facets, media: p.media, embed: p.embed, poll: p.poll };
}

/** Comment trees with placeholders (parents that are gone) replaced by their children. */
export function commentItems(nodes: readonly CommentNode<CommentView>[], flairs: FlairIndex): CommentItem[] {
  return nodes.flatMap((n): CommentItem[] => {
    const children = commentItems(n.children, flairs);
    const c = n.comment;
    if (!c) return children;
    return [{
      comment: {
        uri: c.uri,
        postUri: c.postUri,
        parentUri: c.parentUri,
        groupDid: c.groupDid,
        authorDid: c.author.did,
        text: c.text,
        facets: JSON.stringify(c.facets),
        media: JSON.stringify(c.media),
        embed: c.embed ? JSON.stringify(c.embed) : '',
        depth: n.depth,
        createdAt: c.createdAt,
        editedAt: c.editedAt,
        hidden: c.hidden,
      },
      author: userRow(c.author),
      flairs: flairsOf(flairs, c.author.did),
      facets: c.facets,
      media: c.media,
      children,
    }];
  });
}

export function channelRow(c: ChannelView): ChannelRow {
  return {
    id: c.id,
    groupDid: c.groupDid,
    name: c.name,
    description: c.description,
    readRoles: JSON.stringify(c.readRoles),
    messageSeq: c.messageSeq,
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
  };
}

export function channelMessageRow(m: ChannelMessageView): ChannelMessageRow {
  return {
    uri: m.uri,
    channelId: m.channelId,
    seq: m.seq,
    groupDid: m.groupDid,
    authorDid: m.author.did,
    text: m.text,
    facets: JSON.stringify(m.facets),
    media: JSON.stringify(m.media),
    embed: m.embed ? JSON.stringify(m.embed) : '',
    replyTo: m.replyTo,
    createdAt: m.createdAt,
    editedAt: m.editedAt,
    hidden: m.hidden,
  };
}

export function eventRow(e: EventView): EventRow {
  return {
    uri: e.uri,
    groupDid: e.groupDid,
    name: e.name,
    description: e.description,
    bannerUrl: e.bannerUrl,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    timezone: e.timezone,
    location: e.location ? JSON.stringify(e.location) : '',
    showAttendees: e.showAttendees,
    shareable: e.shareable,
    requiresApproval: e.requiresApproval,
    capacity: e.capacity,
    hosts: JSON.stringify(e.hosts),
    shareToken: '',
    createdBy: e.createdBy,
    goingCount: e.goingCount,
    createdAt: 0,
    updatedAt: 0,
    cancelled: e.cancelled,
  };
}

export function myRsvpRow(eventUri: string, myDid: string, status: RsvpStatus | null | undefined): RsvpRow | null {
  if (!status) return null;
  return { id: `${eventUri}#${myDid}`, eventUri, attendeeDid: myDid, status, isGuest: false, updatedAt: 0, checkedInAt: 0, checkedInBy: '' };
}

export function eventItem(e: EventView, myDid: string, myRsvp: RsvpStatus | null | undefined): EventItem {
  return {
    event: eventRow(e),
    group: e.group ? groupRow(e.group) : stubGroupRow(e.groupDid),
    location: e.location,
    myRsvp: myRsvpRow(e.uri, myDid, myRsvp),
  };
}

export function sharedEventItem(e: EventSummary, myDid: string, myRsvp: RsvpStatus | null): EventItem {
  const event: EventRow = {
    uri: e.uri,
    groupDid: e.groupDid,
    name: e.name,
    description: e.description,
    bannerUrl: e.bannerUrl,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    timezone: e.timezone,
    location: e.location ? JSON.stringify(e.location) : '',
    showAttendees: e.showAttendees,
    shareable: true,
    requiresApproval: e.requiresApproval,
    capacity: 0,
    hosts: '[]',
    shareToken: '',
    createdBy: '',
    goingCount: e.goingCount,
    createdAt: 0,
    updatedAt: 0,
    cancelled: e.cancelled,
  };
  return { event, group: stubGroupRow(e.groupDid, e.groupName), location: e.location, myRsvp: myRsvpRow(e.uri, myDid, myRsvp) };
}

export function rsvpRow(eventUri: string, r: RsvpView): RsvpRow {
  return {
    id: `${eventUri}#${r.attendee.did}`,
    eventUri,
    attendeeDid: r.attendee.did,
    status: r.status,
    isGuest: r.isGuest,
    updatedAt: r.updatedAt,
    checkedInAt: r.checkedInAt,
    checkedInBy: r.checkedInBy,
  };
}

export function notificationRow(n: NotificationView, myDid: string): NotificationRow {
  return {
    id: n.id,
    recipientDid: myDid,
    kind: n.kind,
    actorDid: n.actor?.did ?? '',
    groupDid: n.groupDid,
    subjectUri: n.subjectUri,
    postUri: n.postUri,
    preview: n.preview,
    createdAt: n.createdAt,
    readAt: n.read ? 1 : 0,
  };
}

/** The group DID a space record URI belongs to: `at:space/<group>/<type>/<key>/...`. */
export function groupOfUri(uri: string): string | null {
  const match = /^at:space\/([^/]+)\//.exec(uri);
  return match ? match[1]! : null;
}
