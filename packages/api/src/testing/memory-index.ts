/**
 * An in-memory `ServiceIndex` for route tests. It follows the semantics `service-index.ts`
 * documents for each write (sequence numbers, counters, cascades, ticket rules, and the refusals
 * with their messages), so a test that passes against it exercises the same contract the Postgres
 * index implements (`src/lib/server/social/index/` in the webapp, whose own tests hold it to the
 * same rules). Lists come back in the same order as there.
 */

import { BUILTIN_ROLES, compositeId, notificationAccess, notificationChannel, notifyLevelFor, notifySettingId, NOTIFY_BOUNDS, parsePoll, RSVP_STATUSES } from '@dogpark/shared';
import { viewLimit } from '@dogpark/index';
import type {
  ChannelMessageRow,
  GroupDeletionRow,
  ChannelRow,
  ChatMemberRow,
  ChatMessageRow,
  CommentRow,
  ContentChanges,
  EventRow,
  GroupInviteRow,
  GroupRow,
  JoinRequestRow,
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
  SyncMarkRow,
  TicketRow,
  UserPrivateRow,
  UserRow,
} from '@dogpark/index';

export interface MemoryIndex extends ServiceIndex {
  /** Every notification kept (a person keeps their newest 500), oldest first. */
  readonly notifications: NotificationRow[];
  /** Chat rows tests can seed. */
  readonly chatMembers: Map<string, ChatMemberRow>;
  /** Every post, for assertions. */
  allPosts(): PostRow[];
  /** Every poll vote, for assertions. */
  allPollVotes(): PollVoteRow[];
  allComments(): CommentRow[];
  /**
   * Resolves once rows a test seeded straight into `chatMembers` are stored. The memory index
   * stores them as they are set; an index over a database writes them in the background, and the
   * harness waits for this before each request.
   */
  seeded?(): Promise<void>;
}

export interface MemoryIndexOptions {
  /** The clock a poll's closing is checked against, besides the time a vote names. Default: `Date.now`. */
  now?: () => number;
}

/** How many notifications one person keeps, as the Postgres index does. */
const NOTIFICATIONS_KEPT = 500;

const copy = <T>(row: T): T => ({ ...row });

/** The body columns of an edit, as the Postgres index takes them: never `hidden`, a poll or a key. */
function contentOnly(columns: ContentChanges): ContentChanges {
  const out: ContentChanges = {};
  for (const key of ['text', 'facets', 'media', 'embed', 'editedAt'] as const) if (columns[key] !== undefined) (out as Record<string, unknown>)[key] = columns[key];
  return out;
}

/** Sorts by each key in turn: the order the Postgres index hands lists out in. */
const by =
  <T>(...keys: ((r: T) => string | number)[]) =>
  (a: T, b: T): number => {
    for (const key of keys) {
      const x = key(a);
      const y = key(b);
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return 0;
  };

/** Votes name options by position, so they mean nothing once the options change. */
const sameOptions = (a: string, b: string) => (parsePoll(a)?.options ?? []).join('\n') === (parsePoll(b)?.options ?? []).join('\n');

export function createMemoryIndex(options: MemoryIndexOptions = {}): MemoryIndex {
  const now = options.now ?? Date.now;
  const users = new Map<string, UserRow>();
  const userPrivate = new Map<string, UserPrivateRow>();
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
  const deletions: GroupDeletionRow[] = [];
  const chatMembers = new Map<string, ChatMemberRow>();
  const notifications: NotificationRow[] = [];
  const notifySettings = new Map<string, NotifySettingRow>();
  const notificationListeners = new Set<(row: NotificationRow) => void>();
  const chatListeners = new Set<(row: ChatMessageRow) => void>();
  const syncMarks = new Map<string, SyncMarkRow>();
  let nextNotificationId = 1n;

  // ----- Member lists: the order and names `0180_social_member_lists.sql` keeps in Postgres ------

  const strings = (json: string): string[] => {
    try {
      const value = JSON.parse(json || '[]') as unknown;
      return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  };
  /** 0 runs the group, 1 holds another power, 2 another role that is not the default, 3 the rest, 9 a bot. */
  const rankOf = (m: MembershipRow): number => {
    const held = strings(m.roles)
      .map((id) => roles.get(compositeId(m.groupDid, id)))
      .filter((r): r is RoleRow => r !== undefined);
    if (held.some((r) => r.isBot)) return 9;
    const powers = (r: RoleRow) => strings(r.powers);
    if (held.some((r) => r.roleId === BUILTIN_ROLES.admin || powers(r).includes('manageGroup'))) return 0;
    if (held.some((r) => powers(r).length > 0)) return 1;
    if (held.some((r) => !r.isDefault)) return 2;
    return 3;
  };
  const sortNameOf = (did: string) => {
    const u = users.get(did);
    return u ? (u.displayName || u.handle).toLowerCase() : '';
  };
  const searchTextOf = (did: string) => {
    const u = users.get(did);
    return u ? `${u.displayName.toLowerCase()} ${u.handle.toLowerCase()}` : '';
  };
  const listKey = (m: MembershipRow): [number, string, string] => [rankOf(m), sortNameOf(m.memberDid), m.memberDid];
  const listOrder = (a: MembershipRow, b: MembershipRow): number => {
    const x = listKey(a);
    const y = listKey(b);
    for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
    return 0;
  };
  const listed = (groupDid: string) => [...memberships.values()].filter((m) => m.groupDid === groupDid && rankOf(m) < 9).sort(listOrder);

  const recount = (groupDid: string) => {
    const group = groups.get(groupDid);
    if (!group) return;
    // Whoever holds a bot role (the app's service account) is not a member to count.
    const bots = new Set([...roles.values()].filter((r) => r.groupDid === groupDid && r.isBot).map((r) => r.roleId));
    const holdsBot = (json: string) => (JSON.parse(json) as string[]).some((id) => bots.has(id));
    group.memberCount = [...memberships.values()].filter((m) => m.groupDid === groupDid && !holdsBot(m.roles)).length;
  };

  const recountGoing = (eventUri: string) => {
    const event = events.get(eventUri);
    if (event) event.goingCount = [...rsvps.values()].filter((r) => r.eventUri === eventUri && r.status === 'going').length;
  };

  // Counted afresh, never adjusted: comments may arrive before their post.
  const recountComments = (postUri: string) => {
    const post = posts.get(postUri);
    if (post) post.commentCount = [...comments.values()].filter((c) => c.postUri === postUri).length;
  };

  const deleteCommentTree = (uri: string) => {
    const root = comments.get(uri);
    if (!root) return;
    // Breadth-first over replies; a reply chain that loops back on itself is walked once.
    const queue = [uri];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (!comments.delete(next)) continue;
      for (const child of comments.values()) if (child.parentUri === next) queue.push(child.uri);
    }
    recountComments(root.postUri);
  };

  const deleteRsvpOf = (eventUri: string, attendeeDid: string) => {
    const id = compositeId(eventUri, attendeeDid);
    tickets.delete(id);
    if (rsvps.delete(id)) recountGoing(eventUri);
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

  /** `mayReceiveSql` of the Postgres index: whether `me` may still read what a notification is about. */
  const mayReceive = (n: Pick<NotificationRow, 'kind' | 'groupDid' | 'subjectUri'>, me: string): boolean => {
    const membership = memberships.get(compositeId(n.groupDid, me));
    switch (notificationAccess(n)) {
      case 'none':
        return true;
      case 'read': {
        const channelId = notificationChannel(n.subjectUri);
        if (channelId === null) return membership !== undefined || groups.get(n.groupDid)?.visibility === 'public';
        const channel = channels.get(channelId);
        if (!channel || channel.groupDid !== n.groupDid || !membership) return false;
        const readRoles = strings(channel.readRoles);
        return readRoles.length === 0 || strings(membership.roles).some((r) => readRoles.includes(r));
      }
      case 'event':
        return membership !== undefined || rsvps.has(compositeId(n.subjectUri, me));
      case 'member':
        return membership !== undefined;
    }
  };

  const index: MemoryIndex = {
    notifications,
    chatMembers,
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
      // The newer of two rows that share a handle holds it (see the Postgres index).
      const [found] = [...users.values()].filter((user) => user.handle === handle).sort((a, b) => b.updatedAt - a.updatedAt);
      return found ? copy(found) : undefined;
    },
    getUserPrivate: (did) => (userPrivate.has(did) ? copy(userPrivate.get(did)!) : undefined),
    allUsers: () => [...users.values()].map(copy),
    listPushDevices: (did) => [...pushDevices.values()].filter((d) => d.did === did).sort(by((d) => d.createdAt, (d) => d.id)).map(copy),
    getGroup: (did) => (groups.has(did) ? copy(groups.get(did)!) : undefined),
    allGroups: () => [...groups.values()].map(copy),
    getRole: (groupDid, roleId) => {
      const row = roles.get(compositeId(groupDid, roleId));
      return row ? copy(row) : undefined;
    },
    listRoles: (groupDid) => [...roles.values()].filter((r) => r.groupDid === groupDid).sort(by((r) => r.position, (r) => r.roleId)).map(copy),
    getMembership: (groupDid, memberDid) => {
      const row = memberships.get(compositeId(groupDid, memberDid));
      return row ? copy(row) : undefined;
    },
    listMembers: (groupDid) => [...memberships.values()].filter((m) => m.groupDid === groupDid).sort(by((m) => m.joinedAt, (m) => m.memberDid)).map(copy),
    listMembershipsOf: (did) => [...memberships.values()].filter((m) => m.memberDid === did).sort(by((m) => m.joinedAt, (m) => m.groupDid)).map(copy),
    getInvite: (groupDid, memberDid) => {
      const row = invites.get(compositeId(groupDid, memberDid));
      return row ? copy(row) : undefined;
    },
    getJoinRequest: (groupDid, memberDid) => {
      const row = joinRequests.get(compositeId(groupDid, memberDid));
      return row ? copy(row) : undefined;
    },
    listJoinRequests: (groupDid) => [...joinRequests.values()].filter((r) => r.groupDid === groupDid).sort(by((r) => r.createdAt, (r) => r.memberDid)).map(copy),
    getChannel: (id) => (channels.has(id) ? copy(channels.get(id)!) : undefined),
    listChannels: (groupDid) => [...channels.values()].filter((c) => c.groupDid === groupDid).sort(by((c) => c.createdAt, (c) => c.id)).map(copy),
    getEvent: (uri) => (events.has(uri) ? copy(events.get(uri)!) : undefined),
    getEventByShareToken: (token) => {
      if (!token) return undefined;
      for (const event of events.values()) if (event.shareToken === token) return copy(event);
      return undefined;
    },
    listEvents: (groupDid) => [...events.values()].filter((e) => e.groupDid === groupDid).sort(by((e) => e.createdAt, (e) => e.uri)).map(copy),
    getRsvp: (eventUri, did) => {
      const row = rsvps.get(compositeId(eventUri, did));
      return row ? copy(row) : undefined;
    },
    listRsvps: (eventUri) => [...rsvps.values()].filter((r) => r.eventUri === eventUri).sort(by((r) => r.updatedAt, (r) => r.attendeeDid)).map(copy),
    getTicket: (eventUri, did) => {
      const row = tickets.get(compositeId(eventUri, did));
      return row ? copy(row) : undefined;
    },
    getMedia: (id) => (media.has(id) ? copy(media.get(id)!) : undefined),
    listMediaIn: (scopeKind, scopeId) =>
      [...media.values()].filter((m) => m.scopeKind === scopeKind && m.scopeId === scopeId).sort(by((m) => m.createdAt, (m) => m.id)).map(copy),
    listMediaOf: (ownerDid) => [...media.values()].filter((m) => m.ownerDid === ownerDid).sort(by((m) => m.createdAt, (m) => m.id)).map(copy),
    getChatMember: (chatId, did) => {
      const row = chatMembers.get(compositeId(chatId, did));
      return row ? copy(row) : undefined;
    },
    getNotifySetting: (did, scope, target) => {
      const row = notifySettings.get(notifySettingId(did, scope, target));
      return row ? copy(row) : undefined;
    },
    listNotifySettingsOn: (scope, target) =>
      [...notifySettings.values()].filter((r) => r.scope === scope && r.target === target).sort(by((r) => r.did)).map(copy),

    async pageMembers(groupDid, { query, after, limit }) {
      const n = Math.max(1, viewLimit(limit));
      let rows = listed(groupDid);
      if (after) {
        const anchor = memberships.get(compositeId(groupDid, after));
        if (!anchor || rankOf(anchor) === 9) return null;
        rows = rows.filter((m) => listOrder(m, anchor) > 0);
      }
      const q = (query ?? '').trim().toLowerCase();
      if (q) rows = rows.filter((m) => searchTextOf(m.memberDid).includes(q));
      const members = rows.slice(0, n).map(copy);
      return { members, next: rows.length > n ? members[members.length - 1]!.memberDid : null };
    },
    async listRoleHolders(groupDid, roleIds, limit) {
      return [...memberships.values()]
        .filter((m) => m.groupDid === groupDid && strings(m.roles).some((id) => roleIds.includes(id)))
        .sort(listOrder)
        .slice(0, Math.max(0, Math.floor(limit)))
        .map(copy);
    },
    async searchPeople(groupDids, { query, limit, offset = 0, notMemberOf }) {
      const q = query.trim().toLowerCase();
      if (!q || groupDids?.length === 0 || limit <= 0) return [];
      const pool = new Set<string>();
      if (!groupDids) for (const did of users.keys()) if (searchTextOf(did).includes(q)) pool.add(did);
      for (const m of groupDids ? memberships.values() : []) {
        if (groupDids!.includes(m.groupDid) && rankOf(m) < 9 && searchTextOf(m.memberDid).includes(q)) pool.add(m.memberDid);
      }
      const scored: { did: string; score: number }[] = [];
      for (const did of pool) {
        const user = users.get(did);
        if (!user) continue;
        if (notMemberOf && memberships.has(compositeId(notMemberOf, did))) continue;
        const handle = user.handle.toLowerCase();
        const name = user.displayName.toLowerCase();
        const score = handle === q ? 100 : handle.startsWith(q) ? 60 : name.startsWith(q) ? 50 : ` ${name}`.includes(` ${q}`) ? 40 : 20;
        scored.push({ did, score });
      }
      scored.sort((a, b) => b.score - a.score || (a.did < b.did ? -1 : a.did > b.did ? 1 : 0));
      return scored.slice(Math.max(0, offset), Math.max(0, offset) + limit).map((s) => s.did);
    },
    listSyncMarks: async () => [...syncMarks.values()].sort(by((r) => r.key)).map(copy),
    listChatMembers: (chatId) => [...chatMembers.values()].filter((m) => m.chatId === chatId).sort(by((m) => m.joinedAt, (m) => m.memberDid)).map(copy),
    getPost: async (uri) => (posts.has(uri) ? copy(posts.get(uri)!) : undefined),
    getComment: async (uri) => (comments.has(uri) ? copy(comments.get(uri)!) : undefined),
    getChannelMessage: async (uri) => (messages.has(uri) ? copy(messages.get(uri)!) : undefined),
    async findMediaCarrier(groupDid, authorDid, mediaId) {
      const names = (row: { groupDid: string; authorDid: string; media: string }) =>
        row.groupDid === groupDid && row.authorDid === authorDid && row.media.includes(`"id":"${mediaId}"`);
      const first = <T extends { uri: string; groupDid: string; authorDid: string; media: string }>(rows: Iterable<T>) => [...rows].filter(names).sort(by((r) => r.uri))[0];
      const post = first(posts.values());
      if (post) return { kind: 'post', uri: post.uri };
      const comment = first(comments.values());
      if (comment) return { kind: 'comment', uri: comment.uri };
      const message = first(messages.values());
      return message ? { kind: 'channel_message', uri: message.uri } : undefined;
    },
    listPosts: async (groupDid) => [...posts.values()].filter((p) => p.groupDid === groupDid).sort(by((p) => p.seq)).map(copy),
    listComments: async (groupDid) => [...comments.values()].filter((c) => c.groupDid === groupDid).sort(by((c) => c.createdAt, (c) => c.uri)).map(copy),
    listChannelMessages: async (channelId) => [...messages.values()].filter((m) => m.channelId === channelId).sort(by((m) => m.seq)).map(copy),
    listGroupDeletions: async (communityId, limit) =>
      deletions.filter((d) => d.communityId === communityId).sort(by((d) => -d.deletedAt, (d) => d.groupDid)).slice(0, limit).map(copy),
    listPostsBy: async (authorDid) => [...posts.values()].filter((p) => p.authorDid === authorDid).sort(by((p) => p.createdAt, (p) => p.uri)).map(copy),

    // ----- Writes --------------------------------------------------------------------------------
    async putUser(row) {
      users.set(row.did, copy(row));
    },
    async putUserPrivate(row) {
      userPrivate.set(row.did, copy(row));
    },
    async deleteUser(did) {
      users.delete(did);
      userPrivate.delete(did);
      for (const [id, d] of pushDevices) if (d.did === did) pushDevices.delete(id);
      for (const [id, s] of notifySettings) if (s.did === did) notifySettings.delete(id);
      for (let i = notifications.length - 1; i >= 0; i--) if (notifications[i]!.recipientDid === did) notifications.splice(i, 1);
    },
    async putPushDevice(row) {
      pushDevices.set(row.id, copy(row));
    },
    async deletePushDevice(id) {
      pushDevices.delete(id);
    },

    async putGroup(row) {
      const existing = groups.get(row.did);
      if (existing) {
        // An update keeps the counters the index maintains.
        groups.set(row.did, { ...row, memberCount: existing.memberCount, postSeq: existing.postSeq });
        return;
      }
      groups.set(row.did, { ...row, memberCount: 0, postSeq: 0 });
      // Its memberships may have arrived first.
      recount(row.did);
    },
    async updateGroup(did, changes) {
      const existing = groups.get(did);
      if (!existing) return;
      const { memberCount: _m, postSeq: _p, ...settable } = changes as Partial<GroupRow>;
      groups.set(did, { ...existing, ...settable, did });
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
    async updateMembership(groupDid, memberDid, changes) {
      const id = compositeId(groupDid, memberDid);
      const existing = memberships.get(id);
      if (!existing) return;
      memberships.set(id, { ...existing, ...(changes.roles !== undefined ? { roles: changes.roles } : {}), ...(changes.confirmed !== undefined ? { confirmed: changes.confirmed } : {}) });
      recount(groupDid);
    },
    async deleteMembership(groupDid, memberDid) {
      if (memberships.delete(compositeId(groupDid, memberDid))) recount(groupDid);
      // Their RSVPs (and tickets) to the group's events, unless they answered as a guest through a
      // share link, which never depended on being a member.
      for (const event of [...events.values()]) {
        if (event.groupDid !== groupDid) continue;
        const r = rsvps.get(compositeId(event.uri, memberDid));
        if (r && !r.isGuest) deleteRsvpOf(event.uri, memberDid);
      }
      for (const [id, r] of channelReads) {
        if (r.memberDid === memberDid && channels.get(r.channelId)?.groupDid === groupDid) channelReads.delete(id);
      }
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
        if (existing.groupDid !== row.groupDid) throw new Error('A post cannot move to another group.');
        const samePoll = sameOptions(existing.poll, row.poll);
        if (!samePoll) for (const [id, v] of pollVotes) if (v.postUri === row.uri) pollVotes.delete(id);
        posts.set(row.uri, { ...row, seq: existing.seq, commentCount: existing.commentCount, pollTally: samePoll ? existing.pollTally : tallyOf(row.uri, row.poll) });
        return;
      }
      const group = groups.get(row.groupDid);
      if (!group) throw new Error('Unknown group.');
      group.postSeq += 1;
      posts.set(row.uri, { ...row, seq: group.postSeq, commentCount: 0, pollTally: tallyOf(row.uri, row.poll) });
      // Its comments may have arrived first.
      recountComments(row.uri);
    },
    async updatePost(uri, changes) {
      const existing = posts.get(uri);
      if (existing) posts.set(uri, { ...existing, ...contentOnly(changes) });
    },
    async setPollVote(postUri, voterDid, option, at) {
      const p = posts.get(postUri);
      const poll = p ? parsePoll(p.poll) : null;
      if (!p || !poll) throw new Error('That post has no poll.');
      if (p.hidden) throw new Error('This post has been hidden by the moderators.');
      if (at >= poll.endsAt || now() >= poll.endsAt) throw new Error('This poll has closed.');
      const id = compositeId(postUri, voterDid);
      if (option === null) pollVotes.delete(id);
      else {
        if (!Number.isInteger(option) || option < 0 || option >= poll.options.length) throw new Error('That poll has no such option.');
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
      const existing = comments.get(row.uri);
      comments.set(row.uri, copy(row));
      if (!existing) recountComments(row.postUri);
      else if (existing.postUri !== row.postUri) {
        recountComments(existing.postUri);
        recountComments(row.postUri);
      }
    },
    async updateComment(uri, changes) {
      const existing = comments.get(uri);
      if (existing) comments.set(uri, { ...existing, ...contentOnly(changes) });
    },
    async deleteComment(uri) {
      deleteCommentTree(uri);
    },
    async setHidden(uri, hidden) {
      const row = posts.get(uri) ?? comments.get(uri) ?? messages.get(uri);
      if (!row) throw new Error('Nothing with that URI is indexed.');
      row.hidden = hidden;
    },

    async putChannel(row) {
      const existing = channels.get(row.id);
      channels.set(row.id, { ...row, messageSeq: existing?.messageSeq ?? 0, lastMessageAt: existing?.lastMessageAt ?? 0 });
    },
    async updateChannel(id, changes) {
      const existing = channels.get(id);
      if (!existing) return;
      const { name, description, readRoles } = changes;
      channels.set(id, {
        ...existing,
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(readRoles !== undefined ? { readRoles } : {}),
      });
    },
    async deleteChannel(channelId) {
      deleteChannelCascade(channelId);
    },
    async putChannelMessage(row) {
      const existing = messages.get(row.uri);
      if (existing) {
        if (existing.channelId !== row.channelId) throw new Error('A message cannot move to another channel.');
        messages.set(row.uri, { ...row, seq: existing.seq });
        return;
      }
      const channel = channels.get(row.channelId);
      if (!channel) throw new Error('Unknown channel.');
      channel.messageSeq += 1;
      // A message indexed late does not make the channel look older.
      channel.lastMessageAt = Math.max(channel.lastMessageAt, row.createdAt);
      messages.set(row.uri, { ...row, groupDid: channel.groupDid, seq: channel.messageSeq });
    },
    async deleteChannelMessage(uri) {
      messages.delete(uri);
    },

    async putEvent(row) {
      if (row.shareToken) {
        for (const other of events.values()) {
          if (other.shareToken === row.shareToken && other.uri !== row.uri) throw new Error('That share token is already in use.');
        }
      }
      const existing = events.get(row.uri);
      events.set(row.uri, { ...row, goingCount: existing?.goingCount ?? 0 });
      if (!existing) recountGoing(row.uri);
    },
    async updateEvent(uri, changes) {
      const existing = events.get(uri);
      if (!existing) return;
      const { goingCount: _g, groupDid: _d, ...settable } = changes as Partial<EventRow>;
      if (settable.shareToken) {
        for (const other of events.values()) {
          if (other.shareToken === settable.shareToken && other.uri !== uri) throw new Error('That share token is already in use.');
        }
      }
      events.set(uri, { ...existing, ...settable, uri });
    },
    async deleteEvent(uri) {
      deleteEventCascade(uri);
    },
    async setRsvp(input: RsvpInput) {
      const id = compositeId(input.eventUri, input.attendeeDid);
      if (!(RSVP_STATUSES as readonly string[]).includes(input.status)) throw new Error('Unknown RSVP status.');
      if (!events.has(input.eventUri)) throw new Error('Unknown event.');
      const existing = rsvps.get(id);
      const going = input.status === 'going';
      const capacity = events.get(input.eventUri)!.capacity;
      if (going && capacity > 0 && existing?.status !== 'going') {
        const others = [...rsvps.values()].filter((r) => r.eventUri === input.eventUri && r.status === 'going' && r.attendeeDid !== input.attendeeDid).length;
        if (others >= capacity) throw new Error('This event is full.');
      }
      if (going && !input.ticketCode && !tickets.has(id)) throw new Error('A ticket code is required for going.');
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
          tickets.set(id, { id, eventUri: input.eventUri, attendeeDid: input.attendeeDid, code: input.ticketCode, issuedAt: now() });
        }
      } else {
        tickets.delete(id);
      }
      recountGoing(input.eventUri);
    },
    async deleteRsvp(eventUri, did) {
      deleteRsvpOf(eventUri, did);
    },
    async checkIn(eventUri, did, byDid, at) {
      const id = compositeId(eventUri, did);
      const rsvp = rsvps.get(id);
      if (!rsvp || rsvp.status !== 'going' || !tickets.has(id)) throw new Error('This person has no ticket for the event.');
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
    async recordGroupDeletion(row) {
      deletions.push(copy(row));
    },
    async deleteMedia(id) {
      media.delete(id);
    },

    async notify(items) {
      for (const item of items) {
        if (item.recipientDid === item.actorDid) continue;
        const me = item.recipientDid;
        // As `addNotification` in the Postgres index: only to someone who may still read what it is about.
        if (!mayReceive(item, me)) continue;
        // As `notify` documents: `off` keeps nothing, `app` keeps the row without a push.
        const level = notifyLevelFor(item, (scope, target) => notifySettings.get(notifySettingId(me, scope, target))?.settings);
        if (level === 'off') continue;
        if (item.kind === 'mention' && item.actorDid) {
          const since = item.createdAt - NOTIFY_BOUNDS.mentionWindowMs;
          const recent = notifications.filter((n) => n.recipientDid === me && n.actorDid === item.actorDid && n.kind === 'mention' && n.createdAt > since);
          if (recent.length >= NOTIFY_BOUNDS.mentionsPerWindow) continue;
        }
        // The same notice again while the first is unread replaces it, without another push.
        const repeat = notifications.findIndex(
          (n) => n.recipientDid === me && n.kind === item.kind && n.actorDid === item.actorDid && n.groupDid === item.groupDid && n.subjectUri === item.subjectUri && n.readAt === 0,
        );
        if (repeat >= 0) notifications.splice(repeat, 1);
        const row: NotificationRow = { ...item, postUri: item.postUri ?? '', id: nextNotificationId++, readAt: 0 };
        notifications.push(row);
        // A person keeps only their newest: of all, of one actor's, of one group's.
        const trim = (among: (n: NotificationRow) => boolean, kept: number) => {
          const theirs = notifications.filter((n) => n.recipientDid === me && among(n));
          for (const old of theirs.slice(0, Math.max(0, theirs.length - kept))) notifications.splice(notifications.indexOf(old), 1);
        };
        trim(() => true, NOTIFICATIONS_KEPT);
        if (item.actorDid) trim((n) => n.actorDid === item.actorDid, NOTIFY_BOUNDS.keptPerActor);
        if (item.groupDid) trim((n) => n.groupDid === item.groupDid, NOTIFY_BOUNDS.keptPerGroup);
        if (level !== 'push' || repeat >= 0) continue;
        // A listener that throws breaks neither the write nor the other listeners.
        for (const listener of [...notificationListeners]) {
          try {
            listener(copy(row));
          } catch {
            // The push service logs its own failures.
          }
        }
      }
    },
    async setNotifySetting(did, scope, target, settings, at) {
      const id = notifySettingId(did, scope, target);
      if (!settings) notifySettings.delete(id);
      else notifySettings.set(id, { id, did, scope, target, settings, updatedAt: at });
    },
    async putSyncMarks(rows) {
      for (const row of rows) syncMarks.set(row.key, copy(row));
    },
    async deleteSyncMarks(groupDid) {
      for (const [key, row] of syncMarks) if (row.groupDid === groupDid) syncMarks.delete(key);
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
