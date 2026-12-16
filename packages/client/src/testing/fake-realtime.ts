/**
 * An in-memory stand-in for the realtime hub, for tests of this package and of the UI built on it.
 * It keeps the tables of `@dogpark/index`'s `rows.ts`, answers the views of its
 * `contract.ts` with the filtering rules the hub must keep (membership, windows by sequence
 * number, chat `joinedSeq`), and implements the client reducers, including the chat key-epoch
 * rule. It is the executable spec for what each view returns to whom.
 *
 * Every write re-evaluates every subscription and delivers the ones whose rows changed, the way the
 * real client re-delivers after a transaction. Tests can drop and restore a client's connection,
 * make a subscription fail, hold reducer calls to interleave them, and make the server misbehave.
 */

import { dmChatId } from '@dogpark/crypto';
import { BUILTIN_ROLES, LIMITS, notificationAccess, notificationChannel } from '@dogpark/shared';
import type {
  ChannelMessageRow,
  ChannelReadRow,
  ChannelRow,
  ChatKeyRow,
  ChatMemberRow,
  ChatMessageRow,
  ChatRow,
  ClientReducerName,
  ClientReducers,
  CommentRow,
  DmIndexRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  JoinRequestRow,
  MembershipRow,
  NotificationRow,
  NotifySettingRow,
  PollVoteRow,
  PostRow,
  RealtimeClient,
  RealtimeStatus,
  RoleRow,
  RsvpRow,
  TicketRow,
  Unsubscribe,
  UserPrivateRow,
  UserRow,
  ViewArgs,
  ViewName,
  ViewRow,
} from '@dogpark/index';
import { VIEW_LIMIT_MAX, viewLimit } from '@dogpark/index';

export interface FakeTables {
  user: UserRow[];
  userPrivate: UserPrivateRow[];
  group: GroupRow[];
  role: RoleRow[];
  membership: MembershipRow[];
  invite: GroupInviteRow[];
  joinRequest: JoinRequestRow[];
  post: PostRow[];
  comment: CommentRow[];
  channel: ChannelRow[];
  channelMessage: ChannelMessageRow[];
  channelRead: ChannelReadRow[];
  event: EventRow[];
  rsvp: RsvpRow[];
  ticket: TicketRow[];
  notification: NotificationRow[];
  notifySetting: NotifySettingRow[];
  pollVote: PollVoteRow[];
  chat: ChatRow[];
  dmIndex: DmIndexRow[];
  chatMember: ChatMemberRow[];
  chatKey: ChatKeyRow[];
  chatMessage: ChatMessageRow[];
}

function emptyTables(): FakeTables {
  return {
    user: [], userPrivate: [], group: [], role: [], membership: [], invite: [], joinRequest: [], post: [], comment: [],
    channel: [], channelMessage: [], channelRead: [], event: [], rsvp: [], ticket: [], notification: [], notifySetting: [], pollVote: [],
    chat: [], dmIndex: [], chatMember: [], chatKey: [], chatMessage: [],
  };
}

/**
 * Whether the stream's community lists a group (its own and the outside groups this person added
 * there). Read only by the listing views, as one more filter after the access rules.
 */
type Lens = (groupDid: string) => boolean;
const ALL: Lens = () => true;

type ViewImpl = { [V in ViewName]: (t: FakeTables, me: string, args: ViewArgs<V>, lens: Lens) => ViewRow<V>[] };

const parseRoles = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

function isMember(t: FakeTables, groupDid: string, me: string): boolean {
  return t.membership.some((m) => m.groupDid === groupDid && m.memberDid === me);
}

function readable(t: FakeTables, groupDid: string, me: string): boolean {
  return isMember(t, groupDid, me) || t.group.some((g) => g.did === groupDid && g.visibility === 'public');
}

/** Whether `me` may still read what a notification is about (`mayReceiveSql` in the hub). */
function mayReceive(t: FakeTables, n: NotificationRow, me: string): boolean {
  const m = t.membership.find((x) => x.groupDid === n.groupDid && x.memberDid === me);
  switch (notificationAccess(n)) {
    case 'none':
      return true;
    case 'read': {
      const channelId = notificationChannel(n.subjectUri);
      if (channelId === null) return readable(t, n.groupDid, me);
      const channel = t.channel.find((c) => c.id === channelId && c.groupDid === n.groupDid);
      if (!channel || !m) return false;
      const allowed = parseRoles(channel.readRoles);
      return allowed.length === 0 || parseRoles(m.roles).some((r) => allowed.includes(r));
    }
    case 'event':
      return m !== undefined || t.rsvp.some((r) => r.eventUri === n.subjectUri && r.attendeeDid === me);
    case 'member':
      return m !== undefined;
  }
}

function myPowers(t: FakeTables, groupDid: string, me: string): Set<string> {
  const m = t.membership.find((x) => x.groupDid === groupDid && x.memberDid === me);
  const out = new Set<string>();
  if (!m) return out;
  for (const roleId of parseRoles(m.roles)) {
    const role = t.role.find((r) => r.groupDid === groupDid && r.roleId === roleId);
    if (role) for (const p of parseRoles(role.powers)) out.add(p);
  }
  return out;
}

/**
 * Where a member falls in a member list (the order `0180_social_member_lists.sql` keeps): 0 runs the
 * group, 1 holds another power, 2 another role that is not the default, 3 the rest, 9 a bot.
 */
function memberRank(t: FakeTables, m: MembershipRow): number {
  const held = parseRoles(m.roles)
    .map((id) => t.role.find((r) => r.groupDid === m.groupDid && r.roleId === id))
    .filter((r): r is RoleRow => r !== undefined);
  if (held.some((r) => r.isBot)) return 9;
  if (held.some((r) => r.roleId === BUILTIN_ROLES.admin || parseRoles(r.powers).includes('manageGroup'))) return 0;
  if (held.some((r) => parseRoles(r.powers).length > 0)) return 1;
  return held.some((r) => !r.isDefault) ? 2 : 3;
}

/** The first `limit` members in member-list order, and mine. */
function memberListHead(t: FakeTables, groupDid: string, me: string, limit: number): MembershipRow[] {
  const nameOf = (did: string) => {
    const u = t.user.find((x) => x.did === did);
    return u ? (u.displayName || u.handle).toLowerCase() : '';
  };
  const key = (m: MembershipRow): [number, string, string] => [memberRank(t, m), nameOf(m.memberDid), m.memberDid];
  const ranked = t.membership
    .filter((m) => m.groupDid === groupDid && memberRank(t, m) < 9)
    .sort((a, b) => {
      const x = key(a);
      const y = key(b);
      for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1;
      return 0;
    })
    .slice(0, viewLimit(limit));
  const mine = t.membership.find((m) => m.groupDid === groupDid && m.memberDid === me);
  return mine && !ranked.includes(mine) ? [...ranked, mine] : ranked;
}

function visibleContent<R extends { hidden: boolean; authorDid: string; groupDid: string }>(t: FakeTables, rows: R[], me: string): R[] {
  return rows.filter((r) => !r.hidden || r.authorDid === me || myPowers(t, r.groupDid, me).has('moderate'));
}

/** The newest `limit` rows the viewer may see, walking back past hidden ones; oldest first. */
function newestVisible<R extends { seq: number; hidden: boolean; authorDid: string; groupDid: string }>(t: FakeTables, rows: R[], me: string, limit: number): R[] {
  return visibleContent(t, [...rows].sort((a, b) => b.seq - a.seq), me)
    .slice(0, viewLimit(limit))
    .reverse();
}

function chatMember(t: FakeTables, chatId: string, me: string): ChatMemberRow | undefined {
  return t.chatMember.find((m) => m.chatId === chatId && m.memberDid === me);
}

// The hub's bounds on what a client call may carry, and its chat quota.
const CHAT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const WRAPPED_KEY_MAX = 512;
const TITLE_MAX = 1_024;
const NONCE_MAX = 64;
const CIPHERTEXT_MAX = 65_536;
const CLIENT_ID_MAX = 64;
const QUOTA_WINDOW_MS = 60 * 60 * 1000;
const CHATS_PER_WINDOW = 30;
const PEOPLE_PER_WINDOW = 500;
const NOT_IN_CHAT = 'You are not in this chat.';

export interface FakeServerOptions {
  /** Misbehave: `chat_messages` returns every message of a chat to anyone, ignoring membership and `joinedSeq`. */
  leakChatMessages?: boolean;
}

/** Views a closed group stays in: a person's own memberships, invites and requests. */
const OWN_LISTS: ReadonlySet<string> = new Set(['my_memberships', 'my_groups', 'my_invites', 'my_join_requests']);

export class FakeServer {
  readonly tables: FakeTables = emptyTables();
  readonly options: FakeServerOptions;
  private readonly clients = new Set<FakeRealtimeClient>();
  private seqCounters = new Map<string, number>();
  private clientIds = new Map<string, number>();
  private nextNotificationId = 1n;
  private readonly quota = new Map<string, { windowStart: number; chats: number; people: number }>();
  private held: { run: () => void; reducer: string; did: string }[] | null = null;
  /** Reducer calls made, in order, with the caller's DID. */
  readonly calls: { did: string; reducer: ClientReducerName; args: unknown }[] = [];
  /** Groups closed because their community is suspended (`openGroupSql` in the hub). */
  readonly closedGroups = new Set<string>();

  /** Closes a group (its community suspended) or opens it again; open subscriptions follow. */
  setClosed(groupDid: string, closed: boolean): void {
    if (closed) this.closedGroups.add(groupDid);
    else this.closedGroups.delete(groupDid);
    for (const c of this.clients) c.deliverAll(false);
  }

  /**
   * The tables as a view of `view` reads them: a closed group, and everything in it, is not there,
   * except for the views that list a person's own memberships, invites and requests (so they can leave).
   * @internal
   */
  tablesFor(view: string): FakeTables {
    const t = this.tables;
    if (this.closedGroups.size === 0 || OWN_LISTS.has(view)) return t;
    const open = (groupDid: string) => !this.closedGroups.has(groupDid);
    const event = t.event.filter((e) => open(e.groupDid));
    const events = new Set(event.map((e) => e.uri));
    return {
      ...t,
      group: t.group.filter((g) => open(g.did)),
      role: t.role.filter((r) => open(r.groupDid)),
      membership: t.membership.filter((m) => open(m.groupDid)),
      post: t.post.filter((p) => open(p.groupDid)),
      comment: t.comment.filter((c) => open(c.groupDid)),
      pollVote: t.pollVote.filter((v) => open(v.groupDid)),
      channel: t.channel.filter((c) => open(c.groupDid)),
      channelMessage: t.channelMessage.filter((m) => open(m.groupDid)),
      event,
      rsvp: t.rsvp.filter((r) => events.has(r.eventUri)),
      ticket: t.ticket.filter((r) => events.has(r.eventUri)),
    };
  }

  readonly views: ViewImpl = {
    my_profile: (t, me) => t.userPrivate.filter((u) => u.did === me),
    my_memberships: (t, me) => t.membership.filter((m) => m.memberDid === me),
    my_groups: (t, me, _args, lens) => t.group.filter((g) => isMember(t, g.did, me) && lens(g.did)),
    my_invites: (t, me, _args, lens) => t.invite.filter((i) => i.memberDid === me && lens(i.groupDid)),
    my_join_requests: (t, me, _args, lens) => t.joinRequest.filter((r) => r.memberDid === me && lens(r.groupDid)),
    group_by_did: (t, me, [did]) =>
      t.group.filter(
        (g) =>
          g.did === did &&
          (g.listed ||
            readable(t, did, me) ||
            t.invite.some((i) => i.groupDid === did && i.memberDid === me) ||
            t.joinRequest.some((r) => r.groupDid === did && r.memberDid === me)),
      ),
    group_roles: (t, me, [did]) => (readable(t, did, me) ? t.role.filter((r) => r.groupDid === did) : []),
    group_members: (t, me, [did, limit]) => (readable(t, did, me) ? memberListHead(t, did, me, limit) : []),
    group_join_requests: (t, me, [did]) => (myPowers(t, did, me).has('manageMembers') ? t.joinRequest.filter((r) => r.groupDid === did) : []),
    group_invites: (t, me, [did]) => (myPowers(t, did, me).has('manageMembers') ? t.invite.filter((r) => r.groupDid === did) : []),
    // Paged views walk back from the newest until they have `limit` rows the viewer may see, so
    // hidden rows never make a page short.
    home_posts: (t, me, [perGroup], lens) =>
      t.group.filter((g) => isMember(t, g.did, me) && lens(g.did)).flatMap((g) => newestVisible(t, t.post.filter((p) => p.groupDid === g.did), me, perGroup)),
    group_posts: (t, me, [did, limit]) => (readable(t, did, me) ? newestVisible(t, t.post.filter((p) => p.groupDid === did), me, limit) : []),
    post_by_uri: (t, me, [uri]) => visibleContent(t, t.post.filter((p) => p.uri === uri && readable(t, p.groupDid, me)), me),
    // A thread is shown only with its post: a hidden post's comments are for whoever may see the post.
    post_comments: (t, me, [uri]) => {
      if (this.views.post_by_uri(t, me, [uri], ALL).length === 0) return [];
      return visibleContent(t, t.comment.filter((c) => c.postUri === uri), me);
    },
    my_poll_votes: (t, me) =>
      t.pollVote
        .filter((v) => v.voterDid === me && readable(t, v.groupDid, me))
        .sort((a, b) => b.votedAt - a.votedAt || (a.postUri < b.postUri ? -1 : 1))
        .slice(0, VIEW_LIMIT_MAX),
    my_channels: (t, me, _args, lens) =>
      t.channel.filter((c) => {
        if (!lens(c.groupDid)) return false;
        const m = t.membership.find((x) => x.groupDid === c.groupDid && x.memberDid === me);
        if (!m) return false;
        const allowed = parseRoles(c.readRoles);
        return allowed.length === 0 || parseRoles(m.roles).some((r) => allowed.includes(r));
      }),
    channel_messages: (t, me, [channelId, limit]) => {
      if (!this.views.my_channels(t, me, [], ALL).some((x) => x.id === channelId)) return [];
      return newestVisible(t, t.channelMessage.filter((m) => m.channelId === channelId), me, limit);
    },
    my_channel_reads: (t, me) => t.channelRead.filter((r) => r.memberDid === me),
    my_events: (t, me, _args, lens) =>
      t.event
        .filter((e) => (isMember(t, e.groupDid, me) || t.rsvp.some((r) => r.eventUri === e.uri && r.attendeeDid === me)) && lens(e.groupDid))
        .map((e) => (isMember(t, e.groupDid, me) ? e : { ...e, shareToken: '' })),
    // Event admins get every RSVP. Other members, and guests who answered, get the `going` and
    // `interested` ones when the event shows attendees. Everyone gets their own.
    event_rsvps: (t, me, [uri]) => {
      const e = t.event.find((x) => x.uri === uri);
      if (!e) return [];
      // A host who is no longer a member is no admin; a guest sees the list only while coming.
      const admin = (parseRoles(e.hosts).includes(me) && isMember(t, e.groupDid, me)) || myPowers(t, e.groupDid, me).has('manageEvents');
      const coming = t.rsvp.some(
        (r) => r.eventUri === uri && r.attendeeDid === me && (r.status === 'going' || (r.status === 'interested' && !e.requiresApproval)),
      );
      const list = e.showAttendees && (isMember(t, e.groupDid, me) || coming);
      return t.rsvp
        .filter((r) => r.eventUri === uri && (admin || r.attendeeDid === me || (list && (r.status === 'going' || r.status === 'interested'))))
        .map((r) => (admin || r.attendeeDid === me ? r : { ...r, checkedInAt: 0, checkedInBy: '' }));
    },
    my_rsvps: (t, me) => t.rsvp.filter((r) => r.attendeeDid === me),
    my_tickets: (t, me) => t.ticket.filter((r) => r.attendeeDid === me),
    // One about a group shows where the group is listed; one about a chat, everywhere.
    my_notifications: (t, me, [limit], lens) =>
      t.notification
        .filter((n) => n.recipientDid === me && (n.groupDid === '' || lens(n.groupDid)) && mayReceive(t, n, me))
        .sort((a, b) => (a.id < b.id ? 1 : -1))
        .slice(0, viewLimit(limit)),
    my_notify_settings: (t, me) => t.notifySetting.filter((r) => r.did === me),
    my_chats: (t, me) => t.chat.filter((c) => !!chatMember(t, c.id, me)),
    // How far someone else has read, and whether they muted the chat, are theirs alone.
    my_chat_members: (t, me) =>
      t.chatMember.filter((m) => !!chatMember(t, m.chatId, me)).map((m) => (m.memberDid === me ? m : { ...m, lastReadSeq: 0, muted: false })),
    my_chat_keys: (t, me) => t.chatKey.filter((k) => k.recipientDid === me),
    chat_messages: (t, me, [chatId, limit]) => {
      const chat = t.chat.find((c) => c.id === chatId);
      if (!chat) return [];
      if (this.options.leakChatMessages) return t.chatMessage.filter((m) => m.chatId === chatId);
      const m = chatMember(t, chatId, me);
      if (!m) return [];
      return t.chatMessage
        .filter((x) => x.chatId === chatId && x.seq > m.joinedSeq)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, viewLimit(limit))
        .reverse();
    },
  };

  constructor(options: FakeServerOptions = {}) {
    this.options = options;
  }

  /** A `connectRealtime` for one person. */
  /**
   * A `connectRealtime` for one person. With `lens`, as from a community's app: the groups it lists
   * to them, asked at every run (so a change shows at the next `flush`). Without, every group.
   */
  connect(did: string, options: { lens?: () => readonly string[] } = {}): FakeRealtimeClient {
    const client = new FakeRealtimeClient(this, did, options.lens ? () => new Set(options.lens!()) : null);
    this.clients.add(client);
    return client;
  }

  /**
   * What the realtime hub does to the connections a person has open when they sign out everywhere
   * or are banned (the site's sign-out hook): they stop being that person, for good, and deliver
   * nothing of theirs again. Someone who connects afterwards is a new client.
   */
  cutOff(did: string): void {
    for (const c of this.clients) if (c.did === did) c.nobody = true;
    this.flush();
  }

  /** Changes the tables and delivers every subscription whose rows changed. */
  write(change: (t: FakeTables) => void): void {
    change(this.tables);
    this.flush();
  }

  /** The next sequence number of a container (group posts, channel or chat messages). */
  nextSeq(container: string): number {
    const n = (this.seqCounters.get(container) ?? 0) + 1;
    this.seqCounters.set(container, n);
    return n;
  }

  notificationId(): bigint {
    return this.nextNotificationId++;
  }

  /** Holds reducer calls until `release` runs them, so tests can order concurrent calls. */
  holdReducers(): void {
    this.held = [];
  }

  get heldCalls(): readonly { reducer: string; did: string }[] {
    return this.held ?? [];
  }

  /** Runs the held call at `index` (default: the oldest). */
  releaseOne(index = 0): void {
    const call = this.held?.splice(index, 1)[0];
    call?.run();
  }

  releaseAll(): void {
    const calls = this.held ?? [];
    this.held = null;
    for (const c of calls) c.run();
  }

  /** Subscriptions currently open, across clients, optionally for one view. */
  openSubscriptions(view?: string): number {
    let n = 0;
    for (const c of this.clients) n += c.openCount(view);
    return n;
  }

  /** Every `subscribe` call made so far, for asserting lifecycles. */
  subscribeLog(): { did: string; view: string; args: unknown[] }[] {
    return [...this.clients].flatMap((c) => c.log);
  }

  flush(): void {
    for (const c of this.clients) c.deliverAll(false);
  }

  /** @internal */
  removeClient(client: FakeRealtimeClient): void {
    this.clients.delete(client);
  }

  /** @internal */
  runReducer<R extends ClientReducerName>(did: string, reducer: R, args: ClientReducers[R]): Promise<void> {
    this.calls.push({ did, reducer, args });
    return new Promise<void>((resolve, reject) => {
      const run = () => {
        try {
          this.write((t) => this.applyReducer(t, did, reducer, args));
          resolve();
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      if (this.held) this.held.push({ run, reducer, did });
      else queueMicrotaskSafe(run);
    });
  }

  // The hub's calls (`src/lib/server/social/hub/calls.ts` in the webapp), check for check and
  // message for message, so a test of the client sees what the real hub would answer. One thing
  // left out: the hub also stores a `chatAdded` notification for each person a chat adds; here that
  // would put bigint IDs in tables that tests serialize with `JSON.stringify`.
  private applyReducer<R extends ClientReducerName>(t: FakeTables, me: string, reducer: R, rawArgs: ClientReducers[R]): void {
    const now = Date.now();
    switch (reducer) {
      case 'mark_channel_read': {
        const a = rawArgs as ClientReducers['mark_channel_read'];
        const channel = this.views.my_channels(t, me, [], ALL).find((c) => c.id === a.channelId);
        if (!channel) throw new Error('You cannot read this channel.');
        const upTo = Math.min(a.seq, channel.messageSeq);
        const id = `${a.channelId}#${me}`;
        const row = t.channelRead.find((r) => r.id === id);
        if (row) row.lastReadSeq = Math.max(row.lastReadSeq, upTo);
        else t.channelRead.push({ id, memberDid: me, channelId: a.channelId, lastReadSeq: upTo });
        return;
      }
      case 'mark_notifications_read': {
        const a = rawArgs as ClientReducers['mark_notifications_read'];
        for (const n of t.notification) if (n.recipientDid === me && n.id <= a.upToId && n.readAt === 0) n.readAt = now;
        return;
      }
      case 'create_chat': {
        const a = rawArgs as ClientReducers['create_chat'];
        if (!CHAT_ID_RE.test(a.chatId)) throw new Error('Invalid chat ID.');
        if (a.kind !== 'dm' && a.kind !== 'group') throw new Error('A chat is a dm or a group.');
        if (a.chatId.startsWith('dm-') !== (a.kind === 'dm')) throw new Error('Invalid chat ID.');
        if (a.title.length > TITLE_MAX) throw new Error('The title is too long.');
        const dids = this.checkKeys(t, a.keys);
        if (!dids.includes(me)) throw new Error('Include yourself in the chat.');
        if (a.kind === 'dm') {
          if (dids.length !== 2) throw new Error('A direct message has exactly two people.');
          if (a.title) throw new Error('A direct message has no title.');
          // A direct message's ID is the one its two members give.
          if (a.chatId !== dmChatId(dids[0]!, dids[1]!)) throw new Error('Invalid chat ID.');
        } else if (dids.length < 2) throw new Error('A group chat needs at least one other person.');
        // Only once the caller is one of the chat's own people: "already exists" said to anyone else
        // tells them whether two people have a direct message.
        const pairKey = [...dids].sort().join('#');
        if (t.chat.some((c) => c.id === a.chatId) || (a.kind === 'dm' && t.dmIndex.some((d) => d.pairKey === pairKey))) {
          throw new Error('A chat with that ID already exists.');
        }
        this.spendQuota(me, now, 1, dids.length - 1);
        if (a.kind === 'dm') t.dmIndex.push({ pairKey, chatId: a.chatId });
        t.chat.push({ id: a.chatId, kind: a.kind, title: a.title, createdBy: me, createdAt: now, keyEpoch: 1, messageSeq: 0, lastMessageAt: now, keyedEpoch: 1, titleEpoch: 0 });
        for (const did of dids) this.addMember(t, a.chatId, did, did === me ? 'owner' : 'member', me, now, 0);
        this.addKeys(t, a.chatId, 1, a.keys, me);
        return;
      }
      // A stale epoch is refused even for a retry of a send that landed, then a retry is answered as done.
      case 'send_chat_message': {
        const a = rawArgs as ClientReducers['send_chat_message'];
        const chat = this.requireChat(t, a.chatId, me);
        if (a.epoch !== chat.keyEpoch) throw new Error('StaleEpoch: the chat key changed. Try again.');
        if ((chat.keyedEpoch || chat.keyEpoch) !== chat.keyEpoch) throw new Error('StaleEpoch: this chat is waiting for a new key. Try again.');
        if (!a.nonce || !a.ciphertext) throw new Error('The message is empty.');
        if (a.nonce.length > NONCE_MAX) throw new Error('The nonce is too long.');
        if (a.ciphertext.length > CIPHERTEXT_MAX) throw new Error('The message is too long.');
        if (a.clientId.length > CLIENT_ID_MAX) throw new Error('The client ID is too long.');
        const dedupeKey = `${a.chatId}#${me}#${a.clientId}`;
        if (a.clientId && this.clientIds.has(dedupeKey)) return;
        const seq = this.nextSeq(`chat:${a.chatId}`);
        chat.messageSeq = seq;
        chat.lastMessageAt = now;
        if (a.clientId) this.clientIds.set(dedupeKey, seq);
        t.chatMessage.push({ id: `${a.chatId}#${seq}`, chatId: a.chatId, seq, senderDid: me, epoch: a.epoch, nonce: a.nonce, ciphertext: a.ciphertext, createdAt: now, deleted: false });
        // What I send, I have read.
        chatMember(t, a.chatId, me)!.lastReadSeq = seq;
        return;
      }
      case 'delete_chat_message': {
        const a = rawArgs as ClientReducers['delete_chat_message'];
        this.requireChat(t, a.chatId, me);
        const msg = t.chatMessage.find((m) => m.chatId === a.chatId && m.seq === a.seq);
        if (!msg || msg.senderDid !== me) throw new Error('You can delete only your own messages.');
        msg.ciphertext = '';
        msg.nonce = '';
        msg.deleted = true;
        return;
      }
      case 'add_chat_members': {
        const a = rawArgs as ClientReducers['add_chat_members'];
        const chat = this.requireGroupChat(this.requireChat(t, a.chatId, me));
        this.requireManager(t, a.chatId, me);
        this.checkEpoch(chat, a.newEpoch);
        if (a.title.length > TITLE_MAX) throw new Error('The title is too long.');
        const dids = this.checkKeys(t, a.keys);
        const current = t.chatMember.filter((m) => m.chatId === a.chatId).map((m) => m.memberDid);
        if (current.some((d) => !dids.includes(d))) throw new Error('Seal the new key to everyone already in the chat.');
        const added = dids.filter((d) => !current.includes(d));
        if (added.length === 0) throw new Error('Name at least one person to add.');
        this.spendQuota(me, now, 0, added.length);
        // Older messages were sealed under keys the new members never receive, and the views stop
        // them at this point so they never see the ciphertext.
        for (const did of added) this.addMember(t, a.chatId, did, 'member', me, now, chat.messageSeq);
        this.rotateTo(t, chat, a.newEpoch, a.title, a.keys, me);
        return;
      }
      case 'remove_chat_member': {
        const a = rawArgs as ClientReducers['remove_chat_member'];
        const chat = this.requireGroupChat(this.requireChat(t, a.chatId, me));
        if (a.memberDid === me) throw new Error('To leave a chat, leave it; you cannot remove yourself.');
        this.requireManager(t, a.chatId, me);
        const target = chatMember(t, a.chatId, a.memberDid);
        if (!target) throw new Error('That person is not in this chat.');
        if (target.role === 'owner') throw new Error('The owner cannot be removed.');
        this.checkEpoch(chat, a.newEpoch);
        if (a.title.length > TITLE_MAX) throw new Error('The title is too long.');
        const remaining = t.chatMember.filter((m) => m.chatId === a.chatId && m.memberDid !== a.memberDid).map((m) => m.memberDid);
        this.checkExactly(this.checkKeys(t, a.keys), remaining, 'Seal the new key to exactly the people who remain.');
        this.dropMember(t, a.chatId, a.memberDid);
        this.rotateTo(t, chat, a.newEpoch, a.title, a.keys, me);
        return;
      }
      // The leaver supplies no key: the chat moves to an epoch with none, for someone who remains.
      case 'leave_chat': {
        const a = rawArgs as ClientReducers['leave_chat'];
        const chat = this.requireGroupChat(this.requireChat(t, a.chatId, me));
        const mine = chatMember(t, a.chatId, me)!;
        this.dropMember(t, a.chatId, me);
        const remaining = t.chatMember
          .filter((m) => m.chatId === a.chatId)
          .sort((x, y) => x.joinedAt - y.joinedAt || (x.memberDid < y.memberDid ? -1 : 1));
        if (remaining.length === 0) {
          t.chat = t.chat.filter((c) => c.id !== a.chatId);
          t.chatKey = t.chatKey.filter((k) => k.chatId !== a.chatId);
          t.chatMessage = t.chatMessage.filter((m) => m.chatId !== a.chatId);
          return;
        }
        if (mine.role === 'owner') (remaining.find((m) => m.role === 'admin') ?? remaining[0]!).role = 'owner';
        chat.titleEpoch = chat.titleEpoch || chat.keyedEpoch || chat.keyEpoch;
        chat.keyedEpoch = chat.keyedEpoch || chat.keyEpoch;
        chat.keyEpoch += 1;
        return;
      }
      case 'rekey_chat': {
        const a = rawArgs as ClientReducers['rekey_chat'];
        const chat = this.requireChat(t, a.chatId, me);
        this.checkEpoch(chat, a.newEpoch);
        if (a.title.length > TITLE_MAX) throw new Error('The title is too long.');
        if (chat.kind !== 'group' && a.title) throw new Error('A direct message has no title.');
        const members = t.chatMember.filter((m) => m.chatId === a.chatId).map((m) => m.memberDid);
        this.checkExactly(this.checkKeys(t, a.keys), members, 'Seal the new key to exactly the people in the chat.');
        // Naming a chat is for its owner and admins: from anyone else the title stays as it was,
        // under the key it was written with.
        const role = chatMember(t, a.chatId, me)!.role;
        this.rotateTo(t, chat, a.newEpoch, chat.kind === 'group' && (role === 'owner' || role === 'admin') ? a.title : undefined, a.keys, me);
        return;
      }
      case 'rename_chat': {
        const a = rawArgs as ClientReducers['rename_chat'];
        const chat = this.requireGroupChat(this.requireChat(t, a.chatId, me));
        this.requireManager(t, a.chatId, me);
        if (a.title.length > TITLE_MAX) throw new Error('The title is too long.');
        chat.title = a.title;
        chat.titleEpoch = 0;
        return;
      }
      // The owner makes someone an admin or a member, or hands over ownership (becoming an admin).
      case 'set_chat_member_role': {
        const a = rawArgs as ClientReducers['set_chat_member_role'];
        this.requireGroupChat(this.requireChat(t, a.chatId, me));
        const mine = chatMember(t, a.chatId, me)!;
        if (mine.role !== 'owner') throw new Error('Only the owner can change roles.');
        if (a.role !== 'owner' && a.role !== 'admin' && a.role !== 'member') throw new Error('Unknown chat role.');
        const target = chatMember(t, a.chatId, a.memberDid);
        if (!target) throw new Error('That person is not in this chat.');
        if (a.memberDid === me) {
          if (a.role !== 'owner') throw new Error('Hand ownership to someone else first.');
          return;
        }
        target.role = a.role;
        if (a.role === 'owner') mine.role = 'admin';
        return;
      }
      case 'mark_chat_read': {
        const a = rawArgs as ClientReducers['mark_chat_read'];
        const chat = this.requireChat(t, a.chatId, me);
        const m = chatMember(t, a.chatId, me)!;
        m.lastReadSeq = Math.max(m.lastReadSeq, Math.min(a.seq, chat.messageSeq));
        return;
      }
      case 'set_chat_muted': {
        const a = rawArgs as ClientReducers['set_chat_muted'];
        const m = chatMember(t, a.chatId, me);
        if (!m) throw new Error(NOT_IN_CHAT);
        m.muted = a.muted;
        return;
      }
    }
  }

  private requireChat(t: FakeTables, chatId: string, me: string): ChatRow {
    const chat = t.chat.find((c) => c.id === chatId);
    if (!chat || !chatMember(t, chatId, me)) throw new Error(NOT_IN_CHAT);
    return chat;
  }

  private requireGroupChat(chat: ChatRow): ChatRow {
    if (chat.kind !== 'group') throw new Error('Only group chats can do this.');
    return chat;
  }

  private requireManager(t: FakeTables, chatId: string, me: string): void {
    const role = chatMember(t, chatId, me)?.role;
    if (role !== 'owner' && role !== 'admin') throw new Error('Only the owner or an admin can do this.');
  }

  /** Sealed keys: distinct, within limits, each to a person who has published a public key. */
  private checkKeys(t: FakeTables, keys: { did: string; wrappedKey: string }[]): string[] {
    if (keys.length > LIMITS.chatMembersMax) throw new Error(`A chat has at most ${LIMITS.chatMembersMax} people.`);
    const dids: string[] = [];
    for (const k of keys) {
      if (dids.includes(k.did)) throw new Error('Each person appears once.');
      if (!k.wrappedKey) throw new Error('Every person needs a sealed key.');
      if (k.wrappedKey.length > WRAPPED_KEY_MAX) throw new Error('A sealed key is too long.');
      if (!t.user.some((u) => u.did === k.did && u.e2eePublicKey)) throw new Error('Someone in this chat has not set up encrypted chat yet.');
      dids.push(k.did);
    }
    return dids;
  }

  private spendQuota(me: string, now: number, chats: number, people: number): void {
    let q = this.quota.get(me);
    if (!q || now - q.windowStart >= QUOTA_WINDOW_MS) this.quota.set(me, (q = { windowStart: now, chats: 0, people: 0 }));
    q.chats += chats;
    q.people += people;
    if (q.chats > CHATS_PER_WINDOW || q.people > PEOPLE_PER_WINDOW) throw new Error('You have started a lot of chats in the last hour. Try again later.');
  }

  private addMember(t: FakeTables, chatId: string, did: string, role: string, by: string, now: number, joinedSeq: number): void {
    t.chatMember.push({ id: `${chatId}#${did}`, chatId, memberDid: did, role, addedBy: by, joinedAt: now, joinedSeq, lastReadSeq: joinedSeq, muted: false });
  }

  private addKeys(t: FakeTables, chatId: string, epoch: number, keys: { did: string; wrappedKey: string }[], by: string): void {
    for (const k of keys) t.chatKey.push({ id: `${chatId}#${epoch}#${k.did}`, chatId, recipientDid: k.did, epoch, wrappedKey: k.wrappedKey, wrappedBy: by });
  }

  private checkEpoch(chat: ChatRow, newEpoch: number): void {
    if (newEpoch !== chat.keyEpoch + 1) throw new Error('StaleEpoch: someone else changed this chat first. Try again.');
  }

  private checkExactly(named: string[], members: string[], message: string): void {
    if (members.length !== named.length || !members.every((d) => named.includes(d))) throw new Error(message);
  }

  private dropMember(t: FakeTables, chatId: string, did: string): void {
    t.chatMember = t.chatMember.filter((m) => !(m.chatId === chatId && m.memberDid === did));
    t.chatKey = t.chatKey.filter((k) => !(k.chatId === chatId && k.recipientDid === did));
  }

  /** With no `title`, the title stays as it is, under the key it was written with (`titleEpoch`). */
  private rotateTo(t: FakeTables, chat: ChatRow, epoch: number, title: string | undefined, keys: { did: string; wrappedKey: string }[], me: string): void {
    if (title === undefined) chat.titleEpoch = chat.titleEpoch || chat.keyedEpoch || chat.keyEpoch;
    else {
      chat.title = title;
      chat.titleEpoch = 0;
    }
    chat.keyEpoch = epoch;
    chat.keyedEpoch = epoch;
    this.addKeys(t, chat.id, epoch, keys, me);
  }
}

function queueMicrotaskSafe(fn: () => void): void {
  void Promise.resolve().then(fn);
}

function fingerprint(rows: unknown[]): string {
  return JSON.stringify(rows, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v));
}

interface Sub {
  view: string;
  args: unknown[];
  users: string[] | null;
  onRows: (rows: never[]) => void;
  onError?: (error: Error) => void;
  last: string | null;
}

export class FakeRealtimeClient implements RealtimeClient {
  private currentStatus: RealtimeStatus = 'connected';
  private readonly statusListeners = new Set<(s: RealtimeStatus) => void>();
  private readonly subs = new Set<Sub>();
  private failNext = new Map<string, string>();
  readonly log: { did: string; view: string; args: unknown[] }[] = [];
  closed = false;
  /** Set by `FakeServer.cutOff`: the connection is open and is no longer anyone's. */
  nobody = false;

  constructor(
    private readonly server: FakeServer,
    readonly did: string,
    private readonly lensOf: (() => ReadonlySet<string>) | null = null,
  ) {}

  status(): RealtimeStatus {
    return this.currentStatus;
  }

  onStatus(listener: (status: RealtimeStatus) => void): Unsubscribe {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  subscribe<V extends ViewName>(view: V, args: ViewArgs<V>, onRows: (rows: ViewRow<V>[]) => void, onError?: (error: Error) => void): Unsubscribe {
    this.log.push({ did: this.did, view, args: [...args] });
    const sub: Sub = { view, args: [...args], users: null, onRows: onRows as (rows: never[]) => void, ...(onError ? { onError } : {}), last: null };
    this.subs.add(sub);
    const failure = this.failNext.get(view);
    if (failure !== undefined) {
      this.failNext.delete(view);
      queueMicrotaskSafe(() => sub.onError?.(new Error(failure)));
    } else if (this.currentStatus === 'connected') queueMicrotaskSafe(() => this.deliver(sub, true));
    return () => this.subs.delete(sub);
  }

  subscribeUsers(dids: readonly string[], onRows: (rows: UserRow[]) => void): Unsubscribe {
    this.log.push({ did: this.did, view: 'users', args: [...dids] });
    const sub: Sub = { view: 'users', args: [], users: [...dids], onRows: onRows as (rows: never[]) => void, last: null };
    this.subs.add(sub);
    if (this.currentStatus === 'connected') queueMicrotaskSafe(() => this.deliver(sub, true));
    return () => this.subs.delete(sub);
  }

  call<R extends ClientReducerName>(reducer: R, args: ClientReducers[R]): Promise<void> {
    if (this.currentStatus !== 'connected') return Promise.reject(new Error('Not connected.'));
    if (this.nobody) return Promise.reject(new Error('Sign in again to continue.'));
    return this.server.runReducer(this.did, reducer, args);
  }

  close(): void {
    this.closed = true;
    this.subs.clear();
    this.server.removeClient(this);
  }

  /** The next subscription to `view` fails with `message`. */
  failNextSubscribe(view: string, message = 'Subscription failed.'): void {
    this.failNext.set(view, message);
  }

  /** Makes every open subscription of `view` fail now, as a dropped query would. */
  failOpen(view: string, message = 'Subscription failed.'): void {
    for (const sub of this.subs) if (sub.view === view) sub.onError?.(new Error(message));
  }

  setStatus(status: RealtimeStatus): void {
    this.currentStatus = status;
    for (const l of this.statusListeners) l(status);
    // Like the real client: after a reconnect every subscription gets fresh rows.
    if (status === 'connected') this.deliverAll(true);
  }

  openCount(view?: string): number {
    let n = 0;
    for (const s of this.subs) if (!view || s.view === view) n++;
    return n;
  }

  /** @internal */
  deliverAll(force: boolean): void {
    if (this.currentStatus !== 'connected') return;
    for (const sub of [...this.subs]) this.deliver(sub, force);
  }

  private deliver(sub: Sub, force: boolean): void {
    if (!this.subs.has(sub) || this.currentStatus !== 'connected') return;
    const t = this.server.tables;
    let rows: unknown[];
    if (sub.users) {
      const wanted = sub.users;
      rows = t.user.filter((u) => wanted.includes(u.did));
    } else if (this.nobody) rows = [];
    else {
      const impl = this.server.views[sub.view as ViewName] as (t: FakeTables, me: string, args: unknown[], lens: Lens) => unknown[];
      const listed = this.lensOf?.();
      rows = impl(this.server.tablesFor(sub.view), this.did, sub.args, listed ? (g) => listed.has(g) : ALL);
    }
    // Hand out copies, as a real client deserializes fresh objects.
    const copy = rows.map((r) => ({ ...(r as object) }));
    const print = fingerprint(copy);
    if (!force && print === sub.last) return;
    sub.last = print;
    sub.onRows(copy as never[]);
  }
}
