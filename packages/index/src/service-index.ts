/**
 * How the API reads and writes the index. THIS FILE IS THE SERVICE CONTRACT.
 *
 * The webapp implements it over Postgres; the API's in-memory implementation
 * (`@dogpark/api/testing`, `createMemoryIndex`) backs the route tests and is the executable
 * spec. The API never touches the index's storage except through this interface, so route code can
 * be tested against any implementation of it.
 *
 * Reads are synchronous: they answer from a copy held in memory of the small tables the API needs
 * for authorization, loaded at start and updated when a write commits. That holds because one
 * process does every write. The three big tables (posts, comments, channel messages) are not held
 * in memory; their lookups are async point queries.
 *
 * Writes resolve when the transaction has committed and reject with an error message saying what
 * was refused (written for the person who caused it; the messages below are the contract). After a
 * write resolves, the read methods reflect it. Counters and sequence numbers are the index's own:
 * whatever a writer sends for them is ignored, and an update keeps them.
 */

import type {
  ChannelMessageRow,
  ChannelRow,
  ChatMemberRow,
  ChatMessageRow,
  CommentRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  JoinRequestRow,
  GroupDeletionRow,
  MediaRow,
  MembershipRow,
  NotificationRow,
  NotifySettingRow,
  PostRow,
  PushDeviceRow,
  RoleRow,
  RsvpRow,
  SyncMarkRow,
  TicketRow,
  UserPrivateRow,
  UserRow,
} from './rows.ts';
import type { NotifyScope } from '@dogpark/shared';

/** Columns the index maintains itself and a writer never supplies. */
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
/** What an author's edit of a post or comment changes: its body, and when. */
export type ContentChanges = Partial<Pick<PostRow, 'text' | 'facets' | 'media' | 'embed' | 'editedAt'>>;

export interface RsvpInput {
  eventUri: string;
  attendeeDid: string;
  status: string;
  isGuest: boolean;
  updatedAt: number;
  /**
   * The ticket to issue. Required when `status` is `going` and the attendee holds no ticket yet;
   * the index keeps an existing ticket's code (and their check-in). Any other status removes the
   * attendee's ticket and clears their check-in.
   */
  ticketCode: string;
}

/**
 * A page of a group's member list. Every member list is in one order: those who hold `admin` or a
 * role with `manageGroup`, then holders of a role with any other power, then holders of another
 * role that is not the default, then everyone else; within each, by name (the display name, or
 * the handle without one, lowercased, compared as strings are in JavaScript), then by DID.
 * Holders of a bot role are never listed. A member whose user row has not arrived sorts by the
 * empty name.
 */
export interface MemberPageQuery {
  /** Only members whose display name or handle contains this, in any case. Empty: everyone. */
  query?: string;
  /** Continues after this member: the `next` of the page before. */
  after?: string;
  /** At most this many, from 1 to `VIEW_LIMIT_MAX`. */
  limit: number;
}

export interface MemberPage {
  members: MembershipRow[];
  /** The member to continue after, or null at the end. */
  next: string | null;
}

/** People search over the members of some groups (a community's), best matches first. */
export interface PeopleQuery {
  /** Lowercased, without a leading `@`. Must not be empty. */
  query: string;
  limit: number;
  /** Skips this many of the best matches, to read past ones a caller filtered out. */
  offset?: number;
  /** Leaves out the members of this group (for inviting people to it). */
  notMemberOf?: string;
}

export interface ServiceIndexReads {
  getUser(did: string): UserRow | undefined;
  getUserByHandle(handle: string): UserRow | undefined;
  getUserPrivate(did: string): UserPrivateRow | undefined;
  /** Every user. For search over a small directory; callers must not hold the result. */
  allUsers(): Iterable<UserRow>;

  listPushDevices(did: string): PushDeviceRow[];

  getGroup(did: string): GroupRow | undefined;
  allGroups(): Iterable<GroupRow>;
  getRole(groupDid: string, roleId: string): RoleRow | undefined;
  listRoles(groupDid: string): RoleRow[];
  getMembership(groupDid: string, memberDid: string): MembershipRow | undefined;
  /**
   * Every member of a group, bot included. Walks the whole group: for what must reach everyone (a
   * notification to every member, the reconciler's comparison), never for an answer to a request.
   */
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
  /** Every upload of one person, wherever it went. */
  listMediaOf(ownerDid: string): MediaRow[];

  getChatMember(chatId: string, memberDid: string): ChatMemberRow | undefined;
  listChatMembers(chatId: string): ChatMemberRow[];
  /** A person's notification setting for one group, chat or event, if they changed it from the defaults. */
  getNotifySetting(did: string, scope: NotifyScope, target: string): NotifySettingRow | undefined;

  // Member lists, read a page at a time (see `MemberPageQuery` for the order).
  /** One page of a group's member list. Null when `after` is not a member of the group (any more). */
  pageMembers(groupDid: string, page: MemberPageQuery): Promise<MemberPage | null>;
  /** Members of a group holding any of `roleIds`, in member-list order, at most `limit`. */
  listRoleHolders(groupDid: string, roleIds: readonly string[], limit: number): Promise<MembershipRow[]>;
  /**
   * DIDs of people with a user row who are members (not by a bot role) of any of `groupDids` and
   * whose handle or display name matches, best first: the handle itself (100), a handle starting
   * with it (60), a name starting with it (50), a word of the name starting with it (40), either
   * containing it (20); ties by DID. Null `groupDids`: everyone with a user row.
   */
  searchPeople(groupDids: readonly string[] | null, query: PeopleQuery): Promise<string[]>;
  /** Everyone's setting for one group, chat or event, of those who changed it from the defaults, by DID. */
  listNotifySettingsOn(scope: NotifyScope, target: string): NotifySettingRow[];

  /** What the reconciler last saw (`SyncMarkRow`), every row. */
  listSyncMarks(): Promise<SyncMarkRow[]>;

  // Point queries on the tables the API does not cache.
  getPost(uri: string): Promise<PostRow | undefined>;
  getComment(uri: string): Promise<CommentRow | undefined>;
  getChannelMessage(uri: string): Promise<ChannelMessageRow | undefined>;
  /**
   * The post, comment or channel message of `authorDid` in `groupDid` that carries upload `mediaId`
   * (its `media` column names `"id":"<mediaId>"`), posts first, then comments, then messages. For who
   * may read the file: a hidden carrier, or a channel's roles, close it too.
   */
  findMediaCarrier(groupDid: string, authorDid: string, mediaId: string): Promise<MediaCarrier | undefined>;

  // Everything indexed for one group or channel, in one read. For the reconciler, which compares
  // the index with a space as a whole; routes use the point queries above.
  listPosts(groupDid: string): Promise<PostRow[]>;
  listComments(groupDid: string): Promise<CommentRow[]>;
  listChannelMessages(channelId: string): Promise<ChannelMessageRow[]>;
  /** Every post one person has written, in any group. For their profile; callers filter by group. */
  listPostsBy(authorDid: string): Promise<PostRow[]>;
  /** The newest `limit` group deletions in one community, newest first. */
  listGroupDeletions(communityId: string, limit: number): Promise<GroupDeletionRow[]>;
}

/** Which content carries an upload (`findMediaCarrier`). */
export interface MediaCarrier {
  kind: 'post' | 'comment' | 'channel_message';
  uri: string;
}

export interface ServiceIndexWrites {
  putUser(row: UserRow): Promise<void>;
  putUserPrivate(row: UserPrivateRow): Promise<void>;
  /**
   * Removes what is kept about a person themselves: their profile's copy and public key, their
   * private row (chat key backup, location), notification settings, notifications and push devices.
   * What they did with others stays: memberships, posts, RSVPs, chats.
   */
  deleteUser(did: string): Promise<void>;

  putPushDevice(row: PushDeviceRow): Promise<void>;
  deletePushDevice(id: string): Promise<void>;

  /** Inserts (counting memberships that arrived first) or updates keeping `memberCount` and `postSeq`. */
  putGroup(row: GroupInput): Promise<void>;
  /**
   * Writes only the columns in `changes` of a group the index still holds; a group that is gone
   * stays gone. For a request that changes some settings: a row read before a network call is never
   * written back whole, so a change made meanwhile (made private, say) is not undone.
   */
  updateGroup(did: string, changes: Partial<Omit<GroupInput, 'did'>>): Promise<void>;
  /** Removes the group and everything indexed under it. */
  deleteGroup(did: string): Promise<void>;
  putRole(row: RoleInput): Promise<void>;
  deleteRole(groupDid: string, roleId: string): Promise<void>;
  /** Inserts or updates. Clears any invite or join request of the same person, and keeps `memberCount`. */
  putMembership(row: MembershipInput): Promise<void>;
  /**
   * Writes only the columns in `changes` of a membership that still exists, and keeps `memberCount`.
   * Never brings back a membership removed meanwhile (`putMembership` is for joining).
   */
  updateMembership(groupDid: string, memberDid: string, changes: Partial<Pick<MembershipInput, 'roles' | 'confirmed'>>): Promise<void>;
  /**
   * Also removes the member's RSVPs (with their tickets) to the group's events, except those made
   * as a guest through a share link, recounting each event's `goingCount`, and their read markers
   * in the group's channels. Poll votes stay.
   */
  deleteMembership(groupDid: string, memberDid: string): Promise<void>;
  putInvite(row: GroupInviteInput): Promise<void>;
  deleteInvite(groupDid: string, memberDid: string): Promise<void>;
  putJoinRequest(row: JoinRequestInput): Promise<void>;
  deleteJoinRequest(groupDid: string, memberDid: string): Promise<void>;

  /**
   * Inserts with the group's next `seq` (counting comments that arrived first), or updates in place
   * keeping `seq`, `commentCount` and the poll's votes. A poll whose options change loses its votes.
   * Refused: "Unknown group." for a group the index does not hold, "A post cannot move to another
   * group." for an update naming another group.
   */
  putPost(row: PostInput): Promise<void>;
  /**
   * Writes only the columns in `changes` of a post the index still holds; a post deleted meanwhile
   * stays deleted. For an author's edit: it never writes `hidden` (only `setHidden` and the
   * reconciler do), so a moderator's hide made while the edit was on its way stands.
   */
  updatePost(uri: string, changes: ContentChanges): Promise<void>;
  /**
   * Sets, changes or (with `option` null) removes one person's vote in a post's poll and recounts
   * `pollTally`. Refused, in this order: "That post has no poll." (no such post, or no poll on it),
   * "This post has been hidden by the moderators.", "This poll has closed." (`at` or the index's
   * clock at or past `endsAt`), "That poll has no such option." (also for a negative option).
   */
  setPollVote(postUri: string, voterDid: string, option: number | null, at: number): Promise<void>;
  /** Deletes the post, its comments and its poll's votes. */
  deletePost(uri: string): Promise<void>;
  /** Inserts (raising the post's `commentCount`) or updates in place. */
  putComment(row: CommentRow): Promise<void>;
  /** As `updatePost`, for a comment. */
  updateComment(uri: string, changes: ContentChanges): Promise<void>;
  /** Deletes the comment and every reply under it. */
  deleteComment(uri: string): Promise<void>;
  /** Hides or restores a post, comment or channel message, whichever table holds `uri`. Refused for anything else: "Nothing with that URI is indexed." */
  setHidden(uri: string, hidden: boolean): Promise<void>;

  /** Inserts, or updates keeping `messageSeq` and `lastMessageAt`. */
  putChannel(row: ChannelInput): Promise<void>;
  /**
   * Writes only the columns in `changes` of a channel the index still holds; a channel deleted
   * meanwhile stays deleted. A rename on its way never undoes another admin's `readRoles`.
   */
  updateChannel(id: string, changes: Partial<Pick<ChannelInput, 'name' | 'description' | 'readRoles'>>): Promise<void>;
  /** Deletes the channel, its messages and its read markers. */
  deleteChannel(channelId: string): Promise<void>;
  /**
   * Inserts with the channel's next `seq` and the channel's group (moving `lastMessageAt` up, never
   * back), or updates in place keeping `seq`. Refused: "Unknown channel.", and "A message cannot
   * move to another channel." for an update naming another channel.
   */
  putChannelMessage(row: ChannelMessageInput): Promise<void>;
  deleteChannelMessage(uri: string): Promise<void>;

  /** Inserts or updates keeping `goingCount`. Refused when another event has the same non-empty share token: "That share token is already in use." */
  putEvent(row: EventInput): Promise<void>;
  /**
   * Writes only the columns in `changes` of an event the index still holds, keeping `goingCount`;
   * an edit on its way never un-cancels an event. Refused as `putEvent` is for a share token in use.
   */
  updateEvent(uri: string, changes: Partial<Omit<EventInput, 'uri' | 'groupDid'>>): Promise<void>;
  /** Deletes the event, its RSVPs and its tickets. */
  deleteEvent(uri: string): Promise<void>;
  /**
   * Sets an RSVP, issues (dated by the index's clock) or removes the ticket, and keeps the event's
   * `goingCount`. Refused: "Unknown RSVP status.", "Unknown event.", "This event is full." (going,
   * not going already, and the event's `capacity` reached by others, counted under the event's lock),
   * "A ticket code is required for going."
   */
  setRsvp(input: RsvpInput): Promise<void>;
  deleteRsvp(eventUri: string, attendeeDid: string): Promise<void>;
  /** Marks a `going` attendee checked in. A repeat keeps the first time. Refused without a ticket: "This person has no ticket for the event." */
  checkIn(eventUri: string, attendeeDid: string, byDid: string, at: number): Promise<void>;
  undoCheckIn(eventUri: string, attendeeDid: string): Promise<void>;

  putMedia(row: MediaRow): Promise<void>;
  /** Keeps a record of a group deletion. Nothing reads it live; it outlives the group. */
  recordGroupDeletion(row: GroupDeletionRow): Promise<void>;
  deleteMedia(id: string): Promise<void>;

  /**
   * Adds notifications. Skips any whose recipient is the actor, and applies each recipient's
   * notification settings (`notifyLevelFor`): `off` is not stored, `app` is stored but not pushed.
   * A person keeps their newest 500.
   */
  notify(items: NotificationInput[]): Promise<void>;
  /** Stores a person's notification setting (JSON from `notifySettingsJson`), or deletes it when `settings` is empty. */
  setNotifySetting(did: string, scope: NotifyScope, target: string, settings: string, at: number): Promise<void>;

  /** Stores what the reconciler saw, replacing rows with the same keys. */
  putSyncMarks(rows: readonly SyncMarkRow[]): Promise<void>;
  /** Forgets every mark of one group. */
  deleteSyncMarks(groupDid: string): Promise<void>;
}

export interface ServiceIndexEvents {
  /**
   * Fires once for each notification stored after `ready()` that its recipient wants pushed, after
   * its write commits (never for one that rolled back). Used to send push notifications. A listener
   * that throws affects neither the write nor the other listeners.
   */
  onNotification(listener: (row: NotificationRow) => void): () => void;
  /** Fires once for each chat message inserted after `ready()`. The row holds only ciphertext. */
  onChatMessage(listener: (row: ChatMessageRow) => void): () => void;
}

export interface ServiceIndex extends ServiceIndexReads, ServiceIndexWrites, ServiceIndexEvents {
  /** Resolves once the store is reachable and the tables held in memory have loaded. */
  ready(): Promise<void>;
  /** Whether the store is reachable. Health checks report it. */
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
