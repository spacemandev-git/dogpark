/** Constants of the social space. Pure data: safe to import from the API, the web app and the tests. */

/** Lexicon NSIDs. All the social space's lexicons live flat under `space.dogpark.*` so one `_lexicon.dogpark.space` TXT record covers them. */
export const NSID = {
  // Space types (lexicons of `"type": "space"`).
  boardSpace: 'space.dogpark.board',
  channelSpace: 'space.dogpark.channel',
  eventsSpace: 'space.dogpark.events',
  // Record collections.
  post: 'space.dogpark.post',
  comment: 'space.dogpark.comment',
  settings: 'space.dogpark.settings',
  flair: 'space.dogpark.flair',
  channelInfo: 'space.dogpark.channelInfo',
  message: 'space.dogpark.message',
  event: 'space.dogpark.event',
  profile: 'space.dogpark.profile',
  /** Public, in a group's own repo: the deployment it lives on (docs/federation.md). */
  groupHome: 'space.dogpark.home',
  // Rich text facet features.
  mention: 'space.dogpark.richtext#mention',
  link: 'space.dogpark.richtext#link',
  // Permission set a person grants Dog Park at their PDS.
  authFull: 'space.dogpark.authFull',
  // Atmosphere Groups.
  atgrpMeta: 'org.atgrp.meta',
  atgrpMembers: 'org.atgrp.members',
  atgrpInbox: 'org.atgrp.inbox',
  atgrpAbout: 'org.atgrp.about',
  atgrpConfig: 'org.atgrp.config',
  atgrpRole: 'org.atgrp.role',
  atgrpMembership: 'org.atgrp.membership',
  atgrpConfirmation: 'org.atgrp.confirmation',
  atgrpInvite: 'org.atgrp.invite',
  label: 'com.atproto.label.record',
} as const;

/** The space key every single-instance space uses. */
export const SELF = 'self';

export const LIMITS = {
  /** Largest attachment that is stored as-is. Anything bigger is compressed down to this, or rejected. */
  attachmentMaxBytes: 25 * 1024 * 1024,
  /** Largest upload the server accepts before compressing. Bounds ffmpeg work. */
  uploadHardMaxBytes: 500 * 1024 * 1024,
  attachmentsPerItem: 10,
  postTextMax: 10_000,
  commentTextMax: 5_000,
  messageTextMax: 4_000,
  /** Comments nest this deep; replies beyond it attach to the deepest allowed parent. */
  commentDepthMax: 8,
  groupNameMax: 64,
  groupDescriptionMax: 2_000,
  roleNameMax: 64,
  roleDescriptionMax: 2_000,
  channelNameMax: 64,
  eventNameMax: 120,
  eventDescriptionMax: 5_000,
  chatTitleMax: 80,
  chatMembersMax: 250,
  displayNameMax: 64,
  bioMax: 300,
  joinMessageMax: 2_000,
  altTextMax: 1_000,
  /** A poll has this many options at least and at most. */
  pollOptionsMin: 2,
  pollOptionsMax: 6,
  pollOptionMax: 100,
} as const;

export const VISIBILITIES = ['public', 'private'] as const;
/** `public`: anyone signed in can read the board. `private`: members only. */
export type Visibility = (typeof VISIBILITIES)[number];

export const JOIN_POLICIES = ['open', 'approval', 'invite'] as const;
/** Mirrors `org.atgrp.config.joinPolicy`. */
export type JoinPolicy = (typeof JOIN_POLICIES)[number];

export const RSVP_STATUSES = ['going', 'interested', 'declined', 'requested'] as const;
/** `requested` is a "going" that waits for an event admin, on events that require approval. */
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export const MEDIA_KINDS = ['image', 'video', 'audio', 'file'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_STATUSES = ['processing', 'ready', 'failed'] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export const NOTIFICATION_KINDS = [
  'mention',
  'comment',
  'reply',
  'joinRequest',
  'joinApproved',
  'invite',
  'roleChanged',
  'eventCreated',
  'eventRsvpDecision',
  'eventReminder',
  'chatMessage',
  'chatAdded',
  /** A new post in a group whose notification settings ask for every post. */
  'post',
  /** An event someone is going to or interested in was changed. */
  'eventUpdated',
  /** An event someone is going to or interested in was cancelled. */
  'eventCancelled',
  /** Someone said they are going to or interested in an event; for its host. */
  'eventRsvp',
  /**
   * A group someone was in was deleted, by its admins or its community's. `subjectUri` is the
   * group's DID and `preview` its name, then the reason the community gave, if any. Not tied to
   * the group (`groupDid` empty), which no longer exists.
   */
  'groupDeleted',
  /**
   * Someone asked for an account from a country sign-up is not open to, and the community's admins
   * decide: `groupDid` is its home group, `subjectUri` its slug, and there is no actor, since they
   * have no account. `preview` says which country they asked from, and nothing else about them.
   */
  'accountRequest',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Web Push is the only kind: the product is the website, installed as a PWA. */
export const PUSH_PLATFORMS = ['web'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const REPORT_REASONS = ['spam', 'violation', 'misleading', 'nsfw', 'rude', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
