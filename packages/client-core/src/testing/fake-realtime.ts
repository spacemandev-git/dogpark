/**
 * An in-memory stand-in for the SpacetimeDB module, for tests of client-core and of the apps built
 * on it. It keeps the tables of `packages/stdb/src/rows.ts`, answers the views of
 * `packages/stdb/src/contract.ts` with the same filtering rules (membership, windows by sequence
 * number, chat `joinedSeq`), and implements the client reducers, including the chat key-epoch rule.
 *
 * Every write re-evaluates every subscription and delivers the ones whose rows changed, the way the
 * real client re-delivers after a transaction. Tests can drop and restore a client's connection,
 * make a subscription fail, hold reducer calls to interleave them, and make the server misbehave.
 */

import { dmChatId } from '@dogpark/crypto';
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
} from '@dogpark/stdb';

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

type ViewImpl = { [V in ViewName]: (t: FakeTables, me: string, args: ViewArgs<V>) => ViewRow<V>[] };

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

function visibleContent<R extends { hidden: boolean; authorDid: string; groupDid: string }>(t: FakeTables, rows: R[], me: string): R[] {
  return rows.filter((r) => !r.hidden || r.authorDid === me || myPowers(t, r.groupDid, me).has('moderate'));
}

function chatMember(t: FakeTables, chatId: string, me: string): ChatMemberRow | undefined {
  return t.chatMember.find((m) => m.chatId === chatId && m.memberDid === me);
}

export interface FakeServerOptions {
  /** Misbehave: `chat_messages` returns every message of a chat to anyone, ignoring membership and `joinedSeq`. */
  leakChatMessages?: boolean;
}

export class FakeServer {
  readonly tables: FakeTables = emptyTables();
  readonly options: FakeServerOptions;
  private readonly clients = new Set<FakeRealtimeClient>();
  private seqCounters = new Map<string, number>();
  private clientIds = new Map<string, number>();
  private nextNotificationId = 1n;
  private held: { run: () => void; reducer: string; did: string }[] | null = null;
  /** Reducer calls made, in order, with the caller's DID. */
  readonly calls: { did: string; reducer: ClientReducerName; args: unknown }[] = [];

  readonly views: ViewImpl = {
    my_profile: (t, me) => t.userPrivate.filter((u) => u.did === me),
    my_memberships: (t, me) => t.membership.filter((m) => m.memberDid === me),
    my_groups: (t, me) => t.group.filter((g) => isMember(t, g.did, me)),
    my_invites: (t, me) => t.invite.filter((i) => i.memberDid === me),
    my_join_requests: (t, me) => t.joinRequest.filter((r) => r.memberDid === me),
    group_by_did: (t, me, [did]) => t.group.filter((g) => g.did === did && (readable(t, did, me) || g.listed)),
    group_roles: (t, me, [did]) => (readable(t, did, me) ? t.role.filter((r) => r.groupDid === did) : []),
    group_members: (t, me, [did]) => (readable(t, did, me) ? t.membership.filter((m) => m.groupDid === did) : []),
    group_join_requests: (t, me, [did]) => (myPowers(t, did, me).has('manageMembers') ? t.joinRequest.filter((r) => r.groupDid === did) : []),
    group_invites: (t, me, [did]) => (myPowers(t, did, me).has('manageMembers') ? t.invite.filter((r) => r.groupDid === did) : []),
    home_posts: (t, me, [perGroup]) =>
      visibleContent(
        t,
        t.post.filter((p) => {
          if (!isMember(t, p.groupDid, me)) return false;
          const newest = t.group.find((g) => g.did === p.groupDid)?.postSeq ?? 0;
          return p.seq > newest - perGroup;
        }),
        me,
      ),
    group_posts: (t, me, [did, limit]) => {
      if (!readable(t, did, me)) return [];
      const newest = t.group.find((g) => g.did === did)?.postSeq ?? 0;
      return visibleContent(t, t.post.filter((p) => p.groupDid === did && p.seq > newest - limit), me);
    },
    post_by_uri: (t, me, [uri]) => visibleContent(t, t.post.filter((p) => p.uri === uri && readable(t, p.groupDid, me)), me),
    post_comments: (t, me, [uri]) => visibleContent(t, t.comment.filter((c) => c.postUri === uri && readable(t, c.groupDid, me)), me),
    my_poll_votes: (t, me) => t.pollVote.filter((v) => v.voterDid === me && readable(t, v.groupDid, me)),
    my_channels: (t, me) =>
      t.channel.filter((c) => {
        const m = t.membership.find((x) => x.groupDid === c.groupDid && x.memberDid === me);
        if (!m) return false;
        const allowed = parseRoles(c.readRoles);
        return allowed.length === 0 || parseRoles(m.roles).some((r) => allowed.includes(r));
      }),
    channel_messages: (t, me, [channelId, limit]) => {
      const c = this.views.my_channels(t, me, []).find((x) => x.id === channelId);
      if (!c) return [];
      return visibleContent(t, t.channelMessage.filter((m) => m.channelId === channelId && m.seq > c.messageSeq - limit), me);
    },
    my_channel_reads: (t, me) => t.channelRead.filter((r) => r.memberDid === me),
    my_events: (t, me) =>
      t.event
        .filter((e) => isMember(t, e.groupDid, me) || t.rsvp.some((r) => r.eventUri === e.uri && r.attendeeDid === me))
        .map((e) => (isMember(t, e.groupDid, me) ? e : { ...e, shareToken: '' })),
    event_rsvps: (t, me, [uri]) => {
      const e = t.event.find((x) => x.uri === uri);
      if (!e) return [];
      const admin = parseRoles(e.hosts).includes(me) || myPowers(t, e.groupDid, me).has('manageEvents');
      return t.rsvp.filter((r) => r.eventUri === uri && (admin || r.attendeeDid === me || (e.showAttendees && (r.status === 'going' || r.status === 'interested'))));
    },
    my_rsvps: (t, me) => t.rsvp.filter((r) => r.attendeeDid === me),
    my_tickets: (t, me) => t.ticket.filter((r) => r.attendeeDid === me),
    my_notifications: (t, me, [limit]) =>
      t.notification
        .filter((n) => n.recipientDid === me)
        .sort((a, b) => (a.id < b.id ? 1 : -1))
        .slice(0, limit),
    my_notify_settings: (t, me) => t.notifySetting.filter((r) => r.did === me),
    my_chats: (t, me) => t.chat.filter((c) => !!chatMember(t, c.id, me)),
    my_chat_members: (t, me) => t.chatMember.filter((m) => !!chatMember(t, m.chatId, me)),
    my_chat_keys: (t, me) => t.chatKey.filter((k) => k.recipientDid === me),
    chat_messages: (t, me, [chatId, limit]) => {
      const chat = t.chat.find((c) => c.id === chatId);
      if (!chat) return [];
      if (this.options.leakChatMessages) return t.chatMessage.filter((m) => m.chatId === chatId);
      const m = chatMember(t, chatId, me);
      if (!m) return [];
      const floor = Math.max(chat.messageSeq - limit, m.joinedSeq);
      return t.chatMessage.filter((x) => x.chatId === chatId && x.seq > floor);
    },
  };

  constructor(options: FakeServerOptions = {}) {
    this.options = options;
  }

  /** A `connectRealtime` for one person. */
  connect(did: string): FakeRealtimeClient {
    const client = new FakeRealtimeClient(this, did);
    this.clients.add(client);
    return client;
  }

  /**
   * What the module's `revoke_identity` does to the connections a person has open: they stay
   * open and stop being that person, for good. Someone who connects afterwards is a new client.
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

  private applyReducer<R extends ClientReducerName>(t: FakeTables, me: string, reducer: R, rawArgs: ClientReducers[R]): void {
    const now = Date.now();
    switch (reducer) {
      case 'mark_channel_read': {
        const a = rawArgs as ClientReducers['mark_channel_read'];
        const id = `${a.channelId}#${me}`;
        const row = t.channelRead.find((r) => r.id === id);
        if (row) row.lastReadSeq = Math.max(row.lastReadSeq, a.seq);
        else t.channelRead.push({ id, memberDid: me, channelId: a.channelId, lastReadSeq: a.seq });
        return;
      }
      case 'mark_notifications_read': {
        const a = rawArgs as ClientReducers['mark_notifications_read'];
        for (const n of t.notification) if (n.recipientDid === me && n.id <= a.upToId && n.readAt === 0) n.readAt = now;
        return;
      }
      case 'create_chat': {
        const a = rawArgs as ClientReducers['create_chat'];
        if (a.chatId.startsWith('dm-') !== (a.kind === 'dm')) throw new Error('Invalid chat ID.');
        const dids = a.keys.map((k) => k.did);
        if (t.chat.some((c) => c.id === a.chatId)) throw new Error('A chat with that ID already exists.');
        // As the module does: a direct message's ID is the one its two members give.
        if (a.kind === 'dm' && (dids.length !== 2 || dids[0] === dids[1] || a.chatId !== dmChatId(dids[0]!, dids[1]!))) throw new Error('Invalid chat ID.');
        if (!dids.includes(me)) throw new Error('You must be a member of a chat you create.');
        if (new Set(dids).size !== dids.length) throw new Error('A member is listed twice.');
        if (a.kind === 'dm') {
          if (dids.length !== 2 || a.title) throw new Error('A DM has exactly two members and no title.');
          t.dmIndex.push({ pairKey: [...dids].sort().join('#'), chatId: a.chatId });
        } else if (a.kind !== 'group') throw new Error('Unknown chat kind.');
        t.chat.push({ id: a.chatId, kind: a.kind, title: a.title, createdBy: me, createdAt: now, keyEpoch: 1, messageSeq: 0, lastMessageAt: 0, keyedEpoch: 1 });
        for (const k of a.keys) {
          t.chatMember.push({ id: `${a.chatId}#${k.did}`, chatId: a.chatId, memberDid: k.did, role: k.did === me ? 'owner' : 'member', addedBy: me, joinedAt: now, joinedSeq: 0, lastReadSeq: 0, muted: false });
          t.chatKey.push({ id: `${a.chatId}#1#${k.did}`, chatId: a.chatId, recipientDid: k.did, epoch: 1, wrappedKey: k.wrappedKey, wrappedBy: me });
        }
        return;
      }
      case 'send_chat_message': {
        const a = rawArgs as ClientReducers['send_chat_message'];
        const chat = this.requireChat(t, a.chatId, me);
        const dedupeKey = `${a.chatId}#${me}#${a.clientId}`;
        if (this.clientIds.has(dedupeKey)) return;
        if (a.epoch !== chat.keyEpoch) throw new Error(`Stale epoch: the chat is at epoch ${chat.keyEpoch}.`);
        if ((chat.keyedEpoch || chat.keyEpoch) !== chat.keyEpoch) throw new Error('Stale epoch: this chat is waiting for a new key.');
        const seq = this.nextSeq(`chat:${a.chatId}`);
        chat.messageSeq = seq;
        chat.lastMessageAt = now;
        this.clientIds.set(dedupeKey, seq);
        t.chatMessage.push({ id: `${a.chatId}#${seq}`, chatId: a.chatId, seq, senderDid: me, epoch: a.epoch, nonce: a.nonce, ciphertext: a.ciphertext, createdAt: now, deleted: false });
        return;
      }
      case 'delete_chat_message': {
        const a = rawArgs as ClientReducers['delete_chat_message'];
        const msg = t.chatMessage.find((m) => m.chatId === a.chatId && m.seq === a.seq);
        if (!msg || msg.senderDid !== me) throw new Error('You can delete only your own messages.');
        msg.ciphertext = '';
        msg.nonce = '';
        msg.deleted = true;
        return;
      }
      case 'add_chat_members': {
        const a = rawArgs as ClientReducers['add_chat_members'];
        const chat = this.requireChat(t, a.chatId, me);
        if (chat.kind !== 'group') throw new Error('Only group chats take new members.');
        const role = chatMember(t, a.chatId, me)!.role;
        if (role !== 'owner' && role !== 'admin') throw new Error('Only owners and admins add members.');
        this.checkEpoch(chat, a.newEpoch);
        const current = t.chatMember.filter((m) => m.chatId === a.chatId).map((m) => m.memberDid);
        const next = a.keys.map((k) => k.did);
        if (!current.every((d) => next.includes(d))) throw new Error('Keys must name every member after the change.');
        for (const did of next) {
          if (current.includes(did)) continue;
          t.chatMember.push({ id: `${a.chatId}#${did}`, chatId: a.chatId, memberDid: did, role: 'member', addedBy: me, joinedAt: now, joinedSeq: chat.messageSeq, lastReadSeq: chat.messageSeq, muted: false });
        }
        this.rotateTo(t, chat, a.newEpoch, a.title, a.keys, me);
        return;
      }
      case 'remove_chat_member': {
        const a = rawArgs as ClientReducers['remove_chat_member'];
        const chat = this.requireChat(t, a.chatId, me);
        if (chat.kind !== 'group') throw new Error('Only group chats remove members.');
        const role = chatMember(t, a.chatId, me)!.role;
        if (a.memberDid === me) throw new Error('To leave a chat, leave it; you cannot remove yourself.');
        if (role !== 'owner' && role !== 'admin') throw new Error('Only owners and admins remove members.');
        this.checkEpoch(chat, a.newEpoch);
        const remaining = t.chatMember.filter((m) => m.chatId === a.chatId && m.memberDid !== a.memberDid).map((m) => m.memberDid);
        this.checkExactly(a.keys, remaining);
        this.dropMember(t, a.chatId, a.memberDid);
        this.rotateTo(t, chat, a.newEpoch, a.title, a.keys, me);
        return;
      }
      case 'leave_chat': {
        const a = rawArgs as ClientReducers['leave_chat'];
        const chat = this.requireChat(t, a.chatId, me);
        if (chat.kind !== 'group') throw new Error('Only group chats can be left.');
        const mine = chatMember(t, a.chatId, me)!;
        this.dropMember(t, a.chatId, me);
        const remaining = t.chatMember.filter((m) => m.chatId === a.chatId);
        if (remaining.length === 0) {
          t.chat = t.chat.filter((c) => c.id !== a.chatId);
          t.chatKey = t.chatKey.filter((k) => k.chatId !== a.chatId);
          t.chatMessage = t.chatMessage.filter((m) => m.chatId !== a.chatId);
          return;
        }
        if (mine.role === 'owner') {
          const byAge = [...remaining].sort((x, y) => x.joinedAt - y.joinedAt);
          (byAge.find((m) => m.role === 'admin') ?? byAge[0]!).role = 'owner';
        }
        // Whoever leaves supplies no key: the chat waits at a new epoch for someone who remains.
        chat.keyedEpoch = chat.keyedEpoch || chat.keyEpoch;
        chat.keyEpoch += 1;
        return;
      }
      case 'rekey_chat': {
        const a = rawArgs as ClientReducers['rekey_chat'];
        const chat = this.requireChat(t, a.chatId, me);
        this.checkEpoch(chat, a.newEpoch);
        this.checkExactly(a.keys, t.chatMember.filter((m) => m.chatId === a.chatId).map((m) => m.memberDid));
        this.rotateTo(t, chat, a.newEpoch, a.title, a.keys, me);
        return;
      }
      case 'rename_chat': {
        const a = rawArgs as ClientReducers['rename_chat'];
        const chat = this.requireChat(t, a.chatId, me);
        chat.title = a.title;
        return;
      }
      case 'set_chat_member_role': {
        const a = rawArgs as ClientReducers['set_chat_member_role'];
        const m = chatMember(t, a.chatId, a.memberDid);
        if (m) m.role = a.role;
        return;
      }
      case 'mark_chat_read': {
        const a = rawArgs as ClientReducers['mark_chat_read'];
        const m = chatMember(t, a.chatId, me);
        if (m) m.lastReadSeq = Math.max(m.lastReadSeq, a.seq);
        return;
      }
      case 'set_chat_muted': {
        const a = rawArgs as ClientReducers['set_chat_muted'];
        const m = chatMember(t, a.chatId, me);
        if (m) m.muted = a.muted;
        return;
      }
    }
  }

  private requireChat(t: FakeTables, chatId: string, me: string): ChatRow {
    const chat = t.chat.find((c) => c.id === chatId);
    if (!chat || !chatMember(t, chatId, me)) throw new Error('You are not in this chat.');
    return chat;
  }

  private checkEpoch(chat: ChatRow, newEpoch: number): void {
    if (newEpoch !== chat.keyEpoch + 1) throw new Error(`Stale epoch: the chat is at epoch ${chat.keyEpoch}.`);
  }

  private checkExactly(keys: { did: string }[], members: string[]): void {
    const named = keys.map((k) => k.did);
    if (members.length !== named.length || !members.every((d) => named.includes(d))) throw new Error('Keys must name exactly the members after the change.');
  }

  private dropMember(t: FakeTables, chatId: string, did: string): void {
    t.chatMember = t.chatMember.filter((m) => !(m.chatId === chatId && m.memberDid === did));
    t.chatKey = t.chatKey.filter((k) => !(k.chatId === chatId && k.recipientDid === did));
  }

  private rotateTo(t: FakeTables, chat: ChatRow, epoch: number, title: string, keys: { did: string; wrappedKey: string }[], me: string): void {
    chat.keyEpoch = epoch;
    chat.keyedEpoch = epoch;
    chat.title = title;
    for (const k of keys) t.chatKey.push({ id: `${chat.id}#${epoch}#${k.did}`, chatId: chat.id, recipientDid: k.did, epoch, wrappedKey: k.wrappedKey, wrappedBy: me });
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
      const impl = this.server.views[sub.view as ViewName] as (t: FakeTables, me: string, args: unknown[]) => unknown[];
      rows = impl(t, this.did, sub.args);
    }
    // Hand out copies, as a real client deserializes fresh objects.
    const copy = rows.map((r) => ({ ...(r as object) }));
    const print = fingerprint(copy);
    if (!force && print === sub.last) return;
    sub.last = print;
    sub.onRows(copy as never[]);
  }
}
