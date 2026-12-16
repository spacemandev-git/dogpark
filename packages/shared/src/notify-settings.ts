/**
 * Per-group, per-chat and per-event notification settings: their shapes, defaults, parsing, and
 * which setting decides a given notification. Pure, so the index (which applies the settings
 * where it stores every notification), the API (which applies them to chat pushes and to who is
 * told of a new post) and the clients (which show them) all read them the same way.
 *
 * A setting is kept as JSON so that a new option is a new key, never a new column. A missing key
 * reads as its default, and a row equal to the defaults is not kept at all.
 */

import { NSID, type NotificationKind } from './constants.ts';

export const NOTIFY_SCOPES = ['group', 'chat', 'event'] as const;
export type NotifyScope = (typeof NOTIFY_SCOPES)[number];

/**
 * How a kind of notification reaches someone: `push` is in the app and on their devices, `app` is
 * in the app's notification list only, `off` is not at all.
 */
export const NOTIFY_LEVELS = ['push', 'app', 'off'] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];

export interface GroupNotifySettings {
  /** Every new post in the group. */
  posts: NotifyLevel;
  /** Comments on your posts and replies to your comments, on the board and in channels. */
  comments: NotifyLevel;
  /** Someone @mentions you. */
  mentions: NotifyLevel;
  /** A new event in the group. */
  events: NotifyLevel;
  /** Someone asks to join. Only people who can let members in are told. */
  requests: NotifyLevel;
}

export const GROUP_NOTIFY_DEFAULTS: GroupNotifySettings = {
  posts: 'off',
  comments: 'push',
  mentions: 'push',
  events: 'push',
  requests: 'push',
};

export interface ChatNotifySettings {
  /** False: the chat still counts towards the unread badge, but nothing is pushed. */
  push: boolean;
  /** Muted until this time (ms since the epoch); 0 is not muted. "Muted until I turn it back on" is `chat_member.muted`. */
  mutedUntil: number;
  /** False: a push says a message arrived without naming who sent it. */
  showSender: boolean;
}

export const CHAT_NOTIFY_DEFAULTS: ChatNotifySettings = { push: true, mutedUntil: 0, showSender: true };

/** How long before an event its reminder comes, in minutes. 0 is no reminder. */
export const REMIND_BEFORE_CHOICES = [0, 15, 60, 180, 1440] as const;
export type RemindBefore = (typeof REMIND_BEFORE_CHOICES)[number];

export interface EventNotifySettings {
  /** The event is changed or cancelled, or the host answers your request to come. */
  updates: NotifyLevel;
  /** Someone says they are going or interested. Only the event's host is told. */
  rsvps: NotifyLevel;
  /** A reminder this many minutes before it starts, to people going or interested. */
  remindBefore: RemindBefore;
}

export const EVENT_NOTIFY_DEFAULTS: EventNotifySettings = { updates: 'push', rsvps: 'app', remindBefore: 60 };

export interface NotifySettingsByScope {
  group: GroupNotifySettings;
  chat: ChatNotifySettings;
  event: EventNotifySettings;
}

export const NOTIFY_DEFAULTS: { [S in NotifyScope]: NotifySettingsByScope[S] } = {
  group: GROUP_NOTIFY_DEFAULTS,
  chat: CHAT_NOTIFY_DEFAULTS,
  event: EVENT_NOTIFY_DEFAULTS,
};

/** The longest settings JSON accepted. The real ones are well under 200 characters. */
export const NOTIFY_SETTINGS_MAX = 512;

export const isNotifyScope = (v: unknown): v is NotifyScope => (NOTIFY_SCOPES as readonly unknown[]).includes(v);
const isLevel = (v: unknown): v is NotifyLevel => (NOTIFY_LEVELS as readonly unknown[]).includes(v);
const isRemind = (v: unknown): v is RemindBefore => (REMIND_BEFORE_CHOICES as readonly unknown[]).includes(v);

/**
 * Reads settings from untrusted input (a request body, or a stored row) over the defaults. Unknown
 * keys are dropped. A known key with a value it cannot take makes the whole thing invalid (null),
 * so a client that sends a typo hears about it rather than having it quietly ignored.
 */
export function parseNotifySettings<S extends NotifyScope>(scope: S, input: unknown): NotifySettingsByScope[S] | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const out: Record<string, unknown> = { ...NOTIFY_DEFAULTS[scope] };
  for (const [key, def] of Object.entries(NOTIFY_DEFAULTS[scope])) {
    if (!(key in raw) || raw[key] === undefined) continue;
    const v = raw[key];
    const ok =
      key === 'remindBefore'
        ? isRemind(v)
        : key === 'mutedUntil'
          ? typeof v === 'number' && Number.isFinite(v) && v >= 0
          : typeof def === 'boolean'
            ? typeof v === 'boolean'
            : isLevel(v);
    if (!ok) return null;
    out[key] = v;
  }
  return out as unknown as NotifySettingsByScope[S];
}

/** Settings from a stored JSON string, falling back to the defaults for anything unreadable. */
export function readNotifySettings<S extends NotifyScope>(scope: S, json: string | undefined | null): NotifySettingsByScope[S] {
  if (!json) return { ...NOTIFY_DEFAULTS[scope] };
  try {
    return parseNotifySettings(scope, JSON.parse(json)) ?? { ...NOTIFY_DEFAULTS[scope] };
  } catch {
    return { ...NOTIFY_DEFAULTS[scope] };
  }
}

/** True when nothing differs from the defaults, so the row can go. */
export function isDefaultNotifySettings<S extends NotifyScope>(scope: S, settings: NotifySettingsByScope[S]): boolean {
  const def = NOTIFY_DEFAULTS[scope] as unknown as Record<string, unknown>;
  return Object.entries(settings as unknown as Record<string, unknown>).every(([k, v]) => def[k] === v);
}

/** The stable JSON a setting is stored as: known keys only, in the defaults' order. */
export function notifySettingsJson<S extends NotifyScope>(scope: S, settings: NotifySettingsByScope[S]): string {
  const s = settings as unknown as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(Object.keys(NOTIFY_DEFAULTS[scope]).map((k) => [k, s[k]])));
}

/** The primary key of a person's setting for one group, chat or event. */
export const notifySettingId = (did: string, scope: NotifyScope, target: string) => `${did}#${scope}#${target}`;

/** Which setting decides a notification: its scope, the group, chat or event it is for, and the key. */
export interface NotifyRule {
  scope: 'group' | 'event';
  target: string;
  key: keyof GroupNotifySettings | 'updates' | 'rsvps';
}

/**
 * The setting that decides whether a notification is kept and pushed, or null for kinds no
 * setting turns off: being let in, invited, given a role, added to a chat, and reminders (which
 * are only sent to people whose setting asks for them).
 */
export function notifyRuleFor(n: { kind: string; groupDid: string; subjectUri: string }): NotifyRule | null {
  const kind = n.kind as NotificationKind;
  switch (kind) {
    case 'post':
      return { scope: 'group', target: n.groupDid, key: 'posts' };
    case 'comment':
    case 'reply':
      return { scope: 'group', target: n.groupDid, key: 'comments' };
    case 'mention':
      return { scope: 'group', target: n.groupDid, key: 'mentions' };
    case 'eventCreated':
      return { scope: 'group', target: n.groupDid, key: 'events' };
    case 'joinRequest':
    case 'accountRequest':
      return { scope: 'group', target: n.groupDid, key: 'requests' };
    case 'eventUpdated':
    case 'eventCancelled':
    case 'eventRsvpDecision':
      return { scope: 'event', target: n.subjectUri, key: 'updates' };
    case 'eventRsvp':
      return { scope: 'event', target: n.subjectUri, key: 'rsvps' };
    default:
      return null;
  }
}

/**
 * The level a notification gets for its recipient. `lookup` returns the stored JSON of the
 * recipient's setting for a scope and target, if any.
 */
export function notifyLevelFor(
  n: { kind: string; groupDid: string; subjectUri: string },
  lookup: (scope: NotifyScope, target: string) => string | undefined | null,
): NotifyLevel {
  const rule = notifyRuleFor(n);
  if (!rule || !rule.target) return 'push';
  const settings = readNotifySettings(rule.scope, lookup(rule.scope, rule.target)) as unknown as Record<string, unknown>;
  const level = settings[rule.key];
  return isLevel(level) ? level : 'push';
}

/** Whether a chat is quiet now: muted for good, or muted until a time still ahead. */
export function chatMutedAt(muted: boolean, settings: ChatNotifySettings, now: number): boolean {
  return muted || settings.mutedUntil > now;
}

/**
 * What a recipient must still be able to do for a notification about a group to reach them, and to
 * stay in their list afterwards (`my_notifications`), checked by the index where it stores every
 * notification:
 *
 * - `none`: nothing. Being invited or let in (they are not a member yet, or only just), and a
 *   group's deletion (the group is gone).
 * - `read`: read the group (a member, or the group is public). For a channel message, read that
 *   channel (`notificationChannel`).
 * - `member`: be a member of the group.
 * - `event`: be a member of the event's group, or have answered the event (`subjectUri`), as a guest
 *   through a share link does.
 *
 * A notification with no group (a chat's, an account's) needs nothing.
 */
export type NotificationAccess = 'none' | 'read' | 'member' | 'event';

export const NOTIFICATION_ACCESS: { readonly [K in NotificationKind]: NotificationAccess } = {
  mention: 'read',
  comment: 'read',
  reply: 'read',
  post: 'read',
  joinRequest: 'member',
  joinApproved: 'none',
  invite: 'none',
  roleChanged: 'member',
  eventCreated: 'member',
  eventRsvpDecision: 'event',
  eventReminder: 'event',
  eventUpdated: 'event',
  eventCancelled: 'event',
  eventRsvp: 'member',
  chatMessage: 'none',
  chatAdded: 'none',
  groupDeleted: 'none',
  accountRequest: 'member',
};

/** `NOTIFICATION_ACCESS` for one notification: `none` without a group, `member` for a kind this code does not know. */
export function notificationAccess(n: { kind: string; groupDid: string }): NotificationAccess {
  if (!n.groupDid) return 'none';
  return NOTIFICATION_ACCESS[n.kind as NotificationKind] ?? 'member';
}

/** The kinds that need `access`, for an index that checks in SQL. */
export function notificationKindsNeeding(access: NotificationAccess): NotificationKind[] {
  return (Object.keys(NOTIFICATION_ACCESS) as NotificationKind[]).filter((kind) => NOTIFICATION_ACCESS[kind] === access);
}

/** The channel a notification's subject was written in (a channel message's URI starts with its channel's ID), or null. */
export function notificationChannel(subjectUri: string): string | null {
  const parts = subjectUri.split('/');
  return parts.length === 7 && parts[0] === 'at:space' && parts[2] === NSID.channelSpace ? parts.slice(0, 4).join('/') : null;
}

/**
 * Bounds on what one person, or one group, can put in somebody's notifications, so that nobody can
 * flood a stranger's devices or push the rest of their history out (a person keeps their newest 500).
 * The index applies the last three where it stores every notification; the API the first.
 */
export const NOTIFY_BOUNDS = {
  /** People one post, comment or message tells of a mention. Mentions past these still show as links. */
  mentionsPerItem: 20,
  /** Mentions one person can tell another of in `mentionWindowMs`. More are not stored. */
  mentionsPerWindow: 10,
  mentionWindowMs: 60 * 60 * 1000,
  /** Notifications from one person a recipient keeps. Their oldest go first. */
  keptPerActor: 50,
  /** Notifications about one group a recipient keeps. Its oldest go first. */
  keptPerGroup: 200,
} as const;
