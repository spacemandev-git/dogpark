/**
 * An in-memory `ServiceIndex` for route tests. It follows the semantics `service-index.ts`
 * documents for each write (sequence numbers, counters, cascades, ticket rules), so a test that
 * passes against it exercises the same contract the SpacetimeDB module implements.
 */

import { compositeId, notifyLevelFor, notifySettingId, parsePoll } from '@dogpark/shared';
import type {
  AppSessionRow,
  ChannelMessageRow,
  ChannelRow,
  ChatMemberRow,
  ChatMessageRow,
  CommentRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  JoinRequestRow,
  KvSecretRow,
  MediaRow,
  MembershipRow,
  NotificationRow,
  NotifySettingRow,
  PollVoteRow,
  PostRow,
  PushDeviceRow,
  RoleRow,
  RsvpInput,
  RsvpRow,
  ServiceIndex,
  TicketRow,
  UserPrivateRow,
  UserRow,
} from '@dogpark/stdb';

export interface MemoryIndex extends ServiceIndex {
  /** Every notification, oldest first. */
  readonly notifications: NotificationRow[];
  /** Chat rows tests can seed. */
  readonly chatMembers: Map<string, ChatMemberRow>;
  /** Who was cut off from the database, and from when. */
  readonly revoked: Map<string, number>;
  /** Every post, for assertions. */
  allPosts(): PostRow[];
  /** Every poll vote, for assertions. */
  allPollVotes(): PollVoteRow[];
  allComments(): CommentRow[];
}

const copy = <T>(row: T): T => ({ ...row });

export function createMemoryIndex(): MemoryIndex {
  const users = new Map<string, UserRow>();
  const userPrivate = new Map<string, UserPrivateRow>();
  const sessions = new Map<string, AppSessionRow>();
  const revoked = new Map<string, number>();
  const secrets = new Map<string, KvSecretRow>();
  const pushDevices = new Map<string, PushDeviceRow>();
  const groups = new Map<string, GroupRow>();
  const roles = new Map<string, RoleRow>();
  const memberships = new Map<string, MembershipRow>();
  const invites = new Map<string, GroupInviteRow>();
  const joinRequests = new Map<string, JoinRequestRow>();
  const posts = new Map<string, PostRow>();
  const pollVotes = new Map<string, PollVoteRow>();
  const tallyOf = (uri: string, pollJson: string): string => {
    const poll = parsePoll(pollJson);
    if (!poll) return '';
    const counts = poll.options.map(() => 0);
    for (const v of pollVotes.values()) if (v.postUri === uri && v.option < counts.length) counts[v.option]!++;
    return JSON.stringify(counts);
  };
  const comments = new Map<string, CommentRow>();
  const channels = new Map<string, ChannelRow>();
  const messages = new Map<string, ChannelMessageRow>();
  const channelReads = new Map<string, { channelId: string; memberDid: string }>();
  const events = new Map<string, EventRow>();
  const rsvps = new Map<string, RsvpRow>();
  const tickets = new Map<string, TicketRow>();
  const media = new Map<string, MediaRow>();
  const chatMembers = new Map<string, ChatMemberRow>();
  const notifications: NotificationRow[] = [];
  const notifySettings = new Map<string, NotifySettingRow>();
  const notificationListeners = new Set<(row: NotificationRow) => void>();
  const chatListeners = new Set<(row: ChatMessageRow) => void>();
  let nextNotificationId = 1n;

  const recount = (groupDid: string) => {
    const group = groups.get(groupDid);
    if (!group) return;
    // As the module counts: whoever holds a bot role (the Dog Park service account) is not a member to count.
    const bots = new Set([...roles.values()].filter((r) => r.groupDid === groupDid && r.isBot).map((r) => r.roleId));
    const holdsBot = (json: string) => (JSON.parse(json) as string[]).some((id) => bots.has(id));
    group.memberCount = [...memberships.values()].filter((m) => m.groupDid === groupDid && !holdsBot(m.roles)).length;
  };

  const recountGoing = (eventUri: string) => {
    const event = events.get(eventUri);
    if (event) event.goingCount = [...rsvps.values()].filter((r) => r.eventUri === eventUri && r.status === 'going').length;
  };

  const deleteCommentTree = (uri: string) => {
    const comment = comments.get(uri);
    if (!comment) return;
    comments.delete(uri);
    const post = posts.get(comment.postUri);
    if (post) post.commentCount = Math.max(0, post.commentCount - 1);
    for (const child of [...comments.values()]) if (child.parentUri === uri) deleteCommentTree(child.uri);
  };

  const deleteEventCascade = (uri: string) => {
    events.delete(uri);
    for (const [id, r] of rsvps) if (r.eventUri === uri) rsvps.delete(id);
    for (const [id, t] of tickets) if (t.eventUri === uri) tickets.delete(id);
  };

  const deleteChannelCascade = (channelId: string) => {
    channels.delete(channelId);
    for (const [uri, m] of messages) if (m.channelId === channelId) messages.delete(uri);
    for (const [id, r] of channelReads) if (r.channelId === channelId) channelReads.delete(id);
  };

  const index: MemoryIndex = {
    notifications,
    chatMembers,
    revoked,
    allPosts: () => [...posts.values()].map(copy),
    allPollVotes: () => [...pollVotes.values()].map(copy),
    allComments: () => [...comments.values()].map(copy),

    async ready() {},
    isConnected: () => true,
    // A write here is applied as it is called, so no write is ever on its way.
    whenSettled: async (step) => step(),
    async close() {},

    // ----- Reads ---------------------------------------------------------------------------------
    getUser: (did) => (users.has(did) ? copy(users.get(did)!) : undefined),
    getUserByHandle: (handle) => {
      for (const user of users.values()) if (user.handle === handle) return copy(user);
      return undefined;
    },
    getUserPrivate: (did) => (userPrivate.has(did) ? copy(userPrivate.get(did)!) : undefined),
    allUsers: () => [...users.values()].map(copy),
    getSession: (hash) => (sessions.has(hash) ? copy(sessions.get(hash)!) : undefined),
    signedOutAt: (did) => revoked.get(did) ?? 0,
    getSecret: (key) => (secrets.has(key) ? copy(secrets.get(key)!) : undefined),
    listPushDevices: (did) => [...pushDevices.values()].filter((d) => d.did === did).map(copy),
    getGroup: (did) => (groups.has(did) ? copy(groups.get(did)!) : undefined),
    allGroups: () => [...groups.values()].map(copy),
    getRole: (groupDid, roleId) => {
      const row = roles.get(compositeId(groupDid, roleId));
      return row ? copy(row) : undefined;
    },
    listRoles: (groupDid) => [...roles.values()].filter((r) => r.groupDid === groupDid).sort((a, b) => a.position - b.position).map(copy),
    getMembership: (groupDid, memberDid) => {
      const row = memberships.get(compositeId(groupDid, memberDid));
      return row ? copy(row) : undefined;
    },
    listMembers: (groupDid) => [...memberships.values()].filter((m) => m.groupDid === groupDid).map(copy),
    listMembershipsOf: (did) => [...memberships.values()].filter((m) => m.memberDid === did).map(copy),
    getInvite: (groupDid, memberDid) => {
      const row = invites.get(compositeId(groupDid, memberDid));
      return row ? copy(row) : undefined;
    },
    getJoinRequest: (groupDid, memberDid) => {
      const row = joinRequests.get(compositeId(groupDid, memberDid));
      return row ? copy(row) : undefined;
    },
    listJoinRequests: (groupDid) => [...joinRequests.values()].filter((r) => r.groupDid === groupDid).map(copy),
    getChannel: (id) => (channels.has(id) ? copy(channels.get(id)!) : undefined),
    listChannels: (groupDid) => [...channels.values()].filter((c) => c.groupDid === groupDid).map(copy),
    getEvent: (uri) => (events.has(uri) ? copy(events.get(uri)!) : undefined),
    getEventByShareToken: (token) => {
      if (!token) return undefined;
      for (const event of events.values()) if (event.shareToken === token) return copy(event);
      return undefined;
    },
    listEvents: (groupDid) => [...events.values()].filter((e) => e.groupDid === groupDid).map(copy),
    getRsvp: (eventUri, did) => {
      const row = rsvps.get(compositeId(eventUri, did));
      return row ? copy(row) : undefined;
    },
    listRsvps: (eventUri) => [...rsvps.values()].filter((r) => r.eventUri === eventUri).map(copy),
    getTicket: (eventUri, did) => {
      const row = tickets.get(compositeId(eventUri, did));
      return row ? copy(row) : undefined;
    },
    getMedia: (id) => (media.has(id) ? copy(media.get(id)!) : undefined),
    listMediaIn: (scopeKind, scopeId) => [...media.values()].filter((m) => m.scopeKind === scopeKind && m.scopeId === scopeId).map(copy),
    getChatMember: (chatId, did) => {
      const row = chatMembers.get(compositeId(chatId, did));
      return row ? copy(row) : undefined;
    },
    getNotifySetting: (did, scope, target) => {
      const row = notifySettings.get(notifySettingId(did, scope, target));
      return row ? copy(row) : undefined;
    },
    listChatMembers: (chatId) => [...chatMembers.values()].filter((m) => m.chatId === chatId).map(copy),
    getPost: async (uri) => (posts.has(uri) ? copy(posts.get(uri)!) : undefined),
    getComment: async (uri) => (comments.has(uri) ? copy(comments.get(uri)!) : undefined),
    getChannelMessage: async (uri) => (messages.has(uri) ? copy(messages.get(uri)!) : undefined),
    listPosts: async (groupDid) => [...posts.values()].filter((p) => p.groupDid === groupDid).map(copy),
    listComments: async (groupDid) => [...comments.values()].filter((c) => c.groupDid === groupDid).map(copy),
    listChannelMessages: async (channelId) => [...messages.values()].filter((m) => m.channelId === channelId).map(copy),
    listPostsBy: async (authorDid) => [...posts.values()].filter((p) => p.authorDid === authorDid).map(copy),

    // ----- Writes --------------------------------------------------------------------------------
    async putUser(row) {
      users.set(row.did, copy(row));
    },
    async putUserPrivate(row) {
      userPrivate.set(row.did, copy(row));
    },
    async putSession(row) {
      sessions.set(row.tokenHash, copy(row));
    },
    async deleteSession(hash) {
      sessions.delete(hash);
    },
    async deleteSessionsOf(did) {
      for (const [hash, s] of sessions) if (s.did === did) sessions.delete(hash);
    },
    async revokeIdentity(did, notBefore) {
      // As the module does: never a value an earlier sign-out had.
      revoked.set(did, Math.max(Math.floor(notBefore), (revoked.get(did) ?? 0) + 1));
    },
    async putSecret(row) {
      secrets.set(row.key, copy(row));
    },
    async deleteSecret(key) {
      secrets.delete(key);
    },
    async putPushDevice(row) {
      pushDevices.set(row.id, copy(row));
    },
    async deletePushDevice(id) {
      pushDevices.delete(id);
    },

    async putGroup(row) {
      const existing = groups.get(row.did);
      groups.set(row.did, { ...row, memberCount: existing?.memberCount ?? 0, postSeq: existing?.postSeq ?? 0 });
      recount(row.did);
    },
    async deleteGroup(did) {
      groups.delete(did);
      for (const [id, r] of roles) if (r.groupDid === did) roles.delete(id);
      for (const [id, m] of memberships) if (m.groupDid === did) memberships.delete(id);
      for (const [id, i] of invites) if (i.groupDid === did) invites.delete(id);
      for (const [id, j] of joinRequests) if (j.groupDid === did) joinRequests.delete(id);
      for (const [uri, p] of posts) if (p.groupDid === did) posts.delete(uri);
      for (const [id, v] of pollVotes) if (v.groupDid === did) pollVotes.delete(id);
      for (const [uri, c] of comments) if (c.groupDid === did) comments.delete(uri);
      for (const [id, c] of channels) if (c.groupDid === did) deleteChannelCascade(id);
      for (const [uri, e] of events) if (e.groupDid === did) deleteEventCascade(uri);
    },
    async putRole(row) {
      const id = compositeId(row.groupDid, row.roleId);
      roles.set(id, { ...row, id });
      recount(row.groupDid);
    },
    async deleteRole(groupDid, roleId) {
      roles.delete(compositeId(groupDid, roleId));
      recount(groupDid);
    },
    async putMembership(row) {
      const id = compositeId(row.groupDid, row.memberDid);
      memberships.set(id, { ...row, id });
      invites.delete(id);
      joinRequests.delete(id);
      recount(row.groupDid);
    },
    async deleteMembership(groupDid, memberDid) {
      memberships.delete(compositeId(groupDid, memberDid));
      for (const [id, t] of tickets) {
        if (t.attendeeDid === memberDid && events.get(t.eventUri)?.groupDid === groupDid) tickets.delete(id);
      }
      for (const [id, r] of channelReads) {
        if (r.memberDid === memberDid && channels.get(r.channelId)?.groupDid === groupDid) channelReads.delete(id);
      }
      recount(groupDid);
    },
    async putInvite(row) {
      const id = compositeId(row.groupDid, row.memberDid);
      invites.set(id, { ...row, id });
    },
    async deleteInvite(groupDid, memberDid) {
      invites.delete(compositeId(groupDid, memberDid));
    },
    async putJoinRequest(row) {
      const id = compositeId(row.groupDid, row.memberDid);
      joinRequests.set(id, { ...row, id });
    },
    async deleteJoinRequest(groupDid, memberDid) {
      joinRequests.delete(compositeId(groupDid, memberDid));
    },

    async putPost(row) {
      const existing = posts.get(row.uri);
      if (existing) {
        const samePoll = (parsePoll(existing.poll)?.options ?? []).join('\n') === (parsePoll(row.poll)?.options ?? []).join('\n');
        if (!samePoll) for (const [id, v] of pollVotes) if (v.postUri === row.uri) pollVotes.delete(id);
        posts.set(row.uri, { ...row, seq: existing.seq, commentCount: existing.commentCount, pollTally: samePoll ? existing.pollTally : tallyOf(row.uri, row.poll) });
        return;
      }
      const group = groups.get(row.groupDid);
      if (!group) throw new Error('no such group');
      group.postSeq += 1;
      posts.set(row.uri, { ...row, seq: group.postSeq, commentCount: 0, pollTally: tallyOf(row.uri, row.poll) });
    },
    async setPollVote(postUri, voterDid, option, at) {
      const p = posts.get(postUri);
      const poll = p ? parsePoll(p.poll) : null;
      if (!p || !poll) throw new Error('That post has no poll.');
      if (p.hidden) throw new Error('This post has been hidden by the moderators.');
      if (at >= poll.endsAt) throw new Error('This poll has closed.');
      const id = compositeId(postUri, voterDid);
      if (option === null) pollVotes.delete(id);
      else {
        if (option < 0 || option >= poll.options.length) throw new Error('That poll has no such option.');
        pollVotes.set(id, { id, postUri, groupDid: p.groupDid, voterDid, option, votedAt: at });
      }
      p.pollTally = tallyOf(postUri, p.poll);
    },
    async deletePost(uri) {
      posts.delete(uri);
      for (const [id, v] of pollVotes) if (v.postUri === uri) pollVotes.delete(id);
      for (const [cUri, c] of comments) if (c.postUri === uri) comments.delete(cUri);
    },
    async putComment(row) {
      if (!comments.has(row.uri)) {
        const post = posts.get(row.postUri);
        if (post) post.commentCount += 1;
      }
      comments.set(row.uri, copy(row));
    },
    async deleteComment(uri) {
      deleteCommentTree(uri);
    },
    async setHidden(uri, hidden) {
      const row = posts.get(uri) ?? comments.get(uri) ?? messages.get(uri);
      if (row) row.hidden = hidden;
    },

    async putChannel(row) {
      const existing = channels.get(row.id);
      channels.set(row.id, { ...row, messageSeq: existing?.messageSeq ?? 0, lastMessageAt: existing?.lastMessageAt ?? 0 });
    },
    async deleteChannel(channelId) {
      deleteChannelCascade(channelId);
    },
    async putChannelMessage(row) {
      const existing = messages.get(row.uri);
      if (existing) {
        messages.set(row.uri, { ...row, seq: existing.seq });
        return;
      }
      const channel = channels.get(row.channelId);
      if (!channel) throw new Error('no such channel');
      channel.messageSeq += 1;
      channel.lastMessageAt = row.createdAt;
      messages.set(row.uri, { ...row, seq: channel.messageSeq });
    },
    async deleteChannelMessage(uri) {
      messages.delete(uri);
    },

    async putEvent(row) {
      const existing = events.get(row.uri);
      events.set(row.uri, { ...row, goingCount: existing?.goingCount ?? 0 });
      recountGoing(row.uri);
    },
    async deleteEvent(uri) {
      deleteEventCascade(uri);
    },
    async setRsvp(input: RsvpInput) {
      const id = compositeId(input.eventUri, input.attendeeDid);
      if (!events.has(input.eventUri)) throw new Error('no such event');
      const existing = rsvps.get(id);
      const going = input.status === 'going';
      if (going && !input.ticketCode && !tickets.has(id)) throw new Error('a going RSVP needs a ticket');
      rsvps.set(id, {
        id,
        eventUri: input.eventUri,
        attendeeDid: input.attendeeDid,
        status: input.status,
        isGuest: input.isGuest,
        updatedAt: input.updatedAt,
        checkedInAt: going ? (existing?.checkedInAt ?? 0) : 0,
        checkedInBy: going ? (existing?.checkedInBy ?? '') : '',
      });
      if (going) {
        if (!tickets.has(id)) {
          tickets.set(id, { id, eventUri: input.eventUri, attendeeDid: input.attendeeDid, code: input.ticketCode, issuedAt: input.updatedAt });
        }
      } else {
        tickets.delete(id);
      }
      recountGoing(input.eventUri);
    },
    async deleteRsvp(eventUri, did) {
      const id = compositeId(eventUri, did);
      rsvps.delete(id);
      tickets.delete(id);
      recountGoing(eventUri);
    },
    async checkIn(eventUri, did, byDid, at) {
      const id = compositeId(eventUri, did);
      const rsvp = rsvps.get(id);
      if (!rsvp || rsvp.status !== 'going' || !tickets.has(id)) throw new Error('They do not hold a ticket for this event.');
      if (rsvp.checkedInAt === 0) {
        rsvp.checkedInAt = at;
        rsvp.checkedInBy = byDid;
      }
    },
    async undoCheckIn(eventUri, did) {
      const rsvp = rsvps.get(compositeId(eventUri, did));
      if (rsvp) {
        rsvp.checkedInAt = 0;
        rsvp.checkedInBy = '';
      }
    },

    async putMedia(row) {
      media.set(row.id, copy(row));
    },
    async deleteMedia(id) {
      media.delete(id);
    },

    async notify(items) {
      for (const item of items) {
        if (item.recipientDid === item.actorDid) continue;
        // As the module's addNotification: `off` keeps nothing, `app` keeps the row without a push.
        const level = notifyLevelFor(item, (scope, target) => notifySettings.get(notifySettingId(item.recipientDid, scope, target))?.settings);
        if (level === 'off') continue;
        const row: NotificationRow = { ...item, postUri: item.postUri ?? '', id: nextNotificationId++, readAt: 0 };
        notifications.push(row);
        if (level === 'push') for (const listener of notificationListeners) listener(copy(row));
      }
    },
    async setNotifySetting(did, scope, target, settings, at) {
      const id = notifySettingId(did, scope, target);
      if (!settings) notifySettings.delete(id);
      else notifySettings.set(id, { id, did, scope, target, settings, updatedAt: at });
    },

    onNotification(listener) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onChatMessage(listener) {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
  };
  return index;
}
