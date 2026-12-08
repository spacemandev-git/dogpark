/**
 * Service reducers: every write of `ServiceIndexWrites` (packages/stdb/src/service-index.ts).
 * Only the database owner (the API) may call them. Columns the module maintains (sequence
 * numbers, counters, composite IDs) are recomputed here whatever the caller sends.
 */

import { SenderError, t } from 'spacetimedb/server';
import spacetimedb, {
  channel,
  channelMessage,
  comment,
  event,
  group,
  groupInvite,
  joinRequest,
  membership,
  notification,
  post,
  role,
  user,
  userPrivate,
} from './schema.ts';
import { addNotification, id, nowMs, requireOwner, type Ctx } from './helpers.ts';
import { notifySettingId, type NotifyScope } from '../../packages/shared/src/notify-settings.ts';
import { parsePoll } from '../../packages/shared/src/poll.ts';

const appSessionRow = t.object('AppSessionInput', {
  tokenHash: t.string(),
  did: t.string(),
  client: t.string(),
  createdAt: t.f64(),
  expiresAt: t.f64(),
});
const kvSecretRow = t.object('KvSecretInput', { key: t.string(), value: t.string(), expiresAt: t.f64() });
const pushDeviceRow = t.object('PushDeviceInput', {
  id: t.string(),
  did: t.string(),
  platform: t.string(),
  token: t.string(),
  createdAt: t.f64(),
  lastSeenAt: t.f64(),
});
const mediaRow = t.object('MediaInput', {
  id: t.string(),
  ownerDid: t.string(),
  scopeKind: t.string(),
  scopeId: t.string(),
  kind: t.string(),
  mime: t.string(),
  size: t.f64(),
  width: t.u32(),
  height: t.u32(),
  durationMs: t.f64(),
  name: t.string(),
  status: t.string(),
  error: t.string(),
  encrypted: t.bool(),
  storageKey: t.string(),
  thumbKey: t.string(),
  sha256: t.string(),
  compressed: t.bool(),
  createdAt: t.f64(),
  alt: t.string(),
});

// ---- People, sessions, secrets, devices ---------------------------------------

export const put_user = spacetimedb.reducer({ row: user.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.user.did.find(row.did)) ctx.db.user.did.update(row);
  else ctx.db.user.insert(row);
});

export const put_user_private = spacetimedb.reducer({ row: userPrivate.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.userPrivate.did.find(row.did)) ctx.db.userPrivate.did.update(row);
  else ctx.db.userPrivate.insert(row);
});

export const put_session = spacetimedb.reducer({ row: appSessionRow }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.appSession.tokenHash.find(row.tokenHash)) ctx.db.appSession.tokenHash.update(row);
  else ctx.db.appSession.insert(row);
});

export const delete_session = spacetimedb.reducer({ tokenHash: t.string() }, (ctx, { tokenHash }) => {
  requireOwner(ctx);
  ctx.db.appSession.tokenHash.delete(tokenHash);
});

export const delete_sessions_of = spacetimedb.reducer({ did: t.string() }, (ctx, { did }) => {
  requireOwner(ctx);
  ctx.db.appSession.did.delete(did);
});

/**
 * Cuts a person off from the database: connections they have open stop being them (every view
 * comes back empty and every reducer refuses), for good, and no token from before connects
 * again. For "sign out everywhere"; ending one session does not call this, because a person's
 * devices all share one identity.
 */
export const revoke_identity = spacetimedb.reducer({ did: t.string(), notBefore: t.f64() }, (ctx, { did, notBefore }) => {
  requireOwner(ctx);
  if (!Number.isFinite(notBefore) || notBefore < 1 || notBefore > 9e15) throw new SenderError('Invalid time.');
  ctx.db.identityMap.did.delete(did);
  // Never a value an earlier sign-out had: it is what tells the person's next tokens, and the
  // identity they connect under, from every one before.
  const row = ctx.db.revocation.did.find(did);
  const at = Math.max(Math.floor(notBefore), (row?.notBefore ?? 0) + 1);
  if (row) ctx.db.revocation.did.update({ did, notBefore: at });
  else ctx.db.revocation.insert({ did, notBefore: at });
});

export const put_secret = spacetimedb.reducer({ row: kvSecretRow }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.kvSecret.key.find(row.key)) ctx.db.kvSecret.key.update(row);
  else ctx.db.kvSecret.insert(row);
});

export const delete_secret = spacetimedb.reducer({ key: t.string() }, (ctx, { key }) => {
  requireOwner(ctx);
  ctx.db.kvSecret.key.delete(key);
});

export const put_push_device = spacetimedb.reducer({ row: pushDeviceRow }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.pushDevice.id.find(row.id)) ctx.db.pushDevice.id.update(row);
  else ctx.db.pushDevice.insert(row);
});

export const delete_push_device = spacetimedb.reducer({ id: t.string() }, (ctx, { id: deviceId }) => {
  requireOwner(ctx);
  ctx.db.pushDevice.id.delete(deviceId);
});

// ---- Groups, roles, members ----------------------------------------------------

export const put_group = spacetimedb.reducer({ row: group.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const existing = ctx.db.group.did.find(row.did);
  if (existing) {
    ctx.db.group.did.update({ ...row, memberCount: existing.memberCount, postSeq: existing.postSeq });
  } else {
    let postSeq = 0;
    for (const p of ctx.db.post.byGroupSeq.filter(row.did)) postSeq = Math.max(postSeq, p.seq);
    ctx.db.group.insert({ ...row, memberCount: 0, postSeq });
    recountMembers(ctx, row.did);
  }
});

export const delete_group = spacetimedb.reducer({ did: t.string() }, (ctx, { did }) => {
  requireOwner(ctx);
  ctx.db.group.did.delete(did);
  ctx.db.role.groupDid.delete(did);
  ctx.db.membership.groupDid.delete(did);
  ctx.db.groupInvite.groupDid.delete(did);
  ctx.db.joinRequest.groupDid.delete(did);
  ctx.db.post.byGroupSeq.delete(did);
  ctx.db.pollVote.groupDid.delete(did);
  ctx.db.comment.groupDid.delete(did);
  for (const ch of [...ctx.db.channel.groupDid.filter(did)]) removeChannel(ctx, ch.id);
  ctx.db.channelMessage.groupDid.delete(did);
  for (const ev of [...ctx.db.event.groupDid.filter(did)]) removeEvent(ctx, ev.uri);
});

export const put_role = spacetimedb.reducer({ row: role.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const full = { ...row, id: id(row.groupDid, row.roleId) };
  const before = ctx.db.role.id.find(full.id);
  if (before) ctx.db.role.id.update(full);
  else ctx.db.role.insert(full);
  // Which role is the bot's decides who counts as a member.
  if (full.isBot || before?.isBot) recountMembers(ctx, row.groupDid);
});

export const delete_role = spacetimedb.reducer({ groupDid: t.string(), roleId: t.string() }, (ctx, a) => {
  requireOwner(ctx);
  const before = ctx.db.role.id.find(id(a.groupDid, a.roleId));
  ctx.db.role.id.delete(id(a.groupDid, a.roleId));
  if (before?.isBot) recountMembers(ctx, a.groupDid);
});

export const put_membership = spacetimedb.reducer({ row: membership.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const full = { ...row, id: id(row.groupDid, row.memberDid) };
  if (ctx.db.membership.id.find(full.id)) ctx.db.membership.id.update(full);
  else ctx.db.membership.insert(full);
  recountMembers(ctx, row.groupDid);
  ctx.db.groupInvite.id.delete(full.id);
  ctx.db.joinRequest.id.delete(full.id);
});

export const delete_membership = spacetimedb.reducer({ groupDid: t.string(), memberDid: t.string() }, (ctx, a) => {
  requireOwner(ctx);
  if (ctx.db.membership.id.delete(id(a.groupDid, a.memberDid))) recountMembers(ctx, a.groupDid);
  // Their RSVPs and tickets to the group's events, unless they came as a guest through a share
  // link (a guest's RSVP never depended on membership).
  for (const ev of [...ctx.db.event.groupDid.filter(a.groupDid)]) {
    const r = ctx.db.rsvp.id.find(id(ev.uri, a.memberDid));
    if (r && !r.isGuest) removeRsvp(ctx, ev.uri, a.memberDid);
  }
  for (const ch of [...ctx.db.channel.groupDid.filter(a.groupDid)]) {
    ctx.db.channelRead.id.delete(id(ch.id, a.memberDid));
  }
});

export const put_invite = spacetimedb.reducer({ row: groupInvite.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const full = { ...row, id: id(row.groupDid, row.memberDid) };
  if (ctx.db.groupInvite.id.find(full.id)) ctx.db.groupInvite.id.update(full);
  else ctx.db.groupInvite.insert(full);
});

export const delete_invite = spacetimedb.reducer({ groupDid: t.string(), memberDid: t.string() }, (ctx, a) => {
  requireOwner(ctx);
  ctx.db.groupInvite.id.delete(id(a.groupDid, a.memberDid));
});

export const put_join_request = spacetimedb.reducer({ row: joinRequest.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const full = { ...row, id: id(row.groupDid, row.memberDid) };
  if (ctx.db.joinRequest.id.find(full.id)) ctx.db.joinRequest.id.update(full);
  else ctx.db.joinRequest.insert(full);
});

export const delete_join_request = spacetimedb.reducer({ groupDid: t.string(), memberDid: t.string() }, (ctx, a) => {
  requireOwner(ctx);
  ctx.db.joinRequest.id.delete(id(a.groupDid, a.memberDid));
});

// ---- Posts and comments ----------------------------------------------------------

export const put_post = spacetimedb.reducer({ row: post.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const existing = ctx.db.post.uri.find(row.uri);
  if (existing) {
    if (existing.groupDid !== row.groupDid) throw new SenderError('A post cannot move to another group.');
    // Votes name options by position, so they mean nothing once the options change.
    const samePoll = (parsePoll(existing.poll)?.options ?? []).join('\n') === (parsePoll(row.poll)?.options ?? []).join('\n');
    if (!samePoll) ctx.db.pollVote.postUri.delete(row.uri);
    ctx.db.post.uri.update({ ...row, seq: existing.seq, commentCount: existing.commentCount, pollTally: samePoll ? existing.pollTally : tallyOf(ctx, row.uri, row.poll) });
    return;
  }
  const g = ctx.db.group.did.find(row.groupDid);
  if (!g) throw new SenderError('Unknown group.');
  const seq = g.postSeq + 1;
  ctx.db.group.did.update({ ...g, postSeq: seq });
  let comments = 0;
  for (const _ of ctx.db.comment.postUri.filter(row.uri)) comments++;
  // Votes outlive a post only when it leaves the index and comes back unchanged (a reactivated account).
  ctx.db.post.insert({ ...row, seq, commentCount: comments, pollTally: tallyOf(ctx, row.uri, row.poll) });
});

export const delete_post = spacetimedb.reducer({ uri: t.string() }, (ctx, { uri }) => {
  requireOwner(ctx);
  ctx.db.post.uri.delete(uri);
  ctx.db.comment.postUri.delete(uri);
  ctx.db.pollVote.postUri.delete(uri);
});

/** `option` -1 takes the vote back. */
export const set_poll_vote = spacetimedb.reducer(
  { postUri: t.string(), voterDid: t.string(), option: t.i32(), at: t.f64() },
  (ctx, a) => {
    requireOwner(ctx);
    const p = ctx.db.post.uri.find(a.postUri);
    const poll = p ? parsePoll(p.poll) : null;
    if (!p || !poll) throw new SenderError('That post has no poll.');
    if (p.hidden) throw new SenderError('This post has been hidden by the moderators.');
    if (a.at >= poll.endsAt || nowMs(ctx) >= poll.endsAt) throw new SenderError('This poll has closed.');
    const rowId = id(a.postUri, a.voterDid);
    if (a.option < 0) {
      ctx.db.pollVote.id.delete(rowId);
    } else {
      if (a.option >= poll.options.length) throw new SenderError('That poll has no such option.');
      const row = { id: rowId, postUri: a.postUri, groupDid: p.groupDid, voterDid: a.voterDid, option: a.option, votedAt: a.at };
      if (ctx.db.pollVote.id.find(rowId)) ctx.db.pollVote.id.update(row);
      else ctx.db.pollVote.insert(row);
    }
    ctx.db.post.uri.update({ ...p, pollTally: tallyOf(ctx, a.postUri, p.poll) });
  },
);

export const put_comment = spacetimedb.reducer({ row: comment.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.comment.uri.find(row.uri)) {
    ctx.db.comment.uri.update(row);
    return;
  }
  ctx.db.comment.insert(row);
  adjustCommentCount(ctx, row.postUri, 1);
});

export const delete_comment = spacetimedb.reducer({ uri: t.string() }, (ctx, { uri }) => {
  requireOwner(ctx);
  const root = ctx.db.comment.uri.find(uri);
  if (!root) return;
  // Breadth-first over replies; a malformed cycle cannot loop because each comment is deleted
  // before its replies are visited.
  let removed = 0;
  const queue = [uri];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (!ctx.db.comment.uri.delete(next)) continue;
    removed++;
    for (const reply of ctx.db.comment.parentUri.filter(next)) queue.push(reply.uri);
  }
  adjustCommentCount(ctx, root.postUri, -removed);
});

export const set_hidden = spacetimedb.reducer({ uri: t.string(), hidden: t.bool() }, (ctx, { uri, hidden }) => {
  requireOwner(ctx);
  const p = ctx.db.post.uri.find(uri);
  if (p) {
    ctx.db.post.uri.update({ ...p, hidden });
    return;
  }
  const c = ctx.db.comment.uri.find(uri);
  if (c) {
    ctx.db.comment.uri.update({ ...c, hidden });
    return;
  }
  const m = ctx.db.channelMessage.uri.find(uri);
  if (m) {
    ctx.db.channelMessage.uri.update({ ...m, hidden });
    return;
  }
  throw new SenderError('Nothing with that URI is indexed.');
});

// ---- Channels -------------------------------------------------------------------

export const put_channel = spacetimedb.reducer({ row: channel.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const existing = ctx.db.channel.id.find(row.id);
  if (existing) {
    ctx.db.channel.id.update({ ...row, messageSeq: existing.messageSeq, lastMessageAt: existing.lastMessageAt });
  } else {
    ctx.db.channel.insert({ ...row, messageSeq: 0, lastMessageAt: 0 });
  }
});

export const delete_channel = spacetimedb.reducer({ channelId: t.string() }, (ctx, { channelId }) => {
  requireOwner(ctx);
  removeChannel(ctx, channelId);
});

export const put_channel_message = spacetimedb.reducer({ row: channelMessage.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  const existing = ctx.db.channelMessage.uri.find(row.uri);
  if (existing) {
    if (existing.channelId !== row.channelId) throw new SenderError('A message cannot move to another channel.');
    ctx.db.channelMessage.uri.update({ ...row, seq: existing.seq });
    return;
  }
  const ch = ctx.db.channel.id.find(row.channelId);
  if (!ch) throw new SenderError('Unknown channel.');
  const seq = ch.messageSeq + 1;
  ctx.db.channel.id.update({ ...ch, messageSeq: seq, lastMessageAt: Math.max(ch.lastMessageAt, row.createdAt) });
  ctx.db.channelMessage.insert({ ...row, groupDid: ch.groupDid, seq });
});

export const delete_channel_message = spacetimedb.reducer({ uri: t.string() }, (ctx, { uri }) => {
  requireOwner(ctx);
  ctx.db.channelMessage.uri.delete(uri);
});

// ---- Events, RSVPs, tickets --------------------------------------------------------

export const put_event = spacetimedb.reducer({ row: event.rowType }, (ctx, { row }) => {
  requireOwner(ctx);
  if (row.shareToken) {
    for (const other of ctx.db.event.shareToken.filter(row.shareToken)) {
      if (other.uri !== row.uri) throw new SenderError('That share token is already in use.');
    }
  }
  const existing = ctx.db.event.uri.find(row.uri);
  if (existing) {
    ctx.db.event.uri.update({ ...row, goingCount: existing.goingCount });
  } else {
    let going = 0;
    for (const r of ctx.db.rsvp.eventUri.filter(row.uri)) if (r.status === 'going') going++;
    ctx.db.event.insert({ ...row, goingCount: going });
  }
});

export const delete_event = spacetimedb.reducer({ uri: t.string() }, (ctx, { uri }) => {
  requireOwner(ctx);
  removeEvent(ctx, uri);
});

const RSVP_STATUSES = ['going', 'interested', 'declined', 'requested'];

export const set_rsvp = spacetimedb.reducer(
  {
    eventUri: t.string(),
    attendeeDid: t.string(),
    status: t.string(),
    isGuest: t.bool(),
    updatedAt: t.f64(),
    ticketCode: t.string(),
  },
  (ctx, a) => {
    requireOwner(ctx);
    if (!RSVP_STATUSES.includes(a.status)) throw new SenderError('Unknown RSVP status.');
    const rowId = id(a.eventUri, a.attendeeDid);
    const existing = ctx.db.rsvp.id.find(rowId);
    const going = a.status === 'going';
    if (going) {
      const ticket = ctx.db.ticket.id.find(rowId);
      if (!ticket) {
        if (!a.ticketCode) throw new SenderError('A ticket code is required for going.');
        ctx.db.ticket.insert({
          id: rowId,
          eventUri: a.eventUri,
          attendeeDid: a.attendeeDid,
          code: a.ticketCode,
          issuedAt: nowMs(ctx),
        });
      }
    } else {
      ctx.db.ticket.id.delete(rowId);
    }
    const row = {
      id: rowId,
      eventUri: a.eventUri,
      attendeeDid: a.attendeeDid,
      status: a.status,
      isGuest: a.isGuest,
      updatedAt: a.updatedAt,
      checkedInAt: going && existing ? existing.checkedInAt : 0,
      checkedInBy: going && existing ? existing.checkedInBy : '',
    };
    if (existing) ctx.db.rsvp.id.update(row);
    else ctx.db.rsvp.insert(row);
    const wasGoing = existing?.status === 'going';
    if (wasGoing !== going) adjustGoing(ctx, a.eventUri, going ? 1 : -1);
  },
);

export const delete_rsvp = spacetimedb.reducer({ eventUri: t.string(), attendeeDid: t.string() }, (ctx, a) => {
  requireOwner(ctx);
  removeRsvp(ctx, a.eventUri, a.attendeeDid);
});

export const check_in = spacetimedb.reducer(
  { eventUri: t.string(), attendeeDid: t.string(), byDid: t.string(), at: t.f64() },
  (ctx, a) => {
    requireOwner(ctx);
    const rowId = id(a.eventUri, a.attendeeDid);
    const r = ctx.db.rsvp.id.find(rowId);
    if (!r || r.status !== 'going' || !ctx.db.ticket.id.find(rowId)) {
      throw new SenderError('This person has no ticket for the event.');
    }
    if (r.checkedInAt > 0) return;
    ctx.db.rsvp.id.update({ ...r, checkedInAt: a.at, checkedInBy: a.byDid });
  },
);

export const undo_check_in = spacetimedb.reducer({ eventUri: t.string(), attendeeDid: t.string() }, (ctx, a) => {
  requireOwner(ctx);
  const r = ctx.db.rsvp.id.find(id(a.eventUri, a.attendeeDid));
  if (r && r.checkedInAt > 0) ctx.db.rsvp.id.update({ ...r, checkedInAt: 0, checkedInBy: '' });
});

// ---- Media and notifications ----------------------------------------------------------

export const put_media = spacetimedb.reducer({ row: mediaRow }, (ctx, { row }) => {
  requireOwner(ctx);
  if (ctx.db.media.id.find(row.id)) ctx.db.media.id.update(row);
  else ctx.db.media.insert(row);
});

export const delete_media = spacetimedb.reducer({ id: t.string() }, (ctx, { id: mediaId }) => {
  requireOwner(ctx);
  ctx.db.media.id.delete(mediaId);
});

export const notify = spacetimedb.reducer({ items: t.array(notification.rowType) }, (ctx, { items }) => {
  requireOwner(ctx);
  for (const item of items) {
    if (item.recipientDid === item.actorDid) continue;
    addNotification(ctx, item);
  }
});

/** Stores one notification setting, or deletes it when `settings` is empty (the defaults). */
export const set_notify_setting = spacetimedb.reducer(
  { did: t.string(), scope: t.string(), target: t.string(), settings: t.string(), updatedAt: t.f64() },
  (ctx, row) => {
    requireOwner(ctx);
    const rowId = notifySettingId(row.did, row.scope as NotifyScope, row.target);
    if (!row.settings) {
      ctx.db.notifySetting.id.delete(rowId);
      return;
    }
    const next = { id: rowId, ...row };
    if (ctx.db.notifySetting.id.find(rowId)) ctx.db.notifySetting.id.update(next);
    else ctx.db.notifySetting.insert(next);
  },
);

// ---- Helpers (not exported: the module entry may export only reducers and views) ----------

/**
 * Counts a group's people again. The Dog Park service account is a member of every group (it
 * holds the bot role so the reconciler can read the group's spaces) and is nobody's neighbour,
 * so whoever holds a bot role is not counted. Counted afresh rather than adjusted: roles and
 * memberships reach the index in no particular order, and a count kept by adding and
 * subtracting would stay wrong after one of them arrived late.
 */
function recountMembers(ctx: Ctx, groupDid: string): void {
  const g = ctx.db.group.did.find(groupDid);
  if (!g) return;
  const bots = new Set<string>();
  for (const r of ctx.db.role.groupDid.filter(groupDid)) if (r.isBot) bots.add(r.roleId);
  let count = 0;
  for (const m of ctx.db.membership.groupDid.filter(groupDid)) {
    if (bots.size === 0 || !rolesOf(m.roles).some((roleId) => bots.has(roleId))) count++;
  }
  if (count !== g.memberCount) ctx.db.group.did.update({ ...g, memberCount: count });
}

/** A membership's role IDs. The column is JSON the API wrote; anything else is no roles. */
function rolesOf(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** `post.pollTally`, counted from the votes: empty without a poll. */
function tallyOf(ctx: Ctx, postUri: string, pollJson: string): string {
  const poll = parsePoll(pollJson);
  if (!poll) return '';
  const counts: number[] = poll.options.map(() => 0);
  for (const v of ctx.db.pollVote.postUri.filter(postUri)) if (v.option < counts.length) counts[v.option]!++;
  return JSON.stringify(counts);
}

function adjustCommentCount(ctx: Ctx, postUri: string, delta: number): void {
  const p = ctx.db.post.uri.find(postUri);
  if (p) ctx.db.post.uri.update({ ...p, commentCount: Math.max(0, p.commentCount + delta) });
}

function adjustGoing(ctx: Ctx, eventUri: string, delta: number): void {
  const ev = ctx.db.event.uri.find(eventUri);
  if (ev) ctx.db.event.uri.update({ ...ev, goingCount: Math.max(0, ev.goingCount + delta) });
}

function removeRsvp(ctx: Ctx, eventUri: string, attendeeDid: string): void {
  const rowId = id(eventUri, attendeeDid);
  const r = ctx.db.rsvp.id.find(rowId);
  ctx.db.ticket.id.delete(rowId);
  if (!r) return;
  ctx.db.rsvp.id.delete(rowId);
  if (r.status === 'going') adjustGoing(ctx, eventUri, -1);
}

function removeChannel(ctx: Ctx, channelId: string): void {
  ctx.db.channel.id.delete(channelId);
  ctx.db.channelMessage.byChannelSeq.delete(channelId);
  ctx.db.channelRead.channelId.delete(channelId);
}

function removeEvent(ctx: Ctx, uri: string): void {
  ctx.db.event.uri.delete(uri);
  ctx.db.rsvp.eventUri.delete(uri);
  ctx.db.ticket.eventUri.delete(uri);
}
