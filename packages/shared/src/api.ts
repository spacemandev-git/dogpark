/**
 * The HTTP contract between the social API (`@dogpark/api`) and its clients
 * (`@dogpark/client`).
 *
 * Clients READ almost everything from realtime subscriptions, so most responses here are small:
 * a write answers with the URI or ID it made, and the data itself arrives through the subscription.
 * Routes are keyed `"<METHOD> <path>"`. A `:name` path segment is a path parameter; space record
 * URIs contain slashes, so they always travel in the query or the body, never in the path.
 *
 * Every error is `{ error, message }` with a 4xx or 5xx status. `error` is one of `ApiErrorCode`.
 */

import type {
  JoinPolicy,
  MediaKind,
  MediaStatus,
  PushPlatform,
  ReportReason,
  RsvpStatus,
  Visibility,
} from './constants.ts';
import type { Power } from './powers.ts';
import type { Embed, EventLocation, FlairColor, KeyBackup } from './records.ts';
import type { Facet } from './richtext.ts';
import type { NotifyScope } from './notify-settings.ts';
import type { GroupArea, LastLocation, LatLng } from './area.ts';

export const API_ERROR_CODES = [
  'InvalidRequest',
  'AuthRequired',
  'Forbidden',
  'NotFound',
  'Conflict',
  'NotOnboarded',
  /** Signed in, but this member's sign-in predates the social permissions: sign in once more to grant them. */
  'SocialConsentNeeded',
  /** Signed in, but this member's account server refused the social permissions. */
  'SocialUnsupported',
  /** The member's account server does not implement atproto spaces (`com.atproto.space.*`). */
  'SpacesUnsupported',
  'OutsideArea',
  'PayloadTooLarge',
  'UnsupportedMedia',
  'RateLimited',
  'UpstreamFailure',
  'InternalError',
  /**
   * The community has as many of something (members, groups, storage) as its plan allows, so this
   * new one cannot be made. Nothing that exists is affected. `details.limit` says which.
   */
  'LimitReached',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorBody {
  error: ApiErrorCode;
  message: string;
  /** Machine-readable detail for a few codes: `LimitReached` carries `limit`. */
  details?: ApiErrorDetails;
}

/** Which limit was met, and how far: for the screen of someone who runs the community. */
export interface LimitDetails {
  name: 'members' | 'groups' | 'storageBytes' | 'uploadBytes' | 'customDomains';
  limit: number;
  used: number;
}

export interface ApiErrorDetails {
  limit?: LimitDetails;
}

export interface Ok {
  ok: true;
}

// ----- People -----------------------------------------------------------------------------------

export interface UserSummary {
  did: string;
  handle: string;
  displayName: string;
  avatarUrl: string;
}

export interface MeResponse extends UserSummary {
  bio: string;
  /**
   * Where this person last was, as their browser or phone reported it (rounded to about 100 m).
   * Groups with a posting area check it. Null until they share it. Never shown to anyone else.
   */
  location: LastLocation | null;
  /** False until the person has finished the social space's first-run step. The UI gates everything else on it. */
  onboarded: boolean;
  e2ee: {
    /** X25519 public key, base64url. Null until this person has set up encrypted chat. */
    publicKey: string | null;
    hasBackup: boolean;
  };
  /**
   * Map tiles, proxied by the API so that nobody else learns where people look. `tileUrl` is a
   * path on the API with `{z}`, `{x}` and `{y}` to fill in; like media, it needs the session cookie.
   * `attribution` must be shown on every map.
   */
  map: { tileUrl: string; attribution: string; maxZoom: number };
}

/**
 * Finishing the first-run step. A member's name, bio and picture are their Dog Park profile
 * (edited at `/profile` on the site), so nothing here names them.
 */
export interface OnboardingRequest {
  /** Optional: a person can share their location later, when a group asks for it. */
  location?: LatLng;
}

/** A post on someone's public profile: enough for a short card that links to the post. */
export interface ProfilePost {
  uri: string;
  groupDid: string;
  text: string;
  facets: Facet[];
  createdAt: number;
  editedAt: number;
  commentCount: number;
  /** How many attachments the post has. The card links to the post rather than showing them. */
  mediaCount: number;
}

/**
 * What anyone signed in may see of a person. Everything here comes from public groups only: those
 * whose posts anyone signed in can read and that appear in search (or that the viewer belongs to
 * as well, so it reveals nothing they could not see already). Private groups never show, nor
 * anything in them.
 */
export interface PublicProfile {
  user: UserSummary & { bio: string };
  /**
   * The path of their page in Dog Park's public member directory (`/members/<slug>`), only when
   * the directory lists them; null for anyone it does not (a member who keeps their profile
   * private, an organiser, someone who has only ever written in from another app).
   */
  memberPage: string | null;
  /** Those public groups, largest first. `posts` and `events` name their groups from this list. */
  groups: GroupSummary[];
  /**
   * Events not yet over that this person is going to, soonest first. A group's events and who is
   * going to them are for its members, so these come only from the listed groups the viewer belongs
   * to as well, and only from events that show their attendees list.
   */
  events: EventSummary[];
  /** Their newest posts in those groups, newest first, at most `PROFILE_POSTS`. Hidden posts are left out. */
  posts: ProfilePost[];
}

/** How many posts a profile shows. */
export const PROFILE_POSTS = 10;
/** How many upcoming events a profile shows. */
export const PROFILE_EVENTS = 20;

export interface SetE2eeKeyRequest {
  publicKey: string;
  keyBackup: KeyBackup;
}

// ----- Groups -----------------------------------------------------------------------------------

export interface GroupSummary {
  did: string;
  handle: string;
  name: string;
  description: string;
  avatarUrl: string;
  bannerUrl: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  listed: boolean;
  memberCount: number;
  /** The community the group belongs to, or null for one that belongs to none. */
  community: GroupCommunity | null;
}

/** Enough of a community to show where a group comes from. */
export interface GroupCommunity {
  id: string;
  name: string;
  /** `https://<primary host>`. */
  origin: string;
  /** `#rrggbb`. */
  accent: string;
}

export type ViewerGroupStatus = 'member' | 'pending' | 'invited' | 'none';

export interface GroupPreview {
  group: GroupSummary;
  viewer: {
    status: ViewerGroupStatus;
    roles: string[];
    powers: Power[];
    /**
     * How the group stands in the app of the community this request is for: `own` (one of its
     * groups), `added` (the viewer added it), or `outside` (neither: it can be added). `none` on
     * the platform's own site.
     */
    inCommunity: 'own' | 'added' | 'outside' | 'none';
    /** Whether the viewer may delete the group here: as its admin, or as an admin of its community in that community's app. */
    canDelete: boolean;
  };
  /** Whether it is the home group of its community (joining it is joining the community). */
  home: boolean;
}

/** A group of a community, as the people who run the community see it: nothing from inside it. */
export interface CommunityGroupInfo {
  did: string;
  handle: string;
  name: string;
  avatarUrl: string;
  visibility: Visibility;
  listed: boolean;
  memberCount: number;
  createdAt: number;
  /** Its first `COMMUNITY_GROUP_ADMINS` admins, by name. */
  admins: UserSummary[];
  home: boolean;
}

/** How many admins `CommunityGroupInfo` names per group. */
export const COMMUNITY_GROUP_ADMINS = 20;

/** One member, as a group's member list shows them. */
export interface GroupMemberInfo {
  user: UserSummary;
  /** The role IDs the membership lists. */
  roles: string[];
  joinedAt: number;
  confirmed: boolean;
}

/** One group deletion, kept for the community's admins. */
export interface GroupDeletionInfo {
  groupDid: string;
  name: string;
  by: UserSummary;
  /** Which right it was deleted under: the group's own admins, or the community's. */
  as: 'groupAdmin' | 'communityAdmin';
  reason: string;
  deletedAt: number;
}

/** What a community lets its members do with groups. */
export interface CommunityGroupSettings {
  /** Who may start a group in the community: any member, or only those who run it. */
  whoCreatesGroups: 'members' | 'managers';
}

export interface CreateGroupRequest {
  name: string;
  /** One DNS label; the group's handle becomes `<address><group handle domain>`. */
  address: string;
  description?: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  listed: boolean;
  avatarMediaId?: string;
  bannerMediaId?: string;
}

export interface UpdateGroupRequest {
  name?: string;
  description?: string;
  visibility?: Visibility;
  joinPolicy?: JoinPolicy;
  listed?: boolean;
  avatarMediaId?: string | null;
  bannerMediaId?: string | null;
  /** Who may write in the group, by last location. Null removes the area. */
  area?: GroupArea | null;
}

export interface JoinRequestInfo {
  member: UserSummary;
  message: string;
  createdAt: number;
}

export interface RoleInput {
  /** Omit to create a role; its ID is derived from `name`. */
  roleId?: string;
  name: string;
  description?: string;
  color: FlairColor;
  emoji?: string;
  powers: Power[];
  /** Role IDs holders of this role may assign and remove. */
  canAssign: string[];
}

// ----- Content ----------------------------------------------------------------------------------

export interface ContentInput {
  text: string;
  facets?: Facet[];
  /** IDs of ready uploads the caller owns, scoped to the same group. */
  mediaIds?: string[];
  embed?: Embed;
}

export interface CreatePostRequest extends ContentInput {
  groupDid: string;
  /**
   * Makes the post a poll: `text` is the question (required), `options` are 2 to 6 answers
   * (`checkPollOptions`). It runs `POLL_DURATION_MS` from now. Edits never change it.
   */
  poll?: { options: string[] };
}

export interface PollVoteRequest {
  /** The post with the poll. */
  uri: string;
  /** Index into the poll's options, or null to take my vote back. */
  option: number | null;
}

export interface CreateCommentRequest extends ContentInput {
  postUri: string;
  parentUri?: string;
}

export interface CreateChannelRequest {
  groupDid: string;
  name: string;
  description?: string;
  /** Role IDs that may read and write the channel. Empty or omitted: every member. */
  readRoles?: string[];
}

export interface CreateChannelMessageRequest extends ContentInput {
  channelId: string;
  replyTo?: string;
}

// ----- Events -----------------------------------------------------------------------------------

export interface EventInput {
  name: string;
  description?: string;
  bannerMediaId?: string | null;
  /** ISO 8601 instants. */
  startsAt: string;
  endsAt?: string | null;
  timezone: string;
  location?: EventLocation | null;
  showAttendees: boolean;
  shareable: boolean;
  requiresApproval?: boolean;
  capacity?: number | null;
  hosts?: string[];
}

export interface EventSummary {
  uri: string;
  groupDid: string;
  groupName: string;
  name: string;
  description: string;
  bannerUrl: string;
  startsAt: number;
  endsAt: number;
  timezone: string;
  location: EventLocation | null;
  showAttendees: boolean;
  requiresApproval: boolean;
  goingCount: number;
  cancelled: boolean;
}

export interface SharedEventPreview {
  /** `bannerUrl` here carries the share token, so it loads for someone outside the group or signed out. */
  event: EventSummary;
  /** Null for a visitor who is not signed in. */
  viewer: { isGroupMember: boolean; rsvp: RsvpStatus | null } | null;
}

export interface RsvpRequest {
  /** Name the event by URI (a member, or a guest who already RSVP'd) or by its share token (a guest). */
  eventUri?: string;
  shareToken?: string;
  status: Exclude<RsvpStatus, 'requested'>;
}

export interface RsvpResponse {
  status: RsvpStatus;
  /** The text of the attendee's QR code, present once they are going. Also arrives through `my_tickets`. */
  ticketCode: string | null;
}

export interface CheckInResult {
  attendee: UserSummary;
  eventUri: string;
  /** When they were first checked in, if this code had been used before. */
  alreadyCheckedInAt: number | null;
  checkedInAt: number;
}

// ----- Moderation -------------------------------------------------------------------------------

export interface ReportRequest {
  groupDid: string;
  /** A space record URI, or a member's DID. */
  subject: string;
  reason: ReportReason;
  text?: string;
}

export interface ModSubject {
  subject: string;
  status: 'open' | 'resolved';
  reportCount: number;
  author: UserSummary | null;
  /** A short plain-text excerpt of the reported record, when the index has it. */
  excerpt: string;
  hidden: boolean;
  updatedAt: number;
}

// ----- Media, embeds, push ----------------------------------------------------------------------

export type MediaScopeKind = 'group' | 'chat' | 'profile';

export interface MediaInfo {
  id: string;
  kind: MediaKind;
  mime: string;
  size: number;
  width: number;
  height: number;
  durationMs: number;
  name: string;
  status: MediaStatus;
  /** Why processing failed, for the person who uploaded it. */
  error: string;
  /** Absolute URLs. Empty until `status` is `ready`. */
  url: string;
  thumbUrl: string;
  /** True when compression brought the file under the attachment limit. */
  compressed: boolean;
}

export interface PushDeviceRequest {
  platform: PushPlatform;
  /** A serialized web `PushSubscription`. */
  token: string;
}

// ----- Route table ------------------------------------------------------------------------------

type Route<Res, Body = never, Query = never> = { res: Res; body: Body; query: Query };

export interface ApiRoutes {
  // Signing in and out is the site's own (`/login?returnTo=…`, `POST /logout`,
  // `POST /logout/everywhere`); the API has no routes for it. Every route below answers 401
  // `AuthRequired` to a signed-out visitor, and 403 `SocialConsentNeeded` or `SocialUnsupported`
  // to a member whose sign-in does not carry the social permissions.

  'GET /api/me': Route<MeResponse>;
  'POST /api/me/onboarding': Route<MeResponse, OnboardingRequest>;
  /** Records where I am now. Clients send it when the app opens and when I ask them to. */
  'PUT /api/me/location': Route<MeResponse, LatLng>;
  /** Forgets my location. Groups with an area then treat me as outside it. */
  'DELETE /api/me/location': Route<MeResponse>;
  'PUT /api/me/e2ee': Route<Ok, SetE2eeKeyRequest>;
  'GET /api/me/e2ee/backup': Route<{ keyBackup: KeyBackup | null }>;
  /**
   * People in this community (its home group's members), or in one group the caller can read
   * (`groupDid`), best matches first. `notMemberOf` leaves out a group's members, for inviting.
   */
  'GET /api/users/search': Route<{ users: UserSummary[] }, never, { q: string; groupDid?: string; notMemberOf?: string; limit?: number }>;
  /** Someone's public profile. `:did` may also be their handle, which is how a link to a profile names them. */
  'GET /api/users/:did/profile': Route<PublicProfile>;
  /**
   * Sets the caller's notification settings for one group, chat or event they belong to.
   * `settings` is a partial object over the scope's defaults (`parseNotifySettings`); settings
   * equal to the defaults remove the row. Clients read their settings from `my_notify_settings`.
   */
  'PUT /api/notify-settings': Route<Ok, { scope: NotifyScope; target: string; settings: Record<string, unknown> }>;

  'GET /api/groups/search': Route<{ groups: GroupSummary[] }, never, { q?: string; limit?: number }>;
  'GET /api/groups/check-address': Route<{ available: boolean; handle: string }, never, { address: string }>;
  'POST /api/groups': Route<{ group: GroupSummary }, CreateGroupRequest>;
  /** `:did` may also be the group's handle, which is how a link to a group names it. */
  'GET /api/groups/:did': Route<GroupPreview>;
  /**
   * A page of a readable group's member list, in its order: those who run it, other power
   * holders, holders of other roles, everyone else, each by name. `q` finds members by name or
   * handle. Pass the last `next` back as `after`. An unreadable group answers an empty list. 409
   * `Conflict` when `after` has left the group: continue after the member before it.
   */
  'GET /api/groups/:did/members': Route<{ members: GroupMemberInfo[]; next: string | null }, never, { q?: string; after?: string; limit?: number }>;
  /**
   * Finds a group by handle, link (`https://<host>/g/<handle>`) or a community's address, across
   * communities. Listed groups by any of these; unlisted ones by exact handle only.
   */
  'GET /api/groups/lookup': Route<{ group: GroupSummary | null }, never, { q: string }>;
  /** Groups from other communities the viewer added to this community's app. */
  'GET /api/community/added-groups': Route<{ groups: GroupSummary[] }>;
  /** Adds a group of another community to this community's app, for a member of it or one who may read it. */
  'POST /api/community/added-groups': Route<Ok, { groupDid: string }>;
  'DELETE /api/community/added-groups': Route<Ok, never, { groupDid: string }>;
  'GET /api/community/settings': Route<CommunityGroupSettings>;
  /**
   * Every group of this community, private and unlisted ones included, for those who run it.
   * Paged by name: pass the last `next` back as `after`.
   */
  'GET /api/community/groups': Route<{ groups: CommunityGroupInfo[]; next: string | null }, never, { after?: string; limit?: number }>;
  /** Groups deleted from this community, newest first, for those who run it. */
  'GET /api/community/deletions': Route<{ deletions: GroupDeletionInfo[] }>;
  /** For those who run the community (`manageGroup` in its home group). */
  'PUT /api/community/settings': Route<Ok, Partial<CommunityGroupSettings>>;
  'PATCH /api/groups/:did': Route<Ok, UpdateGroupRequest>;
  /**
   * Deletes the group, as its admin, or as an admin of the community it belongs to in that
   * community's app (`reason`, at most 200 characters, is then told to its members). Never a
   * community's home group.
   */
  'DELETE /api/groups/:did': Route<Ok, never, { reason?: string }>;
  'POST /api/groups/:did/join': Route<{ status: 'admitted' | 'pending' }, { message?: string }>;
  /** Leaves the group. For someone whose join request is still pending, withdraws the request. */
  'POST /api/groups/:did/leave': Route<Ok>;
  'GET /api/groups/:did/join-requests': Route<{ requests: JoinRequestInfo[] }>;
  'POST /api/groups/:did/join-requests/decide': Route<Ok, { memberDid: string; approve: boolean }>;
  'POST /api/groups/:did/invites': Route<Ok, { did: string; message?: string }>;
  'DELETE /api/groups/:did/invites': Route<Ok, never, { did: string }>;
  'POST /api/invites/respond': Route<{ status: 'admitted' | 'declined' }, { groupDid: string; accept: boolean }>;
  'PUT /api/groups/:did/members/roles': Route<Ok, { memberDid: string; roles: string[] }>;
  'DELETE /api/groups/:did/members': Route<Ok, never, { memberDid: string }>;
  'PUT /api/groups/:did/roles': Route<{ roleId: string }, RoleInput>;
  'DELETE /api/groups/:did/roles': Route<Ok, never, { roleId: string }>;

  'POST /api/posts': Route<{ uri: string }, CreatePostRequest>;
  /**
   * `poll`: the options the person was shown, for a post that is a poll. The server here ignores
   * it; a member's own app checks it against the poll a group's home of another deployment puts in
   * the record, so a home cannot add a poll to the post or change its options.
   */
  'PATCH /api/posts': Route<Ok, ContentInput & { uri: string; poll?: { options: string[] } }>;
  'DELETE /api/posts': Route<Ok, never, { uri: string }>;
  /** Votes in a post's poll, changes my vote, or takes it back, while the poll is open. Members only. */
  'POST /api/posts/vote': Route<Ok, PollVoteRequest>;
  'POST /api/comments': Route<{ uri: string }, CreateCommentRequest>;
  'PATCH /api/comments': Route<Ok, ContentInput & { uri: string }>;
  'DELETE /api/comments': Route<Ok, never, { uri: string }>;

  'POST /api/channels': Route<{ channelId: string }, CreateChannelRequest>;
  'PATCH /api/channels': Route<Ok, { channelId: string; name?: string; description?: string; readRoles?: string[] }>;
  'DELETE /api/channels': Route<Ok, never, { channelId: string }>;
  'POST /api/channels/messages': Route<{ uri: string }, CreateChannelMessageRequest>;
  'DELETE /api/channels/messages': Route<Ok, never, { uri: string }>;

  'POST /api/events': Route<{ uri: string }, EventInput & { groupDid: string }>;
  'PATCH /api/events': Route<Ok, Partial<EventInput> & { uri: string }>;
  /** Cancels the event. Attendees keep seeing it, marked cancelled. */
  'DELETE /api/events': Route<Ok, never, { uri: string }>;
  /** Needs no session: the share link is the permission. */
  'GET /api/events/shared/:token': Route<SharedEventPreview>;
  /** The share link of an event, for a member of its group. Only shareable events have one. */
  'GET /api/events/share-link': Route<{ url: string }, never, { uri: string }>;
  'POST /api/events/rsvp': Route<RsvpResponse, RsvpRequest>;
  'POST /api/events/rsvp/decide': Route<Ok, { eventUri: string; attendeeDid: string; accept: boolean }>;
  /** Takes a guest (someone outside the group, in by the share link) off the list, for a host. The link changes. Addition. */
  'POST /api/events/rsvp/remove': Route<Ok, { eventUri: string; attendeeDid: string }>;
  /**
   * `eventUri` is the event whose check-in screen the scanner has open. With it, a ticket for any
   * other event is refused (409), even one the same person hosts.
   */
  'POST /api/events/checkin': Route<CheckInResult, { code: string; eventUri?: string }>;
  'POST /api/events/checkin/undo': Route<Ok, { eventUri: string; attendeeDid: string }>;

  'POST /api/reports': Route<Ok, ReportRequest>;
  /** Hides or restores a post, comment or channel message, for a holder of `moderate`. */
  'POST /api/moderation/hide': Route<Ok, { uri: string; hidden: boolean }>;
  'GET /api/groups/:did/moderation/queue': Route<{ subjects: ModSubject[] }>;
  'POST /api/moderation/resolve': Route<Ok, { groupDid: string; subject: string }>;

  /**
   * `multipart/form-data` with `scopeKind`, `scopeId`, optional `alt`, then `file`, in that order: where the
   * file goes is checked before the file is taken. Answers once processing ends.
   */
  'POST /api/media': Route<MediaInfo, FormData>;
  /** Raw ciphertext for an encrypted chat, at most the attachment limit. `chatId` and `kind` in the query. */
  'POST /api/media/encrypted': Route<{ id: string }, ArrayBuffer | Uint8Array | Blob, { chatId: string; kind: MediaKind }>;
  'GET /api/media/:id': Route<MediaInfo>;
  /**
   * Deletes one of the caller's own encrypted chat attachments. The server cannot tell which
   * message carries it, so the client asks when it deletes the message. Files in posts, comments
   * and channel messages go when those are deleted or edited.
   */
  'DELETE /api/media/:id': Route<Ok>;
  'GET /api/embed': Route<{ embed: Embed | null }, never, { url: string }>;

  'GET /api/push/config': Route<{ vapidPublicKey: string }>;
  'POST /api/push/devices': Route<Ok, PushDeviceRequest>;
  'DELETE /api/push/devices': Route<Ok, never, { token: string }>;
}

export type ApiRouteKey = keyof ApiRoutes;
export type ApiRes<K extends ApiRouteKey> = ApiRoutes[K]['res'];
export type ApiBody<K extends ApiRouteKey> = ApiRoutes[K]['body'];
export type ApiQuery<K extends ApiRouteKey> = ApiRoutes[K]['query'];

/** Path parameter names of a route key, as a union: `'did'` for `GET /api/groups/:did`. */
export type ApiPathParams<K extends string> = K extends `${string}:${infer Param}/${infer Rest}`
  ? Param | ApiPathParams<Rest>
  : K extends `${string}:${infer Param}`
    ? Param
    : never;

export function splitRouteKey(key: string): { method: string; path: string } {
  const space = key.indexOf(' ');
  return { method: key.slice(0, space), path: key.slice(space + 1) };
}

/** Fills `:name` segments of a route path from `params`, URL-encoding each value. */
export function fillPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter: ${name}`);
    return encodeURIComponent(value);
  });
}

/** Paths that serve bytes or redirects instead of JSON. */
export const RAW_PATHS = {
  /** The site's sign-in page. `returnTo` is a path on the site to land on afterwards. */
  login: (returnTo: string) => `/login?returnTo=${encodeURIComponent(returnTo)}`,
  /** The site's sign-out (a POST): this browser, or every browser the member is signed in on. */
  logout: '/logout',
  logoutEverywhere: '/logout/everywhere',
  media: (id: string) => `/media/${encodeURIComponent(id)}`,
  mediaThumb: (id: string) => `/media/${encodeURIComponent(id)}/thumb`,
  /** Proxies an embed's preview image so clients never contact third-party servers. */
  embedImage: (url: string) => `/api/embed/image?url=${encodeURIComponent(url)}`,
  sharedEvent: (token: string) => `/e/${encodeURIComponent(token)}`,
  /** A community's app icon, served by its own host; `version` busts caches when the icon changes. */
  communityIcon: (version: number) => `/icons/192.png?v=${version}`,
} as const;
