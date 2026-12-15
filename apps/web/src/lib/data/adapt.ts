/**
 * Turns client-core's parsed views back into the row shapes the screens take. Screens are written
 * against `@dogpark/stdb` rows so the dev gallery can render every state from fixture rows; the live
 * app gets the same data from client-core, which has already parsed the JSON columns, so this file
 * writes them out again. Columns a view does not carry get their "unset" value (0 or '').
 */

import type {
  ChannelGroup,
  ChannelMessageView,
  ChatSummary,
  ChannelView,
  CommentView,
  EventView,
  GroupDetail,
  GroupView as CoreGroupView,
  MemberView as CoreMemberView,
  Person,
  PostView,
  RoleView,
} from '@dogpark/client-core';
import type { EventSummary, GroupSummary, MeResponse, UserSummary } from '@dogpark/shared';
import type { ChannelMessageRow, ChannelRow, ChatRow, CommentRow, EventRow, GroupRow, MembershipRow, RoleRow, UserRow } from '@dogpark/stdb';
import type { ChannelPreview, ChatPreview, GroupView, MemberView, PostItem, Viewer } from '../types.ts';

const json = (value: unknown) => JSON.stringify(value);

export function userRow(p: Person | UserSummary | MeResponse): UserRow {
  return {
    did: p.did,
    handle: p.handle,
    displayName: p.displayName,
    avatarUrl: p.avatarUrl,
    bio: 'bio' in p ? p.bio : '',
    e2eePublicKey: 'e2eePublicKey' in p ? p.e2eePublicKey : 'e2ee' in p ? (p.e2ee.publicKey ?? '') : '',
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Adds people to a DID → row map, keeping rows already there that carry more. */
export function addPeople(map: Map<string, UserRow>, people: Iterable<Person>): void {
  for (const p of people) if (p.known || !map.has(p.did)) map.set(p.did, userRow(p));
}

export function viewerOf(me: MeResponse): Viewer {
  return { user: userRow(me), location: me.location, map: me.map, siteAdmin: me.siteAdmin === true };
}

export function groupRow(g: CoreGroupView): GroupRow {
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
    // Retired columns that every row still carries.
    zipMode: 'off',
    zipList: '[]',
    memberCount: g.memberCount,
    postSeq: g.postSeq,
    createdAt: g.createdAt,
    updatedAt: 0,
    area: g.area ? json(g.area) : '',
  };
}

/** A search result, which carries no area or post count. */
export function summaryRow(g: GroupSummary): GroupRow {
  return {
    did: g.did,
    handle: g.handle,
    name: g.name || g.handle,
    description: g.description,
    avatarUrl: g.avatarUrl,
    bannerUrl: g.bannerUrl,
    visibility: g.visibility,
    joinPolicy: g.joinPolicy,
    listed: g.listed,
    // Retired columns that every row still carries.
    zipMode: 'off',
    zipList: '[]',
    memberCount: g.memberCount,
    postSeq: 0,
    createdAt: 0,
    updatedAt: 0,
    area: '',
  };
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
    powers: json(r.powers),
    permissions: json(r.permissions),
    canAssign: json(r.canAssign),
    isDefault: r.isDefault,
    isBot: r.isBot,
    position: r.position,
  };
}

export function membershipRow(groupDid: string, m: CoreMemberView): MembershipRow {
  return { id: `${groupDid}#${m.did}`, groupDid, memberDid: m.did, roles: json(m.roles.map((r) => r.roleId)), joinedAt: m.joinedAt, confirmed: m.confirmed };
}

export function memberViews(groupDid: string, members: readonly CoreMemberView[]): MemberView[] {
  return members.map((m) => ({ user: userRow(m.person), membership: membershipRow(groupDid, m) }));
}

/** The web's group view (rows plus the viewer's standing) from client-core's group detail. */
export function groupViewOf(detail: GroupDetail & { group: CoreGroupView }): GroupView {
  const did = detail.group.did;
  const group = groupRow(detail.group);
  // The index's count includes the Dog Park service account, which client-core leaves out of
  // `members`; when the members are visible, count those instead.
  if (detail.members.length > 0) group.memberCount = detail.members.length;
  return {
    group,
    roles: detail.roles.map((r) => roleRow(did, r)),
    status: detail.viewer.status,
    roleIds: detail.viewer.roleIds,
    powers: detail.viewer.powers,
    posting: { ...detail.viewer.posting },
  };
}

export function postRow(p: PostView): PostItem {
  return {
    uri: p.uri,
    groupDid: p.groupDid,
    seq: p.seq,
    authorDid: p.author.did,
    text: p.text,
    facets: json(p.facets),
    media: json(p.media),
    embed: p.embed ? json(p.embed) : '',
    createdAt: p.createdAt,
    editedAt: p.editedAt,
    commentCount: p.commentCount,
    hidden: p.hidden,
    poll: p.poll ? json({ options: p.poll.options.map((o) => o.text), endsAt: p.poll.endsAt }) : '',
    pollTally: p.poll ? json(p.poll.options.map((o) => o.votes)) : '',
    myVote: p.poll?.myVote ?? null,
  };
}

export function commentRow(c: CommentView): CommentRow {
  return {
    uri: c.uri,
    postUri: c.postUri,
    parentUri: c.parentUri,
    groupDid: c.groupDid,
    authorDid: c.author.did,
    text: c.text,
    facets: json(c.facets),
    media: json(c.media),
    embed: c.embed ? json(c.embed) : '',
    depth: 0,
    createdAt: c.createdAt,
    editedAt: c.editedAt,
    hidden: c.hidden,
  };
}

export function channelRow(c: ChannelView): ChannelRow {
  return {
    id: c.id,
    groupDid: c.groupDid,
    name: c.name,
    description: c.description,
    readRoles: json(c.readRoles),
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
    facets: json(m.facets),
    media: json(m.media),
    embed: m.embed ? json(m.embed) : '',
    replyTo: m.replyTo,
    createdAt: m.createdAt,
    editedAt: m.editedAt,
    hidden: m.hidden,
  };
}

/** The share token is not in the view: members get the link from `dp.events.shareLink`. */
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
    location: e.location ? json(e.location) : '',
    showAttendees: e.showAttendees,
    shareable: e.shareable,
    requiresApproval: e.requiresApproval,
    capacity: e.capacity,
    hosts: json(e.hosts),
    shareToken: '',
    createdBy: e.createdBy,
    goingCount: e.goingCount,
    createdAt: 0,
    updatedAt: 0,
    cancelled: e.cancelled,
  };
}

/** An event from an API answer (a profile, a shared link), which carries no hosts, share token or capacity. */
export function eventSummaryRow(e: EventSummary): EventRow {
  return {
    uri: e.uri,
    groupDid: e.groupDid,
    name: e.name,
    description: e.description,
    bannerUrl: e.bannerUrl,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    timezone: e.timezone,
    location: e.location ? json(e.location) : '',
    showAttendees: e.showAttendees,
    shareable: false,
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
}

export function chatRow(c: ChatSummary): ChatRow {
  return { id: c.id, kind: c.kind, title: '', createdBy: '', createdAt: c.createdAt, keyEpoch: c.keyEpoch, messageSeq: c.messageSeq, lastMessageAt: c.lastMessageAt, keyedEpoch: c.keyEpoch };
}

/** A chat as lists show it: decrypted title, the other members, the newest message's preview. */
export function chatPreview(c: ChatSummary): ChatPreview {
  return {
    chat: chatRow(c),
    title: c.title,
    others: c.members.filter((m) => !m.isMe).map((m) => userRow(m.person)),
    lastMessage: c.lastMessage ? { senderDid: c.lastMessage.sender.did, text: c.lastMessage.isMine ? `You: ${c.lastMessage.preview}` : c.lastMessage.preview, createdAt: c.lastMessage.createdAt } : null,
    unread: c.unread,
    muted: c.muted,
    changedKeys: c.changedKeys.map(userRow),
  };
}

export function channelPreviews(groups: readonly ChannelGroup[]): ChannelPreview[] {
  return groups.flatMap((g) => (g.group ? g.channels.map((c) => ({ channel: channelRow(c), group: groupRow(g.group!), unread: c.unread })) : []));
}
