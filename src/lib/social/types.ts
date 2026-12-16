/**
 * View models: what screens receive beyond the raw rows. Rows come from `@dogpark/index` and API
 * shapes from `@dogpark/shared`; these types only add what a screen cannot get from one row, such
 * as decrypted chat content or an upload in progress. The data seam builds them.
 */

import type { ChatPayload, LastLocation, MediaKind, MeResponse, Power, RsvpStatus, UserSummary, ViewerGroupStatus } from '@dogpark/shared';
import type { ChannelRow, ChatMemberRow, ChatRow, GroupRow, MembershipRow, PostRow, RoleRow, UserRow } from '@dogpark/index';

/**
 * A post as the screens take it: the index's row, plus my vote in its poll (from `my_poll_votes`,
 * which the row does not carry). Omitted or null means I have not voted.
 */
export type PostItem = PostRow & { myVote?: number | null };

/** Public profiles by DID. Missing entries render as "Someone" until they load. */
export type People = ReadonlyMap<string, UserRow>;

/** Where a list is in its life. */
export type LoadStatus = 'loading' | 'ready' | 'error';

/** Where map tiles come from (the API's proxy) and the credit every map must show. */
export type MapConfig = MeResponse['map'];

/** The signed-in person: their public row, their private last location, and how to draw maps. */
export interface Viewer {
  user: UserRow;
  /** Null until they share it. Never shown to anyone else, and never as coordinates. */
  location: LastLocation | null;
  map: MapConfig;
}

/** Why someone may not write in a group: not a member, never shared a location, or outside its area. */
export type PostingReason = 'notMember' | 'noLocation' | 'outsideArea';

/** Whether the viewer may write in a group (posts, comments, channel messages), and why not. */
export interface Posting {
  allowed: boolean;
  reason: PostingReason | null;
  message: string | null;
}

/** A group seen by the viewer, with what they may do in it. */
export interface GroupView {
  group: GroupRow;
  roles: RoleRow[];
  status: ViewerGroupStatus;
  /** The viewer's role IDs, when a member. */
  roleIds: string[];
  powers: Power[];
  /**
   * Whether the viewer may write here (posts, comments, channel messages), and why not.
   * Absent in fixtures, where screens work it out with `postingFor` from the group's area and the
   * viewer's last location.
   */
  posting?: Posting;
}

/** A group member with their membership (for flairs and role editing). */
export interface MemberView {
  user: UserRow;
  membership: MembershipRow;
}

/** A file being attached in a composer. */
export interface Upload {
  localId: string;
  name: string;
  kind: MediaKind;
  size: number;
  status: 'uploading' | 'compressing' | 'ready' | 'failed';
  /** 0 to 1 while uploading. */
  progress: number;
  error?: string;
  /** An object URL for a local image preview. */
  previewUrl?: string;
  /** Set once uploaded: the media ID the composer sends. */
  mediaId?: string;
}

/**
 * What a screen's send callback answers: false when sending failed and the draft must stay, so the
 * person can try again (the composer shows why). Fixtures answer nothing, which counts as sent.
 */
export type SendResult = Promise<boolean> | boolean | void;

/** What a composer hands back on send. Facets are built from the text with `buildFacets`. */
export interface ComposerSubmit {
  text: string;
  mentions: { handle: string; did: string }[];
  mediaIds: string[];
  replyTo?: string;
  /** Set when a new group post is a poll: its options as typed; the text is the question. */
  poll?: { options: string[] };
}

export interface ChannelPreview {
  channel: ChannelRow;
  group: GroupRow;
  unread: number;
}

/** A chat as the list shows it, after the client decrypted its title and newest message. */
export interface ChatPreview {
  chat: ChatRow;
  /** Decrypted group title, or the other person's name for a DM. */
  title: string;
  /** Everyone in the chat except the viewer. */
  others: UserRow[];
  lastMessage: { senderDid: string; text: string; createdAt: number } | null;
  unread: number;
  muted: boolean;
  /**
   * People in the chat whose encryption key is not the one this device first saw for them, until
   * the viewer accepts the new key. Omitted means none.
   */
  changedKeys?: UserRow[];
  /** Why this device will not send here or give the chat a new key, when it refuses what it is shown. */
  keyProblem?: string | null;
  /** The chat's current key, made by someone this device cannot place, until the viewer accepts it. */
  unknownKey?: { epoch: number; from: UserRow } | null;
}

/** One decrypted chat message. `payload` is null when this device cannot decrypt it. */
export interface ChatMessageView {
  seq: number;
  senderDid: string;
  createdAt: number;
  deleted: boolean;
  payload: ChatPayload | null;
  /** True while sending, before the module assigned it a sequence number. */
  pending?: boolean;
  /** Stable list key; defaults to the sequence number. */
  key?: string;
  /**
   * Why `payload` is null: `locked` (this device has no key), `noKey` (sent before the viewer joined
   * the chat), `corrupt` (its key cannot be opened or trusted, or it does not decrypt), or `waiting`
   * (the key is still arriving).
   */
  unreadableReason?: 'locked' | 'noKey' | 'corrupt' | 'waiting';
  /** A message of mine that did not send: why, for the person, and its ID for retry or discard. */
  failed?: { clientId: string; error: string } | null;
  /** Attachment upload progress (0 to 1) while sending. */
  progress?: number | null;
}

export interface ChatMemberView {
  user: UserRow;
  member: ChatMemberRow;
}

/** Whether this device can read encrypted chats. */
export type ChatKeyState = 'ready' | 'locked' | 'notSetUp';

/** An RSVP with the attendee's profile, for attendee and check-in lists. */
export interface AttendeeView {
  user: UserRow;
  status: RsvpStatus;
  isGuest: boolean;
  checkedInAt: number;
}

export type { UserSummary };

/** Everything a composer needs from the data layer besides the text, passed as one object. */
export interface ComposerKit {
  uploads: Upload[];
  embed: import('@dogpark/shared').Embed | null;
  mentionResults: UserSummary[];
  submitting: boolean;
  error: string | null;
  onattach: (files: File[]) => void;
  onremoveupload: (localId: string) => void;
  onmentionquery: (query: string) => void;
  onlink: (url: string | null) => void;
  onremoveembed: () => void;
}
