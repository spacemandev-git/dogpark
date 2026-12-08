/**
 * The views clients subscribe to: exactly `Views` in packages/stdb/src/contract.ts, with the
 * access rules in that file. Each view resolves the caller's DID from `identity_map`, answers an
 * empty set when the caller may not read, and touches only indexed rows.
 */

import { Range, t } from 'spacetimedb/server';
import spacetimedb, {
  channel,
  channelMessage,
  channelRead,
  chat,
  chatKey,
  chatMember,
  chatMessage,
  comment,
  event,
  group,
  groupInvite,
  joinRequest,
  membership,
  notification,
  notifySetting,
  pollVote,
  post,
  role,
  rsvp,
  ticket,
  userPrivate,
} from './schema.ts';
import {
  VIEW_LIMIT_MAX,
  canReadChannel,
  canReadGroup,
  didOf,
  hasPower,
  id,
  membershipOf,
  newestRows,
  stringArray,
  type Db,
} from './helpers.ts';

const opts = (name: string) => ({ name, public: true as const });

// ---- Me ---------------------------------------------------------------------

export const my_profile = spacetimedb.view(opts('my_profile'), t.array(userPrivate.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const row = ctx.db.userPrivate.did.find(me);
  return row ? [row] : [];
});

export const my_memberships = spacetimedb.view(opts('my_memberships'), t.array(membership.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.membership.memberDid.filter(me)] : [];
});

export const my_groups = spacetimedb.view(opts('my_groups'), t.array(group.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const out = [];
  for (const m of ctx.db.membership.memberDid.filter(me)) {
    const g = ctx.db.group.did.find(m.groupDid);
    if (g) out.push(g);
  }
  return out;
});

export const my_invites = spacetimedb.view(opts('my_invites'), t.array(groupInvite.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.groupInvite.memberDid.filter(me)] : [];
});

export const my_join_requests = spacetimedb.view(opts('my_join_requests'), t.array(joinRequest.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.joinRequest.memberDid.filter(me)] : [];
});

// ---- One group ------------------------------------------------------------------

export const group_by_did = spacetimedb.view(
  opts('group_by_did'),
  { groupDid: t.string() },
  t.array(group.rowType),
  (ctx, { groupDid }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me) return [];
    const g = ctx.db.group.did.find(groupDid);
    if (!g) return [];
    // Also shown to someone invited to it or waiting to join, so an unlisted private group can
    // still render its invite or pending request.
    const allowed =
      g.listed ||
      canReadGroup(ctx.db, groupDid, me) ||
      !!ctx.db.groupInvite.id.find(id(groupDid, me)) ||
      !!ctx.db.joinRequest.id.find(id(groupDid, me));
    return allowed ? [g] : [];
  },
);

export const group_roles = spacetimedb.view(
  opts('group_roles'),
  { groupDid: t.string() },
  t.array(role.rowType),
  (ctx, { groupDid }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me || !canReadGroup(ctx.db, groupDid, me)) return [];
    return [...ctx.db.role.groupDid.filter(groupDid)];
  },
);

export const group_members = spacetimedb.view(
  opts('group_members'),
  { groupDid: t.string() },
  t.array(membership.rowType),
  (ctx, { groupDid }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me || !canReadGroup(ctx.db, groupDid, me)) return [];
    return [...ctx.db.membership.groupDid.filter(groupDid)];
  },
);

export const group_join_requests = spacetimedb.view(
  opts('group_join_requests'),
  { groupDid: t.string() },
  t.array(joinRequest.rowType),
  (ctx, { groupDid }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me || !hasPower(ctx.db, groupDid, me, 'manageMembers')) return [];
    return [...ctx.db.joinRequest.groupDid.filter(groupDid)];
  },
);

export const group_invites = spacetimedb.view(
  opts('group_invites'),
  { groupDid: t.string() },
  t.array(groupInvite.rowType),
  (ctx, { groupDid }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me || !hasPower(ctx.db, groupDid, me, 'manageMembers')) return [];
    return [...ctx.db.groupInvite.groupDid.filter(groupDid)];
  },
);

// ---- Posts and comments -----------------------------------------------------------

type HiddenRow = { hidden: boolean; authorDid: string };

/** Hidden rows reach only their author and holders of `moderate`. */
function visibility(db: Db, groupDid: string, me: string): (row: HiddenRow) => boolean {
  let moderator: boolean | undefined;
  return (row) => {
    if (!row.hidden || row.authorDid === me) return true;
    moderator ??= hasPower(db, groupDid, me, 'moderate');
    return moderator;
  };
}

function newestPosts(db: Db, groupDid: string, me: string, limit: number) {
  const g = db.group.did.find(groupDid);
  if (!g) return [];
  return newestRows(
    (range: Range<number>) => db.post.byGroupSeq.filter([groupDid, range]),
    g.postSeq,
    limit,
    0,
    visibility(db, groupDid, me),
  );
}

export const home_posts = spacetimedb.view(
  opts('home_posts'),
  { perGroup: t.u32() },
  t.array(post.rowType),
  (ctx, { perGroup }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me) return [];
    const out = [];
    for (const m of ctx.db.membership.memberDid.filter(me)) out.push(...newestPosts(ctx.db, m.groupDid, me, perGroup));
    return out;
  },
);

export const group_posts = spacetimedb.view(
  opts('group_posts'),
  { groupDid: t.string(), limit: t.u32() },
  t.array(post.rowType),
  (ctx, { groupDid, limit }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me || !canReadGroup(ctx.db, groupDid, me)) return [];
    return newestPosts(ctx.db, groupDid, me, limit);
  },
);

/** A post the caller may see: its group is readable and, if hidden, they may see hidden rows. */
function readablePost(db: Db, postUri: string, me: string) {
  const p = db.post.uri.find(postUri);
  if (!p || !canReadGroup(db, p.groupDid, me)) return undefined;
  return visibility(db, p.groupDid, me)(p) ? p : undefined;
}

export const post_by_uri = spacetimedb.view(
  opts('post_by_uri'),
  { postUri: t.string() },
  t.array(post.rowType),
  (ctx, { postUri }) => {
    const me = didOf(ctx.db, ctx.sender);
    const p = me ? readablePost(ctx.db, postUri, me) : undefined;
    return p ? [p] : [];
  },
);

export const post_comments = spacetimedb.view(
  opts('post_comments'),
  { postUri: t.string() },
  t.array(comment.rowType),
  (ctx, { postUri }) => {
    const me = didOf(ctx.db, ctx.sender);
    const p = me ? readablePost(ctx.db, postUri, me) : undefined;
    if (!me || !p) return [];
    return [...ctx.db.comment.postUri.filter(postUri)].filter(visibility(ctx.db, p.groupDid, me));
  },
);

/** My votes, in groups I can still read, newest first. */
export const my_poll_votes = spacetimedb.view(opts('my_poll_votes'), t.array(pollVote.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const readable = new Map<string, boolean>();
  const mine = [...ctx.db.pollVote.voterDid.filter(me)].filter((v) => {
    let ok = readable.get(v.groupDid);
    if (ok === undefined) readable.set(v.groupDid, (ok = canReadGroup(ctx.db, v.groupDid, me)));
    return ok;
  });
  return mine.sort((a, b) => b.votedAt - a.votedAt).slice(0, VIEW_LIMIT_MAX);
});

// ---- Channels ------------------------------------------------------------------------

export const my_channels = spacetimedb.view(opts('my_channels'), t.array(channel.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const out = [];
  for (const m of ctx.db.membership.memberDid.filter(me)) {
    for (const ch of ctx.db.channel.groupDid.filter(m.groupDid)) {
      if (canReadChannel(ctx.db, ch, me)) out.push(ch);
    }
  }
  return out;
});

export const channel_messages = spacetimedb.view(
  opts('channel_messages'),
  { channelId: t.string(), limit: t.u32() },
  t.array(channelMessage.rowType),
  (ctx, { channelId, limit }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me) return [];
    const ch = ctx.db.channel.id.find(channelId);
    if (!ch || !canReadChannel(ctx.db, ch, me)) return [];
    return newestRows(
      (range: Range<number>) => ctx.db.channelMessage.byChannelSeq.filter([channelId, range]),
      ch.messageSeq,
      limit,
      0,
      visibility(ctx.db, ch.groupDid, me),
    );
  },
);

export const my_channel_reads = spacetimedb.view(opts('my_channel_reads'), t.array(channelRead.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.channelRead.memberDid.filter(me)] : [];
});

// ---- Events --------------------------------------------------------------------------

export const my_events = spacetimedb.view(opts('my_events'), t.array(event.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const out = [];
  const seen = new Set<string>();
  for (const m of ctx.db.membership.memberDid.filter(me)) {
    for (const ev of ctx.db.event.groupDid.filter(m.groupDid)) {
      seen.add(ev.uri);
      out.push(ev);
    }
  }
  for (const r of ctx.db.rsvp.attendeeDid.filter(me)) {
    if (seen.has(r.eventUri)) continue;
    const ev = ctx.db.event.uri.find(r.eventUri);
    if (!ev) continue;
    seen.add(ev.uri);
    // Not a member of the event's group: never hand out the share link.
    out.push(membershipOf(ctx.db, ev.groupDid, me) ? ev : { ...ev, shareToken: '' });
  }
  return out;
});

export const event_rsvps = spacetimedb.view(
  opts('event_rsvps'),
  { eventUri: t.string() },
  t.array(rsvp.rowType),
  (ctx, { eventUri }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me) return [];
    const ev = ctx.db.event.uri.find(eventUri);
    if (!ev) return [];
    const isMember = membershipOf(ctx.db, ev.groupDid, me) !== undefined;
    const isAdmin =
      stringArray(ev.hosts).includes(me) || (isMember && hasPower(ctx.db, ev.groupDid, me, 'manageEvents'));
    const all = [...ctx.db.rsvp.eventUri.filter(eventUri)];
    if (isAdmin) return all;
    const mine = all.filter((r) => r.attendeeDid === me);
    const mayList = ev.showAttendees && (isMember || mine.length > 0);
    if (!mayList) return mine;
    return all.filter((r) => r.attendeeDid === me || r.status === 'going' || r.status === 'interested');
  },
);

export const my_rsvps = spacetimedb.view(opts('my_rsvps'), t.array(rsvp.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.rsvp.attendeeDid.filter(me)] : [];
});

export const my_tickets = spacetimedb.view(opts('my_tickets'), t.array(ticket.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.ticket.attendeeDid.filter(me)] : [];
});

// ---- Notifications -------------------------------------------------------------------

export const my_notifications = spacetimedb.view(
  opts('my_notifications'),
  { limit: t.u32() },
  t.array(notification.rowType),
  (ctx, { limit }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me) return [];
    const want = Math.min(limit, VIEW_LIMIT_MAX);
    const rows = [...ctx.db.notification.recipientDid.filter(me)];
    rows.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return rows.slice(0, want);
  },
);

export const my_notify_settings = spacetimedb.view(opts('my_notify_settings'), t.array(notifySetting.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.notifySetting.did.filter(me)] : [];
});

// ---- Chats -----------------------------------------------------------------------------

export const my_chats = spacetimedb.view(opts('my_chats'), t.array(chat.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const out = [];
  for (const m of ctx.db.chatMember.memberDid.filter(me)) {
    const c = ctx.db.chat.id.find(m.chatId);
    if (c) out.push(c);
  }
  return out;
});

export const my_chat_members = spacetimedb.view(opts('my_chat_members'), t.array(chatMember.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  if (!me) return [];
  const out = [];
  for (const m of ctx.db.chatMember.memberDid.filter(me)) out.push(...ctx.db.chatMember.chatId.filter(m.chatId));
  return out;
});

export const my_chat_keys = spacetimedb.view(opts('my_chat_keys'), t.array(chatKey.rowType), (ctx) => {
  const me = didOf(ctx.db, ctx.sender);
  return me ? [...ctx.db.chatKey.recipientDid.filter(me)] : [];
});

export const chat_messages = spacetimedb.view(
  opts('chat_messages'),
  { chatId: t.string(), limit: t.u32() },
  t.array(chatMessage.rowType),
  (ctx, { chatId, limit }) => {
    const me = didOf(ctx.db, ctx.sender);
    if (!me) return [];
    const m = ctx.db.chatMember.id.find(id(chatId, me));
    const c = ctx.db.chat.id.find(chatId);
    if (!m || !c) return [];
    return newestRows(
      (range: Range<number>) => ctx.db.chatMessage.byChatSeq.filter([chatId, range]),
      c.messageSeq,
      limit,
      m.joinedSeq,
      () => true,
    );
  },
);
