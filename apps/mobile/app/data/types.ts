/**
 * What each screen shows, as typed view models built from `@dogpark/stdb` rows and
 * `@dogpark/shared` API types. Screens receive these through `Readable<Loadable<…>>` stores and never
 * know where the data comes from (`@dogpark/client-core`, adapted in `data/live`).
 */

import type { Readable } from 'svelte/store';
import type { ChatMessageView, ChatSummary, LocationPermission, PollView, ShareLocationResult } from '@dogpark/client-core';
import type {
  CheckInResult,
  EncryptedMediaRef,
  Embed,
  EventLocation,
  Facet,
  GroupSummary,
  MediaRef,
  ModSubject,
  ProfilePost,
  Power,
  RsvpStatus,
  UserSummary,
  ViewerGroupStatus,
  GroupArea,
  LastLocation,
  LatLng,
  Visibility,
  JoinPolicy,
  FlairColor,
  ResolvedMention,
  NotifyScope,
  NotifySettingsByScope,
} from '@dogpark/shared';
import type {
  ChannelMessageRow,
  ChannelRow,
  CommentRow,
  EventRow,
  GroupInviteRow,
  GroupRow,
  JoinRequestRow,
  MembershipRow,
  NotificationRow,
  PostRow,
  RoleRow,
  RsvpRow,
  TicketRow,
  UserRow,
} from '@dogpark/stdb';

/** Every screen's data is in one of these states. */
export type Loadable<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; value: T };

export type Source<T> = Readable<Loadable<T>>;

/** Who is signed in, and how far along they are. */
export type SessionState =
  | { status: 'starting' }
  /** `error` is why the last sign-in failed, written for the person (the API's message). */
  | { status: 'signedOut'; error: string | null }
  /** Signed in, but the name (or the offers to share a location and set up encrypted chat) are still to come. */
  | { status: 'onboarding'; me: UserRow; needsProfile: boolean }
  | { status: 'signedIn'; me: UserRow };

/**
 * Encrypted chat on this device: still reading the key from secure storage, not set up for the
 * account, set up but this device does not hold the key (with or without a passphrase backup to
 * restore it from), or ready.
 */
export type E2eeState = { status: 'loading' } | { status: 'needsSetup' } | { status: 'locked'; hasBackup: boolean } | { status: 'ready' };
export type PushPermission = 'granted' | 'denied' | 'undetermined' | 'unavailable';
export type ThemePreference = 'system' | 'light' | 'dark';

/** A post as it is shown in a feed: the row plus everything needed to draw it. */
export interface PostItem {
  post: PostRow;
  author: UserRow;
  group: GroupRow;
  /** The author's roles in the group that carry a flair, in display order. */
  flairs: RoleRow[];
  facets: Facet[];
  media: MediaRef[];
  embed: Embed | null;
  /** Null unless the post is a poll; its question is the post's text. */
  poll: PollView | null;
}

export interface CommentItem {
  comment: CommentRow;
  author: UserRow;
  flairs: RoleRow[];
  facets: Facet[];
  media: MediaRef[];
  children: CommentItem[];
}

export interface EventItem {
  event: EventRow;
  group: GroupRow;
  location: EventLocation | null;
  myRsvp: RsvpRow | null;
}

export interface ChannelItem {
  channel: ChannelRow;
  group: GroupRow;
  unread: number;
}

/** A list that can grow: `more` loads the next page into it. */
export interface Pager {
  hasMore: boolean;
  loadingMore: boolean;
  more: () => void;
}

export interface HomeData {
  me: UserRow;
  posts: PostItem[];
  postPager: Pager;
  upcoming: EventItem[];
  chats: ChatSummary[];
  channels: ChannelItem[];
  pendingInvites: number;
}

export interface InviteItem {
  invite: GroupInviteRow;
  group: GroupRow;
  invitedBy: UserRow;
}

export interface GroupsData {
  mine: GroupRow[];
  invites: InviteItem[];
  pendingRequests: { request: JoinRequestRow; group: GroupRow }[];
}

export interface GroupViewer {
  status: ViewerGroupStatus;
  roles: string[];
  powers: Power[];
  /** Whether the viewer may post, comment and send channel messages here and, if not, why. */
  posting: Posting;
  /** Role IDs the viewer may give to or take from members. */
  assignableRoles: string[];
}

/**
 * Whether the viewer may write in a group (posts, comments, channel messages) and, if not, why:
 * not a member, never shared a location, or last seen outside the group's area.
 */
export interface Posting {
  allowed: boolean;
  reason: 'notMember' | 'noLocation' | 'outsideArea' | null;
  message: string | null;
}

/** Where map tiles come from: the API's tile proxy, as an absolute template carrying the media token. */
export interface MapConfig {
  /** `https://…/map/tiles/{z}/{x}/{y}.png?t=…` */
  tileUrl: string;
  /** Must be shown on every map. */
  attribution: string;
  maxZoom: number;
}

export interface MemberItem {
  membership: MembershipRow;
  user: UserRow;
  roles: RoleRow[];
}

export interface GroupData {
  group: GroupRow;
  viewer: GroupViewer;
  /** Who may write here, by last location. Null: every member. */
  area: GroupArea | null;
  map: MapConfig | null;
  posts: PostItem[];
  postPager: Pager;
  events: EventItem[];
  channels: ChannelItem[];
  members: MemberItem[];
  roles: RoleRow[];
}

export interface GroupAdminData {
  group: GroupRow;
  viewer: GroupViewer;
  area: GroupArea | null;
  map: MapConfig | null;
  /** The admin's own last location, where the area picker starts when the group has no area. */
  myLocation: LatLng | null;
  roles: RoleRow[];
  members: MemberItem[];
  joinRequests: { request: JoinRequestRow; user: UserRow }[];
  invites: { invite: GroupInviteRow; user: UserRow }[];
  modQueue: ModSubject[];
}

export interface PostData {
  item: PostItem;
  comments: CommentItem[];
  viewer: { isMember: boolean; canModerate: boolean; did: string; posting: Posting };
}

export interface ChannelData {
  channel: ChannelRow;
  group: GroupRow;
  messages: ChannelMessageRow[];
  people: Record<string, UserRow>;
  flairs: Record<string, RoleRow[]>;
  lastReadSeq: number;
  pager: Pager;
  viewer: { did: string; canModerate: boolean; isMember: boolean; posting: Posting };
}

export interface EventsData {
  upcoming: EventItem[];
  past: EventItem[];
}

export interface Attendee {
  rsvp: RsvpRow;
  user: UserRow;
}

export interface EventData {
  item: EventItem;
  /** Null when the guest list is hidden from the viewer. */
  attendees: Attendee[] | null;
  ticket: TicketRow | null;
  hosts: UserRow[];
  viewer: { did: string; name: string; isMember: boolean; isAdmin: boolean };
}

export interface EventAdminData {
  item: EventItem;
  attendees: Attendee[];
}

export interface ChatsData {
  e2ee: E2eeState;
  /** Decrypted titles and previews (client-core's chat engine). */
  chats: ChatSummary[];
}

export interface ChatData {
  e2ee: E2eeState;
  chat: ChatSummary;
  /** Oldest first. Bodies are `message`, `deleted`, `pending` or `undecryptable`. */
  messages: ChatMessageView[];
  pager: Pager;
  myDid: string;
}

/** My safety number with one person (a DM's other person, or any member of a group chat): both keys, as digit groups to compare. */
export interface SafetyData {
  other: { did: string; name: string; publicKey: string };
  groups: string[];
  /** The other person's key differs from the one this device first saw. */
  keyChanged: boolean;
}

export interface NotificationItem {
  notification: NotificationRow;
  actor: UserRow | null;
  group: GroupRow | null;
}

export interface NotificationsData {
  items: NotificationItem[];
  pager: Pager;
}

export interface SettingsData {
  me: UserRow;
  /** The last location this person shared; never shown to anyone else. */
  location: LastLocation | null;
  /** Whether Dog Park may read the phone's location, as the system says now. */
  locationAccess: LocationPermission;
  push: PushPermission;
  e2ee: E2eeState;
  theme: ThemePreference;
  appVersion: string;
}

/** A group the person is in, with whether its area lets them post there now. */
export interface ComposeTarget {
  group: GroupRow;
  posting: Posting;
}

/** One of someone's posts as their profile lists it: the post and the public group it is in. */
export interface ProfilePostItem {
  post: ProfilePost;
  group: GroupRow;
}

/** Someone's public profile (`GET /api/users/:did/profile`). */
export interface PersonData {
  user: UserRow;
  /** Their public groups, largest first. */
  groups: GroupRow[];
  /** Upcoming events they are going to, soonest first, only from groups the viewer is in too. */
  events: EventItem[];
  /** Their newest posts in those groups. */
  posts: ProfilePostItem[];
  /** Whether the viewer is in any of `groups`; without one no events can show, which the screen says. */
  sharesGroup: boolean;
  isMe: boolean;
  /** False when they have not set up encrypted chat, so no chat can be started with them. */
  canMessage: boolean;
}

export interface SharedEventData {
  item: EventItem;
  viewer: { isGroupMember: boolean; rsvp: RsvpStatus | null };
}

/** Where a screen's data comes from. One method per screen; `data/index.ts` picks the implementation. */
export interface DataSource {
  session: Readable<SessionState>;
  home(): Source<HomeData>;
  groups(): Source<GroupsData>;
  group(did: string): Source<GroupData>;
  groupAdmin(did: string): Source<GroupAdminData>;
  post(uri: string): Source<PostData>;
  channel(id: string): Source<ChannelData>;
  events(): Source<EventsData>;
  event(uri: string): Source<EventData>;
  eventAdmin(uri: string): Source<EventAdminData>;
  sharedEvent(token: string): Source<SharedEventData>;
  chats(): Source<ChatsData>;
  chat(id: string): Source<ChatData>;
  notifications(): Source<NotificationsData>;
  settings(): Source<SettingsData>;
  composeTargets(): Source<ComposeTarget[]>;
  person(did: string): Source<PersonData>;
  safetyNumber(chatId: string): Source<SafetyData>;
  /** The safety number with one person, for members of a group chat. */
  safetyNumberWith(did: string): Source<SafetyData>;
  /** My notification settings for one group, chat or event, defaults filled in. */
  notifySettings<S extends NotifyScope>(scope: S, target: string): Source<NotifySettingsByScope[S]>;
  /** Unread counts for the tab bar. `notifications` counts only the loaded window. */
  badges: Readable<{ notifications: number; chats: number }>;
}

/** A file the person picked, ready to upload. */
export interface PickedFile {
  name: string;
  mime: string;
  size: number;
  bytes: Uint8Array;
  /** A local path the image view can show while the upload runs. */
  previewPath?: string;
}

export interface UploadProgress {
  /** 0 to 1. */
  fraction: number;
  /** True while the server compresses a file over the attachment limit. */
  compressing: boolean;
}

export type CheckInOutcome =
  | { kind: 'checkedIn'; result: CheckInResult }
  | { kind: 'already'; result: CheckInResult }
  | { kind: 'invalid'; message: string };

export interface GroupDraft {
  name: string;
  address: string;
  description: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  listed: boolean;
  avatar: PickedFile | null;
  banner: PickedFile | null;
}

export interface RoleDraft {
  roleId?: string;
  name: string;
  color: FlairColor;
  emoji: string;
  powers: Power[];
  canAssign: string[];
}

export interface EventDraft {
  name: string;
  description: string;
  startsAt: number;
  endsAt: number;
  timezone: string;
  location: EventLocation | null;
  showAttendees: boolean;
  shareable: boolean;
  requiresApproval: boolean;
  capacity: number;
  banner: PickedFile | null;
}

export interface ContentDraft {
  text: string;
  mentions: ResolvedMention[];
  mediaIds: string[];
  embed: Embed | null;
}

/** What screens can ask for. Each rejects with an Error whose message is written for the person. */
export interface Actions {
  signInWithHandle(handle: string): Promise<void>;
  createAccount(): Promise<void>;
  /** Finishes a sign-in whose `dogpark://auth?…` redirect arrived after the app was restarted. */
  completeSignIn(url: string): Promise<void>;
  /** Debug builds against an API with `DEV_AUTH=1` only: signs in as a made-up account. */
  signInDev(handle: string): Promise<void>;
  /** `location` is optional: someone can share it later, when a group asks for it. */
  completeOnboarding(input: { displayName: string; location?: LatLng }): Promise<void>;
  /** `onProgress` gets 0 to 1 while scrypt derives the key (seconds on a phone). */
  setUpEncryption(passphrase: string, onProgress?: (fraction: number) => void): Promise<void>;
  unlockEncryption(passphrase: string, onProgress?: (fraction: number) => void): Promise<void>;
  /** Starts over with a new key, for someone who lost the passphrase. Old chats stay unreadable. */
  resetEncryption(passphrase: string, onProgress?: (fraction: number) => void): Promise<void>;
  /** Finishes onboarding without encrypted chat; it can be set up later from Settings or Chats. */
  skipEncryptionSetup(): Promise<void>;
  /** `forgetChatKey` also removes the encrypted-chat key from this phone (the passphrase brings it back). */
  signOut(options?: { forgetChatKey?: boolean }): Promise<void>;
  /** Signs out every device, this one included. Throws with the API's message if it did not happen. */
  signOutEverywhere(options?: { forgetChatKey?: boolean }): Promise<void>;

  searchGroups(query: string): Promise<GroupSummary[]>;
  searchUsers(query: string, groupDid?: string): Promise<UserSummary[]>;
  /** Everyone on Dog Park by handle or name, for finding someone's profile. */
  searchPeople(query: string): Promise<UserSummary[]>;
  checkGroupAddress(address: string): Promise<{ available: boolean; handle: string }>;
  createGroup(draft: GroupDraft): Promise<string>;
  joinGroup(did: string, message?: string): Promise<'admitted' | 'pending'>;
  /** Leaves a group, or withdraws a join request that is still waiting. */
  leaveGroup(did: string): Promise<void>;
  respondToInvite(groupDid: string, accept: boolean): Promise<void>;
  /** `area: null` lets every member write again. */
  updateGroup(did: string, patch: Partial<GroupDraft> & { area?: GroupArea | null }): Promise<void>;
  saveRole(groupDid: string, role: RoleDraft): Promise<void>;
  deleteRole(groupDid: string, roleId: string): Promise<void>;
  setMemberRoles(groupDid: string, memberDid: string, roles: string[]): Promise<void>;
  removeMember(groupDid: string, memberDid: string): Promise<void>;
  decideJoinRequest(groupDid: string, memberDid: string, approve: boolean): Promise<void>;
  invite(groupDid: string, did: string, message?: string): Promise<void>;
  cancelInvite(groupDid: string, did: string): Promise<void>;
  hide(uri: string, hidden: boolean): Promise<void>;
  resolveReport(groupDid: string, subject: string): Promise<void>;
  report(groupDid: string, subject: string, reason: string, text?: string): Promise<void>;

  uploadMedia(file: PickedFile, scope: { kind: 'group' | 'chat' | 'profile'; id: string }, onProgress: (p: UploadProgress) => void): Promise<MediaRef>;
  previewLink(url: string): Promise<Embed | null>;
  /** With `poll`, a poll whose question is the draft's text; it runs 24 hours. */
  createPost(groupDid: string, draft: ContentDraft, poll?: { options: string[] }): Promise<string>;
  /** Votes for an option of a post's poll, changes the vote, or with null takes it back. */
  vote(postUri: string, option: number | null): Promise<void>;
  createComment(postUri: string, parentUri: string | null, draft: ContentDraft): Promise<string>;
  sendChannelMessage(channelId: string, draft: ContentDraft, replyTo: string | null): Promise<void>;
  markChannelRead(channelId: string, seq: number): Promise<void>;
  createChannel(groupDid: string, name: string, description: string): Promise<string>;

  saveEvent(groupDid: string, uri: string | null, draft: EventDraft): Promise<string>;
  cancelEvent(uri: string): Promise<void>;
  rsvp(target: { eventUri?: string; shareToken?: string }, status: Exclude<RsvpStatus, 'requested'>): Promise<RsvpStatus>;
  decideRsvp(eventUri: string, attendeeDid: string, accept: boolean): Promise<void>;
  shareLink(eventUri: string): Promise<string>;
  /** With `eventUri`, a ticket for another event is refused rather than checked in there. */
  checkIn(code: string, eventUri?: string): Promise<CheckInOutcome>;
  undoCheckIn(eventUri: string, attendeeDid: string): Promise<void>;

  /** People search for a new chat. `canMessage` is whether they have an encryption key (public `user` table). */
  searchChatPeople(query: string): Promise<(UserSummary & { canMessage: boolean })[]>;
  createChat(kind: 'dm' | 'group', memberDids: string[], title: string): Promise<string>;
  sendChatMessage(chatId: string, draft: ContentDraft, replyTo: number | null): Promise<void>;
  /** Encrypts each file on the device (shrinking large photos first) and sends them in one message. */
  sendChatFiles(chatId: string, files: PickedFile[], text: string, replyTo: number | null): Promise<void>;
  retryChatMessage(clientId: string): Promise<void>;
  discardChatMessage(clientId: string): void;
  deleteChatMessage(chatId: string, seq: number): Promise<void>;
  /** Downloads and decrypts an attachment and shows it: photos in the app, other files in the app that opens them. */
  openChatAttachment(ref: EncryptedMediaRef): Promise<void>;
  /** The decrypted thumbnail of a chat photo, as a file in the app's cache; null when it was sent without one. */
  chatThumbnail(ref: EncryptedMediaRef): Promise<string | null>;
  markChatRead(chatId: string, seq: number): Promise<void>;
  addChatMembers(chatId: string, dids: string[]): Promise<void>;
  removeChatMember(chatId: string, did: string): Promise<void>;
  leaveChat(chatId: string): Promise<void>;
  renameChat(chatId: string, title: string): Promise<void>;
  setChatMuted(chatId: string, muted: boolean): Promise<void>;
  /** Mutes a chat for this many milliseconds from now, until it is turned back on (`forever`), or not at all (null). */
  muteChat(chatId: string, mute: number | 'forever' | null): Promise<void>;
  /**
   * Saves a group's, chat's or event's notification settings. Screens send every key, so two quick
   * changes in a row cannot undo each other while the first is still on its way back.
   */
  setNotifySettings<S extends NotifyScope>(scope: S, target: string, settings: NotifySettingsByScope[S]): Promise<void>;
  /** Trusts a person's new chat key after the safety numbers were compared. */
  acceptChatKey(did: string, publicKey: string): Promise<void>;
  /** Opens a post's, comment's or message's attachment: photos in the app, other files outside it. */
  openMedia(ref: MediaRef): Promise<void>;

  markNotificationsRead(upToId: bigint): Promise<void>;
  /** A group's DID from its handle (push links name groups by handle), or null if not found. */
  resolveGroup(handle: string): Promise<string | null>;
  updateProfile(input: { displayName?: string; bio?: string; avatar?: PickedFile | null }): Promise<void>;
  /** Asks the phone where it is (the system may ask the person first) and records it as the last location. */
  shareLocation(): Promise<ShareLocationResult>;
  /** Where the phone is, without recording it (onboarding sends it with the name), or why not. */
  locateDevice(): Promise<LatLng | 'denied' | 'unavailable'>;
  /** Forgets the last location; groups with an area then treat the person as outside it. */
  forgetLocation(): Promise<void>;
  /** Opens Dog Park's page in the phone's settings, where location can be turned back on. */
  openAppSettings(): void;
  setTheme(theme: ThemePreference): Promise<void>;
  requestPush(): Promise<PushPermission>;
  /** Sends this device's push token to `POST /api/push/devices`. */
  registerPushDevice(token: string, platform: 'ios' | 'android'): Promise<void>;
}

/** The pages of a group's admin area. */
export type AdminPage = 'settings' | 'roles' | 'members' | 'requests' | 'invites' | 'moderation';
