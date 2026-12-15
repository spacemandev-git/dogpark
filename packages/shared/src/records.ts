/**
 * The shapes of the social space's atproto records, as the lexicons in `/lexicons` define them,
 * and of the values embedded in them. The lexicons are the source of truth for the wire format;
 * these types are what TypeScript code builds and reads.
 */

import type { JoinPolicy, MediaKind, NSID, Visibility } from './constants.ts';
import type { Facet } from './richtext.ts';
import type { AreaRecord } from './area.ts';
import type { PollRecord } from './poll.ts';

/** A file on the social space's media service, referenced from a record. */
export interface MediaRef {
  /** Media service ID. The bytes are served at `<origin>/media/<id>` to whoever may read the record's space. */
  id: string;
  kind: MediaKind;
  mime: string;
  /** Size in bytes of what is stored (after any compression). */
  size: number;
  /** SHA-256 of the stored bytes, hex. */
  sha256?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  /** Original file name, for downloads. */
  name?: string;
  alt?: string;
}

/** A link preview or playable embed attached to a post, comment or message. */
export interface Embed {
  url: string;
  kind: 'link' | 'video' | 'audio' | 'rich';
  title?: string;
  description?: string;
  siteName?: string;
  /** Preview image URL. Rendered through the API's image proxy, never fetched directly by clients. */
  image?: string;
  /**
   * A player the client may put in an iframe. Only ever on one of `PLAYER_ORIGINS`; clients must
   * not render any other origin.
   */
  player?: { url: string; width: number; height: number };
}

/**
 * The origins an `Embed.player` may be on: the hosts the API builds player URLs on
 * (`@dogpark/api`'s `embed/providers.ts`: YouTube without cookies, Vimeo, Spotify,
 * SoundCloud, Loom). The one list: the API builds only these, the web client frames only these,
 * and the site's Content-Security-Policy (`frame-src` in vite.config.ts, held to this by a test)
 * allows only these.
 */
export const PLAYER_ORIGINS = [
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://open.spotify.com',
  'https://w.soundcloud.com',
  'https://www.loom.com',
] as const;

/** Whether `url` is an https player on one of `PLAYER_ORIGINS`. */
export function isPlayerUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (PLAYER_ORIGINS as readonly string[]).includes(parsed.origin);
  } catch {
    return false;
  }
}

export interface PostRecord {
  $type: typeof NSID.post;
  text: string;
  facets?: Facet[];
  media?: MediaRef[];
  embed?: Embed;
  /** A poll; the text is its question. It cannot change once the post is written. */
  poll?: PollRecord;
  createdAt: string;
}

export interface CommentRecord {
  $type: typeof NSID.comment;
  text: string;
  facets?: Facet[];
  media?: MediaRef[];
  embed?: Embed;
  /** Space record URI of the post this comment belongs to. */
  post: string;
  /** Space record URI of the comment this one replies to. Absent on a top-level comment. */
  parent?: string;
  createdAt: string;
}

export interface MessageRecord {
  $type: typeof NSID.message;
  text: string;
  facets?: Facet[];
  media?: MediaRef[];
  embed?: Embed;
  /** Space record URI of the message this one replies to. */
  replyTo?: string;
  createdAt: string;
}

/** Written as the group at `self` in each channel space. */
export interface ChannelInfoRecord {
  $type: typeof NSID.channelInfo;
  name: string;
  description?: string;
  createdAt: string;
}

export interface EventLocation {
  name: string;
  address?: string;
  /** A link for online events or a map link. */
  url?: string;
  latitude?: number;
  longitude?: number;
}

/**
 * An `EventLocation` as a record carries it. atproto's data model has no floating-point numbers,
 * so coordinates are decimal strings there.
 */
export type EventLocationRecord = Omit<EventLocation, 'latitude' | 'longitude'> & { latitude?: string; longitude?: string };

export function eventLocationRecord(location: EventLocation): EventLocationRecord {
  const { latitude, longitude, ...rest } = location;
  // Both or neither: half a position is not one.
  return latitude !== undefined && longitude !== undefined ? { ...rest, latitude: String(latitude), longitude: String(longitude) } : rest;
}

/** Written as the group in its events space. */
export interface EventRecord {
  $type: typeof NSID.event;
  name: string;
  description?: string;
  banner?: MediaRef;
  /** ISO 8601 instant. */
  startsAt: string;
  endsAt?: string;
  /** IANA time zone the event is shown in, such as `America/Los_Angeles`. */
  timezone: string;
  location?: EventLocationRecord;
  /** Whether attendees see each other. Event admins always see the list. */
  showAttendees: boolean;
  /** Whether people outside the group may attend through the event's share link. */
  shareable: boolean;
  /** Whether a "going" waits for an event admin to accept it. */
  requiresApproval?: boolean;
  capacity?: number;
  /** DIDs who administer this event, besides anyone holding the group's `manageEvents` power. */
  hosts?: string[];
  /**
   * A cancelled event keeps its record, so RSVPs and tickets survive and attendees can be told.
   * Deleting the record removes the event and everything attached to it.
   */
  cancelled?: boolean;
  createdAt: string;
}

/** Written as the group at `self` in its board space: what the group host has no field for. */
export interface SettingsRecord {
  $type: typeof NSID.settings;
  visibility: Visibility;
  /** Whether the group shows up in search. */
  listed: boolean;
  /** The app's own avatar for the group. When set it wins over the avatar the group host reports. */
  avatar?: MediaRef;
  banner?: MediaRef;
  /** Who may write in the group, by where they last were. Absent: anyone who is a member. */
  area?: AreaRecord;
  /** For a community's home group: who may start groups in it. Absent: any member. */
  createGroups?: 'members' | 'managers';
  updatedAt: string;
}

/** Flair colours a role may take. Each maps to a pastel fill and a readable ink in the theme. */
export const FLAIR_COLORS = ['green', 'lavender', 'peach', 'sky', 'butter', 'rose', 'mint', 'slate'] as const;
export type FlairColor = (typeof FLAIR_COLORS)[number];

/** Written as the group in its board space, keyed by role ID: how the role's flair looks. */
export interface FlairRecord {
  $type: typeof NSID.flair;
  color: FlairColor;
  /** One emoji shown before the role name. */
  emoji?: string;
}

/** A person's social profile (`space.dogpark.profile`), at `self` in their public repo. */
export interface ProfileRecord {
  $type: typeof NSID.profile;
  displayName: string;
  bio?: string;
  avatar?: MediaRef;
  createdAt: string;
}

/** What the group host keeps about a group, as the API reads and writes it. */
export interface GroupAbout {
  displayName: string;
  description?: string;
  joinPolicy: JoinPolicy;
}

// ---------------------------------------------------------------------------------------------
// End-to-end encrypted chat. None of this is an atproto record: it is what clients encrypt.
// ---------------------------------------------------------------------------------------------

/** A file in an encrypted chat. The media service holds only ciphertext; the key travels inside the message. */
export interface EncryptedMediaRef {
  id: string;
  kind: MediaKind;
  mime: string;
  /** Plaintext size in bytes. */
  size: number;
  name?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  /** XChaCha20-Poly1305 key (32 bytes) and nonce (24 bytes), base64url. */
  key: string;
  nonce: string;
  /** A small encrypted preview image, for images and videos. */
  thumb?: { id: string; key: string; nonce: string; width: number; height: number };
}

/** The plaintext of a chat message, serialized as JSON and encrypted with the chat's key. */
export interface ChatPayload {
  v: 1;
  text: string;
  facets?: Facet[];
  media?: EncryptedMediaRef[];
  embed?: Embed;
  /** Sequence number of the message this one replies to. */
  replyTo?: number;
}

/** A passphrase-encrypted copy of a person's private key, kept by the server so a new device can restore it. */
export interface KeyBackup {
  v: 1;
  kdf: 'scrypt';
  /** scrypt cost parameters. */
  n: number;
  r: number;
  p: number;
  /** base64url. */
  salt: string;
  nonce: string;
  ciphertext: string;
}
