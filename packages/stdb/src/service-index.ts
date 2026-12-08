/**
 * How the API reads and writes the index. THIS FILE IS THE SERVICE CONTRACT.
 *
 * `StdbServiceIndex` (in this package) implements it over one SpacetimeDB connection that the API
 * opens as the database owner. Every write is a reducer the module accepts only from the owner
 * identity. The API never touches SpacetimeDB except through this interface, so route code can be
 * tested against any implementation of it.
 *
 * Reads are synchronous: they answer from the connection's subscription cache, which holds the
 * small tables the API needs for authorization. The three big tables (posts, comments, channel
 * messages) are not cached; their lookups are async point queries.
 *
 * Writes resolve when the transaction has committed and reject with the reducer's error message.
 * After a write resolves, the read methods reflect it.
 */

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
  PostRow,
  PushDeviceRow,
  RoleRow,
  RsvpRow,
  TicketRow,
  UserPrivateRow,
  UserRow,
} from './rows.ts';
import type { NotifyScope } from '@dogpark/shared';

/** Columns the module maintains itself and a writer never supplies. */
type Maintained<T, K extends keyof T> = Omit<T, K>;

export type GroupInput = Maintained<GroupRow, 'memberCount' | 'postSeq'>;
export type PostInput = Maintained<PostRow, 'seq' | 'commentCount' | 'pollTally'>;
export type ChannelInput = Maintained<ChannelRow, 'messageSeq' | 'lastMessageAt'>;
export type ChannelMessageInput = Maintained<ChannelMessageRow, 'seq'>;
export type EventInput = Maintained<EventRow, 'goingCount'>;
export type RoleInput = Maintained<RoleRow, 'id'>;
export type MembershipInput = Maintained<MembershipRow, 'id'>;
export type GroupInviteInput = Maintained<GroupInviteRow, 'id'>;
export type JoinRequestInput = Maintained<JoinRequestRow, 'id'>;
export type NotificationInput = Maintained<NotificationRow, 'id' | 'readAt' | 'postUri'> & { postUri?: string };

export interface RsvpInput {
  eventUri: string;
  attendeeDid: string;
  status: string;
  isGuest: boolean;
  updatedAt: number;
  /**
   * The ticket to issue. Required when `status` is `going`; the module keeps an existing ticket's
   * code. Any other status removes the attendee's ticket and clears their check-in.
   */
  ticketCode: string;
}

export interface ServiceIndexReads {
  getUser(did: string): UserRow | undefined;
  getUserByHandle(handle: string): UserRow | undefined;
  getUserPrivate(did: string): UserPrivateRow | undefined;
  /** Every user. For search over a small directory; callers must not hold the result. */
  allUsers(): Iterable<UserRow>;

  getSession(tokenHash: string): AppSessionRow | undefined;
  /**
   * When this person last signed out everywhere, or 0 if they never have. It goes into the
   * subject of their database tokens (`stdbSubject`); the module refuses any other value.
   */
  signedOutAt(did: string): number;
  getSecret(key: string): KvSecretRow | undefined;
  listPushDevices(did: string): PushDeviceRow[];

  getGroup(did: string): GroupRow | undefined;
  allGroups(): Iterable<GroupRow>;
  getRole(groupDid: string, roleId: string): RoleRow | undefined;
  listRoles(groupDid: string): RoleRow[];
  getMembership(groupDid: string, memberDid: string): MembershipRow | undefined;
  listMembers(groupDid: string): MembershipRow[];
  listMembershipsOf(memberDid: string): MembershipRow[];
  getInvite(groupDid: string, memberDid: string): GroupInviteRow | undefined;
  getJoinRequest(groupDid: string, memberDid: string): JoinRequestRow | undefined;
  listJoinRequests(groupDid: string): JoinRequestRow[];

  getChannel(channelId: string): ChannelRow | undefined;
  listChannels(groupDid: string): ChannelRow[];

  getEvent(uri: string): EventRow | undefined;
  getEventByShareToken(token: string): EventRow | undefined;
  listEvents(groupDid: string): EventRow[];
  getRsvp(eventUri: string, attendeeDid: string): RsvpRow | undefined;
  listRsvps(eventUri: string): RsvpRow[];
  getTicket(eventUri: string, attendeeDid: string): TicketRow | undefined;

  getMedia(id: string): MediaRow | undefined;
  /** Every upload in one scope (`group` and its DID, say). Walks the whole table: for removing a group, not for a request path. */
  listMediaIn(scopeKind: string, scopeId: string): MediaRow[];

  getChatMember(chatId: string, memberDid: string): ChatMemberRow | undefined;
  listChatMembers(chatId: string): ChatMemberRow[];
  /** A person's notification setting for one group, chat or event, if they changed it from the defaults. */
  getNotifySetting(did: string, scope: NotifyScope, target: string): NotifySettingRow | undefined;

  // Point queries on the tables the API does not cache.
  getPost(uri: string): Promise<PostRow | undefined>;
  getComment(uri: string): Promise<CommentRow | undefined>;
  getChannelMessage(uri: string): Promise<ChannelMessageRow | undefined>;

  // Everything indexed for one group or channel, in one read. For the reconciler, which compares
  // the index with a space as a whole; routes use the point queries above.
  listPosts(groupDid: string): Promise<PostRow[]>;
  listComments(groupDid: string): Promise<CommentRow[]>;
  listChannelMessages(channelId: string): Promise<ChannelMessageRow[]>;
  /** Every post one person has written, in any group. For their profile; callers filter by group. */
  listPostsBy(authorDid: string): Promise<PostRow[]>;
}

export interface ServiceIndexWrites {
  putUser(row: UserRow): Promise<void>;
  putUserPrivate(row: UserPrivateRow): Promise<void>;

  putSession(row: AppSessionRow): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  /** Signs a person out everywhere. */
  deleteSessionsOf(did: string): Promise<void>;
  /**
   * Cuts a person off from the database, for signing out everywhere: their open connections stop
   * being them for good, and their realtime tokens from before stop connecting. `notBefore` is
   * the moment, in milliseconds; what the database settled on is `signedOutAt` afterwards (it
   * moves a moment on if an earlier sign-out already had that one).
   */
  revokeIdentity(did: string, notBefore: number): Promise<void>;
  putSecret(row: KvSecretRow): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  putPushDevice(row: PushDeviceRow): Promise<void>;
  deletePushDevice(id: string): Promise<void>;

  putGroup(row: GroupInput): Promise<void>;
  /** Removes the group and everything indexed under it. */
  deleteGroup(did: string): Promise<void>;
  putRole(row: RoleInput): Promise<void>;
  deleteRole(groupDid: string, roleId: string): Promise<void>;
  /** Inserts or updates. Clears any invite or join request of the same person, and keeps `memberCount`. */
  putMembership(row: MembershipInput): Promise<void>;
  /** Also drops the member's RSVP tickets and read markers in the group. */
  deleteMembership(groupDid: string, memberDid: string): Promise<void>;
  putInvite(row: GroupInviteInput): Promise<void>;
  deleteInvite(groupDid: string, memberDid: string): Promise<void>;
  putJoinRequest(row: JoinRequestInput): Promise<void>;
  deleteJoinRequest(groupDid: string, memberDid: string): Promise<void>;

  /**
   * Inserts with the group's next `seq`, or updates in place keeping `seq`, `commentCount` and the
   * poll's votes. A poll whose options change loses its votes.
   */
  putPost(row: PostInput): Promise<void>;
  /**
   * Sets, changes or (with `option` null) removes one person's vote in a post's poll and recounts
   * `pollTally`. Fails when the post has no poll, the option does not exist, or `at` is not before
   * the poll's `endsAt`.
   */
  setPollVote(postUri: string, voterDid: string, option: number | null, at: number): Promise<void>;
  /** Deletes the post, its comments and its poll's votes. */
  deletePost(uri: string): Promise<void>;
  /** Inserts (raising the post's `commentCount`) or updates in place. */
  putComment(row: CommentRow): Promise<void>;
  /** Deletes the comment and every reply under it. */
  deleteComment(uri: string): Promise<void>;
  /** Hides or restores a post, comment or channel message, whichever table holds `uri`. */
  setHidden(uri: string, hidden: boolean): Promise<void>;

  putChannel(row: ChannelInput): Promise<void>;
  /** Deletes the channel, its messages and its read markers. */
  deleteChannel(channelId: string): Promise<void>;
  /** Inserts with the channel's next `seq`, or updates in place. */
  putChannelMessage(row: ChannelMessageInput): Promise<void>;
  deleteChannelMessage(uri: string): Promise<void>;

  putEvent(row: EventInput): Promise<void>;
  /** Deletes the event, its RSVPs and its tickets. */
  deleteEvent(uri: string): Promise<void>;
  /** Sets an RSVP, issues or removes the ticket, and keeps the event's `goingCount`. */
  setRsvp(input: RsvpInput): Promise<void>;
  deleteRsvp(eventUri: string, attendeeDid: string): Promise<void>;
  /** Marks a `going` attendee checked in. Fails if they hold no ticket. A repeat keeps the first time. */
  checkIn(eventUri: string, attendeeDid: string, byDid: string, at: number): Promise<void>;
  undoCheckIn(eventUri: string, attendeeDid: string): Promise<void>;

  putMedia(row: MediaRow): Promise<void>;
  deleteMedia(id: string): Promise<void>;

  /**
   * Adds notifications. Skips any whose recipient is the actor, and applies each recipient's
   * notification settings (`notifyLevelFor`): `off` is not stored, `app` is stored but not pushed.
   */
  notify(items: NotificationInput[]): Promise<void>;
  /** Stores a person's notification setting (JSON from `notifySettingsJson`), or deletes it when `settings` is empty. */
  setNotifySetting(did: string, scope: NotifyScope, target: string, settings: string, at: number): Promise<void>;
}

export interface ServiceIndexEvents {
  /** Fires once for each notification inserted after `ready()`. Used to send push notifications. */
  onNotification(listener: (row: NotificationRow) => void): () => void;
  /** Fires once for each chat message inserted after `ready()`. The row holds only ciphertext. */
  onChatMessage(listener: (row: ChatMessageRow) => void): () => void;
}

export interface ServiceIndex extends ServiceIndexReads, ServiceIndexWrites, ServiceIndexEvents {
  /** Resolves once connected and the cached tables have loaded. Reconnects by itself afterwards. */
  ready(): Promise<void>;
  /** Whether the connection is up. Health checks report it. */
  isConnected(): boolean;
  /**
   * Runs `step` at a moment when no write is on its way: every write sent before it has been
   * committed and the reads show it. A write is sent the moment it is called and shows in the
   * reads only once it resolves, so without this a caller can read a row, find it unchanged, and
   * write over a change that was already sent. `step` runs synchronously, so nothing is written
   * between what it reads and the writes it sends. Resolves with what `step` returns, awaited.
   */
  whenSettled<T>(step: () => T | Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** What `connectServiceIndex` needs. */
export interface ServiceIndexOptions {
  /** `ws://` or `wss://` URL of the SpacetimeDB server. */
  uri: string;
  database: string;
  /** Mints a JWT for the service identity. Called on every connect, so an expired token is never reused. */
  token: () => Promise<string> | string;
  /** Called with connection errors and reducer failures the caller did not await. */
  onError?: (error: unknown) => void;
}
