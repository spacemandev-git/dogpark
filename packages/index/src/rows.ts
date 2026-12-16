/**
 * The rows of the index, as every consumer reads them. THIS FILE IS THE SCHEMA CONTRACT: the
 * Postgres implementation of the index and of the realtime views hands out exactly these shapes,
 * and the UI takes them as prop types.
 *
 * Conventions:
 * - Table names are snake_case; fields are camelCase.
 * - Times are milliseconds since the epoch (`number`). 0 means "never" or "unset".
 * - Sequence numbers and counters are non-negative integers that fit in 32 bits (`number`). Only
 *   `notification.id` is a 64-bit integer (`bigint`).
 * - A field documented as JSON is a `string` holding JSON.
 * - Absent text is the empty string, never null.
 * - Composite primary keys join their parts with `#` (`compositeId` in `@dogpark/shared`).
 * - Every table is private unless marked PUBLIC. Clients read through the views in `contract.ts`.
 */

/** PUBLIC. One row per person who has used the social space. */
export interface UserRow {
  did: string;
  handle: string;
  displayName: string;
  avatarUrl: string;
  bio: string;
  /** X25519 public key for encrypted chat, base64url. Empty until set up. */
  e2eePublicKey: string;
  createdAt: number;
  updatedAt: number;
}

export interface UserPrivateRow {
  did: string;
  onboarded: boolean;
  /** JSON `KeyBackup`, or empty. */
  keyBackup: string;
  /** JSON `LastLocation` (rounded to about 100 m), or empty until the person shares it. */
  location: string;
}

export interface PushDeviceRow {
  /** SHA-256 of the token, hex. */
  id: string;
  did: string;
  /** `web` (Web Push is the only kind). */
  platform: string;
  token: string;
  /**
   * The community whose app registered it (its push subscription belongs to that host's service
   * worker); empty for the platform's own site.
   */
  communityId: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface GroupRow {
  did: string;
  handle: string;
  name: string;
  description: string;
  avatarUrl: string;
  bannerUrl: string;
  /** `public` or `private`. */
  visibility: string;
  /** `open`, `approval` or `invite`. */
  joinPolicy: string;
  listed: boolean;
  memberCount: number;
  /** Sequence number of the newest post. Maintained by the index. */
  postSeq: number;
  createdAt: number;
  updatedAt: number;
  /** JSON `GroupArea`: who may write here, by last location. Empty for no area. */
  area: string;
  /**
   * For a community's home group: who may start a group in the community, `managers` (those who
   * run it) or empty for any member. Empty for every other group.
   */
  createGroups: string;
}

export interface RoleRow {
  /** `<groupDid>#<roleId>`. */
  id: string;
  groupDid: string;
  roleId: string;
  name: string;
  description: string;
  /** A `FlairColor`, or empty for no flair. */
  color: string;
  emoji: string;
  /** JSON Power[]. */
  powers: string;
  /** JSON string[] of the raw atproto permission strings. */
  permissions: string;
  /** JSON string[] of role IDs, or `["*"]`. */
  canAssign: string;
  isDefault: boolean;
  isBot: boolean;
  /** Display order, lowest first. */
  position: number;
}

export interface MembershipRow {
  /** `<groupDid>#<memberDid>`. */
  id: string;
  groupDid: string;
  memberDid: string;
  /** JSON string[] of role IDs. */
  roles: string;
  joinedAt: number;
  confirmed: boolean;
}

export interface GroupInviteRow {
  /** `<groupDid>#<memberDid>`. */
  id: string;
  groupDid: string;
  memberDid: string;
  invitedBy: string;
  message: string;
  createdAt: number;
  expiresAt: number;
}

export interface JoinRequestRow {
  /** `<groupDid>#<memberDid>`. */
  id: string;
  groupDid: string;
  memberDid: string;
  message: string;
  createdAt: number;
}

export interface PostRow {
  /** Space record URI. */
  uri: string;
  groupDid: string;
  /** Per-group sequence number, assigned by the index on insert. Indexed with `groupDid`. */
  seq: number;
  authorDid: string;
  text: string;
  /** JSON Facet[]. */
  facets: string;
  /** JSON MediaRef[]. */
  media: string;
  /** JSON Embed, or empty. */
  embed: string;
  createdAt: number;
  editedAt: number;
  commentCount: number;
  hidden: boolean;
  /** JSON `Poll` (options and `endsAt`), or empty when the post is not a poll. */
  poll: string;
  /** JSON number[]: votes per option. Maintained by the index from `poll_vote`. Empty without a poll. */
  pollTally: string;
}

export interface CommentRow {
  uri: string;
  postUri: string;
  /** URI of the parent comment. Empty for a top-level comment. */
  parentUri: string;
  groupDid: string;
  authorDid: string;
  text: string;
  facets: string;
  media: string;
  embed: string;
  /** 0 for a top-level comment. */
  depth: number;
  createdAt: number;
  editedAt: number;
  hidden: boolean;
}

export interface ChannelRow {
  /** The channel's space URI: `at:space/<groupDid>/space.dogpark.channel/<skey>`. */
  id: string;
  groupDid: string;
  name: string;
  description: string;
  /** JSON string[] of role IDs that may read and write. Empty array: every member. */
  readRoles: string;
  /** Sequence number of the newest message. Maintained by the index. */
  messageSeq: number;
  lastMessageAt: number;
  createdAt: number;
}

export interface ChannelMessageRow {
  uri: string;
  channelId: string;
  /** Per-channel sequence number, assigned by the index on insert. Indexed with `channelId`. */
  seq: number;
  groupDid: string;
  authorDid: string;
  text: string;
  facets: string;
  media: string;
  embed: string;
  replyTo: string;
  createdAt: number;
  editedAt: number;
  hidden: boolean;
}

export interface ChannelReadRow {
  /** `<channelId>#<memberDid>`. */
  id: string;
  memberDid: string;
  channelId: string;
  lastReadSeq: number;
}

export interface EventRow {
  uri: string;
  groupDid: string;
  name: string;
  description: string;
  bannerUrl: string;
  startsAt: number;
  /** 0 when the event has no end time. */
  endsAt: number;
  timezone: string;
  /** JSON EventLocation, or empty. */
  location: string;
  showAttendees: boolean;
  shareable: boolean;
  requiresApproval: boolean;
  /** 0 for no limit. */
  capacity: number;
  /** JSON string[] of DIDs. */
  hosts: string;
  /** Unguessable token of the share link. Unique. Never sent to non-members through a view. */
  shareToken: string;
  createdBy: string;
  goingCount: number;
  createdAt: number;
  updatedAt: number;
  cancelled: boolean;
}

export interface RsvpRow {
  /** `<eventUri>#<attendeeDid>`. */
  id: string;
  eventUri: string;
  attendeeDid: string;
  /** `going`, `interested`, `declined` or `requested`. */
  status: string;
  /** True for someone outside the group who came through the share link. */
  isGuest: boolean;
  updatedAt: number;
  /** 0 until checked in. */
  checkedInAt: number;
  checkedInBy: string;
}

/**
 * One person's vote in a post's poll. App-private: not an atproto record, and not rebuilt from
 * one. Who voted for what is never handed to anyone but the voter; others see `post.pollTally`.
 */
export interface PollVoteRow {
  /** `<postUri>#<voterDid>`. */
  id: string;
  postUri: string;
  groupDid: string;
  voterDid: string;
  /** Index into the poll's options. */
  option: number;
  votedAt: number;
}

export interface TicketRow {
  /** `<eventUri>#<attendeeDid>`. */
  id: string;
  eventUri: string;
  attendeeDid: string;
  /** The text of the QR code. Signed by the API; only its owner reads it. */
  code: string;
  issuedAt: number;
}

export interface MediaRow {
  id: string;
  ownerDid: string;
  /** `group`, `chat` or `profile`. */
  scopeKind: string;
  /** A group DID or chat ID. Empty for `profile`. */
  scopeId: string;
  /** `image`, `video`, `audio` or `file`. */
  kind: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  durationMs: number;
  name: string;
  /** `processing`, `ready` or `failed`. */
  status: string;
  error: string;
  encrypted: boolean;
  storageKey: string;
  thumbKey: string;
  sha256: string;
  compressed: boolean;
  createdAt: number;
  /** What the uploader says the media shows, for people who cannot see it. Empty if they gave none. */
  alt: string;
}

export interface NotificationRow {
  /** Auto-incremented `u64`. */
  id: bigint;
  recipientDid: string;
  /** A `NotificationKind`. */
  kind: string;
  actorDid: string;
  groupDid: string;
  /** What to open: a space record URI, a channel ID, a chat ID or an event URI. */
  subjectUri: string;
  /** Short plain text. Never holds encrypted chat content. */
  preview: string;
  createdAt: number;
  /** 0 until read. */
  readAt: number;
  /** For a notification about a comment: the post it belongs to. Empty for the rest. */
  postUri: string;
}

/**
 * A person's notification settings for one group, chat or event. App-private. Absent means the
 * defaults (`NOTIFY_DEFAULTS` in `@dogpark/shared`); a row equal to them is deleted.
 */
export interface NotifySettingRow {
  /** `<did>#<scope>#<target>` (`notifySettingId`). */
  id: string;
  did: string;
  /** A `NotifyScope`: `group`, `chat` or `event`. */
  scope: string;
  /** The group DID, chat ID or event URI. */
  target: string;
  /** JSON of the scope's settings (`notifySettingsJson`); read with `readNotifySettings`. */
  settings: string;
  updatedAt: number;
}

export interface ChatRow {
  /** Random UUID chosen by the creating client. */
  id: string;
  /** `dm` or `group`. */
  kind: string;
  /** Encrypted with the chat key of `titleEpoch`: base64url of nonce followed by ciphertext. Empty for a DM. */
  title: string;
  createdBy: string;
  createdAt: number;
  /** Current epoch. Starts at 1 and rises by one whenever the membership or the key changes. */
  keyEpoch: number;
  /** Sequence number of the newest message. Maintained by the index. */
  messageSeq: number;
  lastMessageAt: number;
  /**
   * The newest epoch that has a key. Equal to `keyEpoch`, except after someone has left: they
   * supply no key, so the chat waits at a new epoch until a remaining member does. 0 (a row from
   * before this column) reads as `keyEpoch`.
   */
  keyedEpoch: number;
  /**
   * The epoch whose key `title` is encrypted with. 0 or absent reads as `keyedEpoch`. Only an
   * owner or admin sets the title; when an ordinary member supplies a new key (after someone
   * left), the title stays as it was, under the key it was written with.
   */
  titleEpoch?: number;
}

/** Enforces one DM per pair of people. */
export interface DmIndexRow {
  /** The two DIDs, sorted and joined with `#`. */
  pairKey: string;
  chatId: string;
}

export interface ChatMemberRow {
  /** `<chatId>#<memberDid>`. */
  id: string;
  chatId: string;
  memberDid: string;
  /** `owner`, `admin` or `member`. */
  role: string;
  addedBy: string;
  joinedAt: number;
  /** `chat.messageSeq` when they joined. They read only messages after it. */
  joinedSeq: number;
  lastReadSeq: number;
  muted: boolean;
}

export interface ChatKeyRow {
  /** `<chatId>#<epoch>#<recipientDid>`. */
  id: string;
  chatId: string;
  recipientDid: string;
  epoch: number;
  /**
   * The epoch's chat key sealed to the recipient's public key and authenticated by `wrappedBy`'s
   * identity key (`@dogpark/crypto` wrap.ts), base64url.
   */
  wrappedKey: string;
  wrappedBy: string;
}

export interface ChatMessageRow {
  /** `<chatId>#<seq>`. */
  id: string;
  chatId: string;
  /** Per-chat sequence number, assigned by the index. Indexed with `chatId`. */
  seq: number;
  senderDid: string;
  epoch: number;
  /** base64url. */
  nonce: string;
  /**
   * base64url XChaCha20-Poly1305 ciphertext of a padded, versioned frame holding the canonical JSON
   * `ChatPayload` (`@dogpark/crypto` message.ts). Empty once deleted.
   */
  ciphertext: string;
  createdAt: number;
  deleted: boolean;
}

/** A group that was deleted, kept so the admins of its community can see what went and why. */
export interface GroupDeletionRow {
  groupDid: string;
  name: string;
  /** The community it belonged to, or empty. */
  communityId: string;
  deletedBy: string;
  /** `groupAdmin` or `communityAdmin`: which right it was deleted under. */
  right: string;
  reason: string;
  deletedAt: number;
}

/**
 * What the reconciler last saw of a space, or when it last read a whole group. Kept so a restart
 * does not read every group again. Nothing live watches these.
 */
export interface SyncMarkRow {
  /** A space URI, or a group DID for the group's last full read. */
  key: string;
  groupDid: string;
  /** The space's revision, taken just before the read that finished. Empty for a group. */
  rev: string;
  /** When that read began. */
  at: number;
}
