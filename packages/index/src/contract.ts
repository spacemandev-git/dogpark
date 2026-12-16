/**
 * What clients may read and do live. THIS FILE IS THE CLIENT CONTRACT.
 *
 * The webapp's Postgres realtime hub implements every view and client reducer named here with
 * exactly these names, arguments and row types, and delivers them over the transport in
 * `client.ts`. `@dogpark/client` is the only code that subscribes to or calls them; its
 * in-memory fake (`testing/fake-realtime.ts`) is the executable spec for what each view returns to
 * whom. "View" and "client reducer" are names kept from the contract's first implementation: a
 * view is a live query, a client reducer an action the signed-in person calls directly.
 *
 * In every view, "me" is the DID of the signed-in person the stream was opened for. A stream with
 * no signed-in person reads nothing. A view answers an empty set, never an error, when the caller
 * may not read what it asks for, so nothing leaks through errors.
 *
 * "Member" means a `membership` row for (group, me). A group is "readable" by me when I am a member
 * or its `visibility` is `public`. Hidden rows (`hidden: true`) are returned only to their author and
 * to holders of the `moderate` power. A role holds a power when its `powers` JSON lists it.
 */

import type {
  ChannelMessageRow,
  ChannelReadRow,
  ChannelRow,
  ChatKeyRow,
  ChatMemberRow,
  ChatMessageRow,
  ChatRow,
  CommentRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  JoinRequestRow,
  MembershipRow,
  NotificationRow,
  NotifySettingRow,
  PollVoteRow,
  PostRow,
  RoleRow,
  RsvpRow,
  TicketRow,
  UserPrivateRow,
} from './rows.ts';

/** Each view: its name, its positional arguments, and the row type it returns. At most `VIEW_LIMIT_MAX` rows where a view takes a `limit`. */
export interface Views {
  /** My private row: last location, onboarding state, key backup. */
  my_profile: { args: []; row: UserPrivateRow };
  my_memberships: { args: []; row: MembershipRow };
  /** The groups I am a member of. */
  my_groups: { args: []; row: GroupRow };
  /** Invites waiting for me. */
  my_invites: { args: []; row: GroupInviteRow };
  /** My own requests to join that are still waiting. */
  my_join_requests: { args: []; row: JoinRequestRow };
  /** One group, if it is readable by me or `listed`. A non-member of a private group gets the row, nothing else. */
  group_by_did: { args: [groupDid: string]; row: GroupRow };
  /** Roles of a readable group. */
  group_roles: { args: [groupDid: string]; row: RoleRow };
  /**
   * The first `limit` memberships of a readable group in member-list order (`MemberPageQuery` in
   * service-index.ts: those who run it, other power holders, holders of other roles, everyone
   * else, each by name; bot role holders never), and my own membership wherever it falls. The rest
   * of a large group is read a page at a time through `GET /api/groups/:did/members`.
   */
  group_members: { args: [groupDid: string, limit: number]; row: MembershipRow };
  /** Waiting join requests of a group, for holders of `manageMembers`. */
  group_join_requests: { args: [groupDid: string]; row: JoinRequestRow };
  /** Invites a group has sent, for holders of `manageMembers`. */
  group_invites: { args: [groupDid: string]; row: GroupInviteRow };

  /** The newest `perGroup` posts of each group I am a member of. The home feed merges them by `createdAt`. */
  home_posts: { args: [perGroup: number]; row: PostRow };
  /** The newest `limit` posts of a readable group. */
  group_posts: { args: [groupDid: string, limit: number]; row: PostRow };
  /** One post, for a permalink, if its group is readable. */
  post_by_uri: { args: [postUri: string]; row: PostRow };
  /** Every comment of a post whose group is readable, the whole thread. */
  post_comments: { args: [postUri: string]; row: CommentRow };
  /** My votes in polls of groups I can read, newest first, at most 500. */
  my_poll_votes: { args: []; row: PollVoteRow };

  /** Channels of my groups that my roles may read. */
  my_channels: { args: []; row: ChannelRow };
  /** The newest `limit` messages of a channel I may read. */
  channel_messages: { args: [channelId: string, limit: number]; row: ChannelMessageRow };
  my_channel_reads: { args: []; row: ChannelReadRow };

  /**
   * Events of my groups, and events I RSVP'd to as a guest. `shareToken` is blanked unless I am a
   * member of the event's group.
   */
  my_events: { args: []; row: EventRow };
  /**
   * RSVPs of an event. Event admins (its `hosts`, and holders of `manageEvents`) get all of them.
   * Other members, and guests who RSVP'd, get the `going` and `interested` ones when the event has
   * `showAttendees`. Everyone always gets their own.
   */
  event_rsvps: { args: [eventUri: string]; row: RsvpRow };
  my_rsvps: { args: []; row: RsvpRow };
  /** My tickets: the QR code text for each event I am going to. */
  my_tickets: { args: []; row: TicketRow };

  /**
   * My newest `limit` notifications, of those about something I may still read: the access
   * `NOTIFICATION_ACCESS` in `@dogpark/shared` names for each kind. Removed from a group, or from a
   * channel's roles, I no longer see what I was told of it.
   */
  my_notifications: { args: [limit: number]; row: NotificationRow };
  /** My notification settings for groups, chats and events. Set through `PUT /api/notify-settings`. */
  my_notify_settings: { args: []; row: NotifySettingRow };

  my_chats: { args: []; row: ChatRow };
  /** Every member row of every chat I am in. */
  my_chat_members: { args: []; row: ChatMemberRow };
  /** Chat keys sealed to me, for every epoch I was a member in. */
  my_chat_keys: { args: []; row: ChatKeyRow };
  /** The newest `limit` messages of a chat I am in, never older than my `joinedSeq`. */
  chat_messages: { args: [chatId: string, limit: number]; row: ChatMessageRow };
}

export type ViewName = keyof Views;
export type ViewArgs<V extends ViewName> = Views[V]['args'];
export type ViewRow<V extends ViewName> = Views[V]['row'];

/** A member to add to a chat, with the chat key of the new epoch sealed to their public key. */
export interface WrappedKeyInput {
  did: string;
  wrappedKey: string;
}

/**
 * Reducers a signed-in person calls directly. Each acts as "me" and fails (with a readable
 * message) when the caller may not do it. All arguments are positional objects.
 *
 * Key rotation: every change of a chat's membership moves it to epoch `keyEpoch + 1`. The client
 * making the change generates the new chat key and seals it to every member who remains (itself
 * included), so `keys` must name exactly the membership after the change. The hub refuses a
 * `newEpoch` that is not `keyEpoch + 1`, which makes concurrent changes fail cleanly instead of
 * forking the key.
 *
 * Someone leaving supplies no key: `leave_chat` moves the chat to an epoch that has none
 * (`keyedEpoch` stays behind), in which nothing can be sent, and a member who remains supplies
 * the next with `rekey_chat`.
 *
 * My public key and key backup are not set here but through the API (`PUT /api/me/e2ee`).
 */
export interface ClientReducers {
  /** Marks my notifications with `id <= upToId` read. */
  mark_notifications_read: { upToId: bigint };
  mark_channel_read: { channelId: string; seq: number };

  /**
   * Starts a chat at epoch 1. `keys` names every member, me included. A `dm` has exactly two members,
   * an empty title, and the one ID its members give (`dmChatId` in `@dogpark/crypto`, starting
   * `dm-`), so a pair has one and the call fails if it exists. A group's ID is any other. One
   * person may start 30 chats and name 500 people in an hour.
   */
  create_chat: { chatId: string; kind: string; title: string; keys: WrappedKeyInput[] };
  /** Sends ciphertext under the chat's current epoch. `clientId` de-duplicates a retried send. */
  send_chat_message: { chatId: string; epoch: number; nonce: string; ciphertext: string; clientId: string };
  /** Blanks one of my own messages. */
  delete_chat_message: { chatId: string; seq: number };
  /** Group chats only, by an owner or admin. `title` is re-encrypted under the new epoch. */
  add_chat_members: { chatId: string; newEpoch: number; title: string; keys: WrappedKeyInput[] };
  /** Group chats only. An owner or admin removes anyone but the owner, and never themselves. */
  remove_chat_member: { chatId: string; memberDid: string; newEpoch: number; title: string; keys: WrappedKeyInput[] };
  /** Leaves a group chat, leaving it without a key until someone who remains calls `rekey_chat`. */
  leave_chat: { chatId: string };
  /**
   * A new key for the same people, by any member of any chat: for a chat someone left, or to
   * re-seal a chat for a member who replaced their own key. From an owner or admin, `title` is
   * re-encrypted under it; from anyone else it is ignored, and the title stays as it was under the
   * key it was written with (`ChatRow.titleEpoch`).
   */
  rekey_chat: { chatId: string; newEpoch: number; title: string; keys: WrappedKeyInput[] };
  /** Renames a group chat, by an owner or admin. `title` is encrypted under the current epoch. */
  rename_chat: { chatId: string; title: string };
  set_chat_member_role: { chatId: string; memberDid: string; role: string };
  mark_chat_read: { chatId: string; seq: number };
  set_chat_muted: { chatId: string; muted: boolean };
}

export type ClientReducerName = keyof ClientReducers;
