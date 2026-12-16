/**
 * The encrypted-chat engine. It makes encryption invisible to the UI: stores hand out decrypted
 * chat titles, previews and messages, and actions take plaintext.
 *
 * - The key ring opens every chat key sealed to me (`my_chat_keys`), per chat and epoch.
 * - Messages are decrypted once and the plaintext is cached in memory only (never stored). A
 *   message that cannot be decrypted is shown as such, never dropped and never fatal to the list.
 * - Sends are optimistic: a pending message shows at once and carries a client ID, so a retry is
 *   de-duplicated by the server.
 * - Every membership change moves the chat to a new epoch whose key is sealed to exactly the
 *   remaining members, with the title re-encrypted. If someone else rotated first, the server
 *   refuses our epoch and the change is rebuilt on top of theirs.
 *
 * The server stores the sealed keys and says who is in a chat and which epoch is current, and
 * none of that is taken on trust. A key is used only if (see `admit` and `standing`):
 *
 * 1. it opens with the public key this device first saw for whoever sealed it (`KeyManager.pins`),
 *    not with whatever key the server publishes for them today;
 * 2. it carries the link from the previous epoch's key, when this device holds that key, so only
 *    someone who was in the chat can have made it;
 * 3. to start from nothing (a new device, a chat just joined), it is the chat's current key, made
 *    for exactly the people the chat shows, by one of them; and the same is checked of the
 *    current key before every send. A device that has held a key of the chat starts again without
 *    the link (it missed some, being out of the chat for a while) only from someone the last key
 *    it trusts was made for; from anyone else, only once the person using it says so
 *    (`acceptNewKey`);
 * 4. it is not older than a key this device has already used in that chat.
 *
 * And this device makes a key only for people it has reason to: the people the current key was
 * made for, people the person using it chose to add, or, when the chat has no current key (someone
 * left, or the key it was given does not open), people the last key it trusts was made for. Each
 * trusted key keeps that list, checked against the digest sealed into it, so a member list of the
 * server's making is never sealed to.
 *
 * A direct message goes further: its ID is worked out from its two members, so this device knows
 * who it is between without asking, and uses no key made by or for anyone else.
 *
 * What is left to the server is refusing service, and showing a new device a group chat's member
 * list of its own making, which the people in the chat can see. A device that already holds the
 * chat's key cannot be made to give it to anyone the server adds, nor to take a key from them.
 */

import { derived, readable, writable, type Readable } from 'svelte/store';
import {
  LIMITS,
  RAW_PATHS,
  compositeId,
  formatBytes,
  formatCount,
  mediaKindForMime,
  planEncryptedUpload,
  readNotifySettings,
  type ChatPayload,
  type EncryptedMediaRef,
  type Embed,
  type Facet,
} from '@dogpark/shared';
import type { ChatKeyRow, ChatMemberRow, ChatMessageRow, ChatRow } from '@dogpark/index';
import { isApiError } from '../api.ts';
import { combine, fanOut, loading, peek, ready, stableKeys, switchOn, waitFor, type Loadable, type Paged, type RealtimeHub } from '../live.ts';
import type { PickedFile, Platform } from '../platform.ts';
import { personFrom, type People, type PeopleMap, type Person } from '../people.ts';
import type { Session } from '../session.ts';
import type { ChatCrypto, EpochContext, Identity, OpenedKey, PublicIdentity } from './crypto.ts';
import { ChatError, keptChatKeysName, type KeyManager, type Pins } from './keys.ts';

export const CHAT_PAGE = 50;

/** setTimeout's longest delay; a mute ending later is looked at again after this long. */
const TIMER_MAX_MS = 2 ** 31 - 1;

/**
 * The timed chat mutes still running, by chat ID, from my notification settings. Emits again
 * when the soonest one runs out, so a chat stops counting as muted without anything else
 * changing. Always ready: a chat list need not wait for settings, which only ever quiet it.
 */
function timedMutes(hub: RealtimeHub): Readable<Loadable<ReadonlyMap<string, number>>> {
  return derived(
    hub.view('my_notify_settings', []),
    (s, set) => {
      const ends = new Map<string, number>();
      for (const row of s.data) {
        if (row.scope !== 'chat') continue;
        const until = readNotifySettings('chat', row.settings).mutedUntil;
        if (until > 0) ends.set(row.target, until);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const emit = () => {
        const now = Date.now();
        const running = new Map([...ends].filter(([, until]) => until > now));
        set(ready(running));
        if (running.size === 0) return;
        const soonest = Math.min(...running.values());
        timer = setTimeout(emit, Math.min(soonest - now + 1, TIMER_MAX_MS));
      };
      emit();
      return () => clearTimeout(timer);
    },
    ready(new Map<string, number>()) as Loadable<ReadonlyMap<string, number>>,
  );
}
/** Longest side of an encrypted image's thumbnail, and its byte budget. */
const THUMB_DIMENSION = 320;
const THUMB_MAX_BYTES = 48 * 1024;
const IMAGE_MAX_DIMENSION = 2560;
const ROTATION_ATTEMPTS = 4;
const EPOCH_WAIT_MS = 3_000;
const KEY_WAIT_MS = 8_000;
/**
 * How long a send waits for a chat's member list and its key to agree. A change to both reaches a
 * device in one update, so a disagreement that lasts is not one that is about to clear.
 */
const MISMATCH_WAIT_MS = 1_500;
/**
 * When someone leaves, everyone who remains sees a chat without a key at the same moment. Each
 * waits a different while before supplying one, so most find it already there.
 */
const REKEY_DELAY_MS = 150;
const REKEY_SPREAD_MS = 600;
/** How a direct message's ID starts (`dmChatId` in @dogpark/crypto). */
const DM_PREFIX = 'dm-';

/**
 * What a failed send tells the person. An error raised for them says it itself, and so does the
 * database when it refuses (less the code its message starts with). Anything else is a fault of
 * ours, whose wording was never meant to be read.
 */
function sendFailure(error: unknown): string {
  if (error instanceof ChatError || isApiError(error)) return error.message;
  if (error instanceof Error && error.constructor === Error && error.message) return error.message.replace(/^[A-Z][A-Za-z]+: /, '');
  return 'The message was not sent.';
}

/**
 * `waitFor`, except that when the time runs out it answers the last value seen. Reading the store
 * afresh at that point would not do: a store nobody is subscribed to starts again from "loading".
 */
function lastWithin<T>(store: Readable<T>, test: (value: T) => boolean, ms: number): Promise<T> {
  const seen: T[] = [];
  return waitFor(
    store,
    (value) => {
      seen[0] = value;
      return test(value);
    },
    ms,
  ).catch(() => seen[0] as T);
}

export type ChatRole = 'owner' | 'admin' | 'member';

export interface ChatMemberView {
  did: string;
  person: Person;
  role: ChatRole;
  joinedAt: number;
  isMe: boolean;
}

export type TitleStatus =
  /** Decrypted. */
  | 'ok'
  /** A DM, or a group chat with no name: `title` is made from the members' names. */
  | 'none'
  /** This device has no key yet (locked, or the epoch key has not arrived). */
  | 'locked'
  | 'undecryptable';

export interface ChatSummary {
  id: string;
  kind: 'dm' | 'group';
  /** What to show as the chat's name. Always non-empty. */
  title: string;
  titleStatus: TitleStatus;
  members: ChatMemberView[];
  /** The other person of a DM. */
  other: Person | null;
  myRole: ChatRole | null;
  /** Owners and admins of group chats may add and remove members and rename. */
  canManage: boolean;
  /**
   * Members whose encryption key is not the one this device first saw for them. Until the person
   * using this device accepts the new key (`e2ee.acceptKey`, after comparing safety numbers),
   * nothing is sealed to it and nothing sealed with it is opened.
   */
  changedKeys: Person[];
  /**
   * Why this device will not send in the chat or give it a new key, for the person, when it
   * refuses what the server shows (someone in the chat its last key was not made for, say).
   */
  keyProblem: string | null;
  /**
   * The chat's current key when nothing vouches for it and this device held the chat's key before:
   * made by someone the last trusted key was not made for. Unused until the person accepts it
   * (`acceptNewKey`).
   */
  unknownKey: { epoch: number; from: Person } | null;
  keyEpoch: number;
  messageSeq: number;
  lastMessageAt: number;
  createdAt: number;
  lastReadSeq: number;
  unread: number;
  /**
   * Quiet now: muted until I unmute (`chat_member.muted`), or for a while (`mutedUntil`). Turns
   * back to false by itself when a timed mute runs out.
   */
  muted: boolean;
  /** When a timed mute ends (ms since the epoch), or 0 when there is none running. */
  mutedUntil: number;
  lastMessage: { sender: Person; isMine: boolean; preview: string; createdAt: number } | null;
}

export type ChatMessageBody =
  | { kind: 'message'; payload: ChatPayload }
  | { kind: 'deleted' }
  /** The key is on its way (its row or its sealer's public key is still loading). Show a placeholder. */
  | { kind: 'pending' }
  /**
   * `locked`: this device has no identity key. `noKey`: the key of this message's epoch was never
   * sealed to me (sent before I joined, or after I left). `corrupt`: a key was sealed to me but it
   * does not open or this device does not trust it, or the message does not decrypt with it.
   */
  | { kind: 'undecryptable'; reason: 'locked' | 'noKey' | 'corrupt' };

export interface ChatMessageView {
  /** Stable key for list rendering: the row ID, or `pending:<clientId>`. */
  key: string;
  /** Null for a message still being sent. */
  seq: number | null;
  sender: Person;
  isMine: boolean;
  createdAt: number;
  epoch: number;
  body: ChatMessageBody;
  delivery: 'sent' | 'sending' | 'failed';
  clientId: string | null;
  /** Why sending failed, for the person. */
  error: string | null;
  /** Upload progress of attachments, 0 to 1, while sending them. */
  progress: number | null;
}

export interface ChatMessages {
  messages: ChatMessageView[];
  /** Older messages exist that I may read (after I joined). */
  hasMore: boolean;
}

export interface SafetyNumberView {
  other: Person;
  digits: string;
  groups: string[];
  /** Their key is not the one this device first saw for them. */
  keyChanged: boolean;
}

export interface SendInput {
  text: string;
  facets?: Facet[];
  embed?: Embed;
  /** Sequence number of the message this one replies to. */
  replyTo?: number;
}

interface PendingMessage {
  clientId: string;
  chatId: string;
  payload: ChatPayload;
  status: 'sending' | 'failed';
  error: string | null;
  createdAt: number;
  progress: number | null;
  files: PickedFile[];
}

/** A chat key this device trusts, with what whoever sealed it stated about it. */
interface HeldKey extends OpenedKey {
  /** DID of whoever sealed it. */
  by: string;
  /**
   * The people it was made for, once this device has seen a list whose digest is `members`. What
   * a key with no current key after it may be built on (`nextFrom`).
   */
  dids?: readonly string[];
}

/** A key opened from a `chat_key` row and not yet trusted. */
interface Candidate {
  key: HeldKey;
  /** The sealer's public key it opened with, to remember if this is the first time it was used. */
  sealerKey: string;
  firstUse: boolean;
}

interface KeptKey {
  /** The chat key and what was stated about it, sealed by me to myself. */
  sealed: string;
  /** DID of whoever sealed it for me in the first place. */
  by: string;
  /** The people it was made for, when known; trusted only while its digest is the key's `members`. */
  dids?: readonly string[];
}

/** Chat keys this device has trusted before. See `ChatEngine.keep`. */
interface KeptKeys {
  /** Whose keys these are. Empty until a load has finished. */
  did: string;
  /** `<chatId>#<epoch>` to that epoch's chat key. */
  sealed: ReadonlyMap<string, KeptKey>;
}

const NO_KEPT_KEYS: KeptKeys = { did: '', sealed: new Map() };

interface KeyRing {
  /** chatId → epoch → chat key, for the keys this device trusts. */
  keys: ReadonlyMap<string, ReadonlyMap<number, HeldKey>>;
  /** `chatId#epoch` of keys sealed to me that did not open, or that this device will not trust. */
  failed: ReadonlySet<string>;
  /** `chatId#epoch` of keys sealed to me that may yet be usable: something they depend on has not arrived. */
  waiting: ReadonlySet<string>;
  /** chatId → its current key, when only the person using this device can say whether to trust it. */
  unvouched: ReadonlyMap<string, Candidate & { epoch: number }>;
  locked: boolean;
}

/** What every standing a chat's next key can be built on carries. */
interface Footing {
  chat: ChatRow;
  /** The key the chat's title is under, if this device holds it. */
  titleKey: HeldKey | null;
  /** Whether I am the chat's owner or an admin (only they name it). */
  manager: boolean;
}

/** Where a chat stands for sending in it or changing it. See `ChatEngine.standing`. */
type Standing =
  | { status: 'wait'; epoch: number | null; mismatch: boolean }
  | ({ status: 'ok'; epoch: number; key: HeldKey; members: string[] } & Footing)
  /**
   * No key this device can send under: someone left and nobody has supplied the next key yet, or
   * (for an owner or admin) the current key does not open. `previous` is the newest key this
   * device trusts, of `previousEpoch`, and `members` the people shown, checked against it.
   */
  | ({ status: 'keyless'; epoch: number; previous: HeldKey; previousEpoch: number; members: string[] } & Footing)
  /** `unknown`: the key the person may accept to go on (`acceptNewKey`). */
  | { status: 'refused'; epoch: number | null; error: ChatError; unknown?: Candidate & { epoch: number } };

/** What a chat's next key is built on. */
interface Basis extends Footing {
  members: string[];
  /** The chat's last key, which the next one links to. */
  previous: HeldKey;
  previousEpoch: number;
  /** Whether the chat's current epoch has a key (false after someone left). */
  keyed: boolean;
}

/** The newest epoch of a chat that has a key (see `ChatRow.keyedEpoch`). */
function keyedEpochOf(chat: ChatRow): number {
  return chat.keyedEpoch || chat.keyEpoch;
}

/** The epoch whose key a chat's title is under (see `ChatRow.titleEpoch`). */
function titleEpochOf(chat: ChatRow): number {
  return chat.titleEpoch || keyedEpochOf(chat);
}

interface DecryptEntry {
  ciphertext: string;
  /** Whether a key was available when decrypted; a result without one is retried once it arrives. */
  hadKey: boolean;
  body: ChatMessageBody;
}

/** A short plain-text preview of a payload, for chat lists and notifications shown on the device. */
export function previewOf(payload: ChatPayload): string {
  const text = payload.text.trim().replace(/\s+/g, ' ');
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text;
  const media = payload.media ?? [];
  if (media.length === 0) return payload.embed?.title ?? payload.embed?.url ?? '';
  const kinds = new Set(media.map((m) => m.kind));
  const noun = kinds.size > 1 ? 'files' : kinds.has('image') ? 'photo' : kinds.has('video') ? 'video' : kinds.has('audio') ? 'audio clip' : 'file';
  return media.length === 1 ? `Sent a ${noun}` : `Sent ${media.length} ${noun === 'audio clip' ? 'audio clips' : noun.endsWith('s') ? noun : `${noun}s`}`;
}

function chatRole(value: string): ChatRole {
  return value === 'owner' || value === 'admin' ? value : 'member';
}

export class ChatEngine {
  private readonly chatsRows: Readable<Loadable<ChatRow[]>>;
  private readonly memberRows: Readable<Loadable<ChatMemberRow[]>>;
  private readonly keyRing: Readable<Loadable<KeyRing>>;
  private readonly pending = writable<ReadonlyMap<string, PendingMessage>>(new Map());
  private readonly unwrapCache = new Map<string, OpenedKey | null>();
  private readonly digestCache = new Map<string, string>();
  private readonly kept = writable<KeptKeys>(NO_KEPT_KEYS);
  private keptLoadingFor = '';
  private unkept = new Map<string, KeptKey>();
  private keptWrite: Promise<void> = Promise.resolve();
  private unpinned = new Map<string, string>();
  private readonly rekeysTried = new Set<string>();
  private readonly rekeying = new Map<string, Promise<void>>();
  private selfCache: { secretKey: string; self: PublicIdentity } | null = null;
  private readonly decryptCache = new Map<string, DecryptEntry>();
  private readonly titleCache = new Map<string, { status: TitleStatus; title: string }>();
  private readonly fileCache = new Map<string, Uint8Array>();

  /** My chats, newest activity first, with decrypted titles, previews and unread counts. */
  readonly chats: Readable<Loadable<ChatSummary[]>>;
  /** Unread messages across chats that are not muted, for a tab badge. */
  readonly unreadTotal: Readable<number>;

  constructor(
    private readonly hub: RealtimeHub,
    private readonly session: Session,
    private readonly people: People,
    private readonly keys: KeyManager,
    private readonly crypto: ChatCrypto,
    private readonly platform: Platform,
  ) {
    this.chatsRows = hub.view('my_chats', []);
    this.memberRows = hub.view('my_chat_members', []);

    const pins = derived(keys.pins, (p) => ready(p));
    // `keys.state` is here so the ring is rebuilt when this device gains or loses its identity key.
    const keyRows = combine(
      [hub.view('my_chat_keys', []), this.chatsRows, this.memberRows, derived(keys.state, (s) => ready(s)), derived(this.kept, (k) => ready(k)), pins] as const,
      ([rows, chats, members, , kept, pinned]) => ({ rows, chats, members, kept, pins: pinned }),
    );
    this.keyRing = people.attach(
      keyRows,
      (s) => s.data.rows.map((r) => r.wrappedBy),
      (s, users) => ({ status: s.status, error: s.error, data: this.openKeys(s.data, users) }),
    );

    session.onSignOut(() => this.clearMemory());
    // Whoever replaced their key cannot read a chat again until its key is sealed to the new one.
    keys.onKeyAccepted((did) => void this.reseal(did));

    const lastMessages = fanOut(
      stableKeys(this.chatsRows, (s) => s.data.map((c) => c.id)),
      (chatId) => hub.view('chat_messages', [chatId, 1]),
    );
    const base = combine(
      [this.chatsRows, this.memberRows, this.keyRing, derived(session.me, (me) => ready(me?.did ?? null)), pins, timedMutes(hub)] as const,
      (data) => data,
    );
    const withLast = derived([base, lastMessages], ([b, last]) => ({ b, last }));
    this.chats = people.attach(
      withLast,
      ({ b, last }) => [...b.data[1].map((m) => m.memberDid), ...[...last.values()].flatMap((s) => s.data.map((r) => r.senderDid))],
      ({ b, last }, users) => {
        const [chats, members, ring, me, pinned, mutes] = b.data;
        const known = me && pinned.did === me ? pinned.keys : null;
        const summaries = chats
          .map((chat) => this.summarize(chat, members, ring, b.status === 'ready', me, users, last.get(chat.id)?.data ?? [], known, mutes.get(chat.id) ?? 0))
          .sort((x, y) => (y.lastMessageAt || y.createdAt) - (x.lastMessageAt || x.createdAt) || x.id.localeCompare(y.id));
        if (b.status === 'ready') for (const chat of chats) this.noticeKeyless(chat, ring);
        return { status: b.status, error: b.error, data: summaries };
      },
    );
    this.unreadTotal = derived(this.chats, (s) => s.data.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0));
  }

  /** One chat's summary (members, title, role), or null while loading or if I am not in it. */
  chat(chatId: string): Readable<ChatSummary | null> {
    return derived(this.chats, (s) => s.data.find((c) => c.id === chatId) ?? null);
  }

  /** A chat's messages, oldest first, decrypted, with my unsent messages at the end. */
  messages(chatId: string): { messages: Readable<Paged<ChatMessages>>; loadOlder: () => void } {
    const limit = writable(CHAT_PAGE);
    const rows = switchOn(limit, (n) => derived(this.hub.view('chat_messages', [chatId, n]), (s) => ({ ...s, data: { rows: s.data, n } })), {
      rows: [] as ChatMessageRow[],
      n: CHAT_PAGE,
    });
    const raw = derived([rows, this.chatsRows, this.memberRows, this.keyRing, this.pending, this.session.me], ([r, chats, members, ring, pending, me]) => ({
      r,
      chat: chats.data.find((c) => c.id === chatId) ?? null,
      mine: members.data.find((m) => m.chatId === chatId && m.memberDid === me?.did) ?? null,
      ring: ring.data,
      ringReady: ring.status === 'ready',
      pending: [...pending.values()].filter((p) => p.chatId === chatId),
      me: me?.did ?? '',
    }));
    const messages = this.people.attach(
      raw,
      ({ r }) => r.data.rows.map((m) => m.senderDid),
      ({ r, chat, mine, ring, ringReady, pending, me }, users): Paged<ChatMessages> => {
        const sorted = r.data.rows.filter((m) => m.chatId === chatId).sort((a, b) => a.seq - b.seq);
        const views: ChatMessageView[] = sorted.map((row) => ({
          key: row.id,
          seq: row.seq,
          sender: personFrom(row.senderDid, users.get(row.senderDid)),
          isMine: row.senderDid === me,
          createdAt: row.createdAt,
          epoch: row.epoch,
          body: this.decryptRow(row, ring, ringReady),
          delivery: 'sent',
          clientId: null,
          error: null,
          progress: null,
        }));
        const self = personFrom(me, users.get(me));
        for (const p of pending.sort((a, b) => a.createdAt - b.createdAt)) {
          views.push({
            key: `pending:${p.clientId}`,
            seq: null,
            sender: self,
            isMine: true,
            createdAt: p.createdAt,
            epoch: chat?.keyEpoch ?? 0,
            body: { kind: 'message', payload: p.payload },
            delivery: p.status,
            clientId: p.clientId,
            error: p.error,
            progress: p.progress,
          });
        }
        const newest = Math.max(chat?.messageSeq ?? 0, sorted[sorted.length - 1]?.seq ?? 0);
        const floor = mine?.joinedSeq ?? 0;
        const hasMore = newest - r.data.n > floor && (sorted[0]?.seq ?? 0) > floor + 1;
        return { status: r.status, error: r.error, loadingMore: r.loadingMore, data: { messages: views, hasMore } };
      },
    );
    return { messages, loadOlder: () => limit.update((n) => n + CHAT_PAGE) };
  }

  /** The safety number of a DM, to compare with the other person, and whether their key changed since first seen. */
  safetyNumber(chatId: string): Readable<Loadable<SafetyNumberView | null>> {
    // Null: not a DM, so there is no one number. Empty: the chat has not loaded yet.
    const other = derived(this.chat(chatId), (chat) => (!chat ? '' : chat.kind === 'dm' ? (chat.other?.did ?? '') : null));
    return switchOn(other, (did) => (did === null ? readable(ready(null)) : did ? this.safetyNumberWith(did) : readable(loading(null))), null);
  }

  /**
   * My safety number with one person (any member of a group chat, say), for the key they publish
   * now, and whether that key differs from the one this device first saw for them.
   */
  safetyNumberWith(did: string): Readable<Loadable<SafetyNumberView | null>> {
    const source = derived([this.keys.state, this.keys.pins], ([state, pins]) => ({ state, pins }));
    return this.people.attach(
      source,
      () => [did],
      ({ state, pins }, users): Loadable<SafetyNumberView | null> => {
        const me = this.session.myDid;
        if (!me || did === me) return ready(null);
        if (state.status !== 'ready') return { status: 'error', data: null, error: 'Unlock encrypted chats to see the safety number.' };
        const other = personFrom(did, users.get(did));
        if (!other.e2eePublicKey || pins.did !== me) return loading(null);
        try {
          const number = this.crypto.safetyNumber({ did: me, publicKey: state.publicKey }, { did, publicKey: other.e2eePublicKey });
          const known = pins.keys.get(did);
          if (!known) this.notePin(did, other.e2eePublicKey);
          return ready({ other, ...number, keyChanged: !!known && known !== other.e2eePublicKey });
        } catch {
          return { status: 'error', data: null, error: `${other.displayName}'s encryption key is not usable.` };
        }
      },
    );
  }

  // ----- Actions --------------------------------------------------------------------------------

  /** Sends a message. Shows at once as pending; on failure it stays, marked failed, for `retry`. */
  async send(chatId: string, input: SendInput): Promise<void> {
    const text = input.text;
    if (!text.trim()) throw new ChatError('invalid', 'Write something first.');
    if (text.length > LIMITS.messageTextMax) throw new ChatError('invalid', `Messages can be at most ${formatCount(LIMITS.messageTextMax)} characters.`);
    const payload: ChatPayload = { v: 1, text };
    if (input.facets?.length) payload.facets = input.facets;
    if (input.embed) payload.embed = input.embed;
    if (input.replyTo !== undefined) payload.replyTo = input.replyTo;
    const clientId = this.crypto.randomId();
    this.putPending({ clientId, chatId, payload, status: 'sending', error: null, createdAt: Date.now(), progress: null, files: [] });
    await this.deliver(clientId);
  }

  /**
   * Sends files (and optional text) in one message. Each file is checked with
   * `planEncryptedUpload`; photos are re-encoded on the device (which drops where they were taken),
   * as are other images over the limit; then each is encrypted and uploaded.
   */
  async sendFiles(chatId: string, files: PickedFile[], input: SendInput = { text: '' }): Promise<void> {
    if (files.length === 0) return this.send(chatId, input);
    if (files.length > LIMITS.attachmentsPerItem) throw new ChatError('invalid', `At most ${LIMITS.attachmentsPerItem} files per message.`);
    for (const file of files) {
      const plan = planEncryptedUpload(file.type, file.size);
      if (plan.action === 'reject') throw new ChatError('invalid', `${file.name}: ${plan.reason}`);
    }
    const payload: ChatPayload = { v: 1, text: input.text };
    if (input.facets?.length) payload.facets = input.facets;
    if (input.replyTo !== undefined) payload.replyTo = input.replyTo;
    const clientId = this.crypto.randomId();
    this.putPending({ clientId, chatId, payload, status: 'sending', error: null, createdAt: Date.now(), progress: 0, files });
    await this.deliver(clientId);
  }

  /** Sends a failed message again, with the same client ID. */
  async retry(clientId: string): Promise<void> {
    let found = false;
    this.pending.update((map) => {
      const p = map.get(clientId);
      if (!p) return map;
      found = true;
      const next = new Map(map);
      next.set(clientId, { ...p, status: 'sending', error: null });
      return next;
    });
    if (!found) return;
    await this.deliver(clientId);
  }

  /** Drops a failed message without sending it. */
  discard(clientId: string): void {
    this.pending.update((map) => {
      if (!map.has(clientId)) return map;
      const next = new Map(map);
      next.delete(clientId);
      return next;
    });
  }

  /**
   * Deletes one of my messages for everyone, and the files it carried. The server cannot tell
   * which message an encrypted file belongs to, so it is asked to delete each one by name. That
   * only works for a message this device has decrypted; asking is best effort either way, since
   * the message itself is already gone.
   */
  async deleteMessage(chatId: string, seq: number): Promise<void> {
    // Read first: once deleted, the row is an empty tombstone that names nothing.
    const body = this.decryptCache.get(compositeId(chatId, seq))?.body;
    await this.hub.call('delete_chat_message', { chatId, seq });
    const files = body?.kind === 'message' ? (body.payload.media ?? []) : [];
    for (const id of files.flatMap((file) => (file.thumb ? [file.id, file.thumb.id] : [file.id]))) {
      await this.session.api.call('DELETE /api/media/:id', { params: { id } }).catch(() => undefined);
    }
  }

  /** Opens the DM with someone, creating it if the pair has none. Answers the chat ID. */
  async openDm(otherDid: string): Promise<string> {
    const me = this.keys.requireIdentity();
    if (otherDid === me.did) throw new ChatError('invalid', 'You cannot start a chat with yourself.');
    // The pair's one chat has an ID anyone can work out, so there is nothing to look up.
    const chatId = this.crypto.dmId(me.did, otherDid);
    const chats = await waitFor(this.chatsRows, (s) => s.status === 'ready', KEY_WAIT_MS);
    if (chats.data.some((chat) => chat.id === chatId)) return chatId;
    const members = await this.publicIdentities([me.did, otherDid]);
    const key = this.crypto.newChatKey();
    const wrapped = this.crypto.wrapForMembers(key, me, members, { chatId, epoch: 1 }, null);
    try {
      await this.hub.call('create_chat', { chatId, kind: 'dm', title: '', keys: wrapped });
    } catch (error) {
      // The other person started it a moment ago.
      if (!/already exists/.test(error instanceof Error ? error.message : String(error))) throw error;
    }
    return chatId;
  }

  /** Starts a group chat with these people (I am added as owner). Answers the chat ID. */
  async createGroup(title: string, memberDids: string[]): Promise<string> {
    const me = this.keys.requireIdentity();
    const name = title.trim();
    if ([...name].length > LIMITS.chatTitleMax) throw new ChatError('invalid', `Chat names can be at most ${LIMITS.chatTitleMax} characters.`);
    const dids = [...new Set([me.did, ...memberDids])];
    if (dids.length < 2) throw new ChatError('invalid', 'Add at least one other person.');
    if (dids.length > LIMITS.chatMembersMax) throw new ChatError('invalid', `A chat can have at most ${LIMITS.chatMembersMax} people.`);
    const members = await this.publicIdentities(dids);
    const chatId = this.crypto.randomId();
    const key = this.crypto.newChatKey();
    const ctx = { chatId, epoch: 1 };
    await this.hub.call('create_chat', {
      chatId,
      kind: 'group',
      title: this.crypto.encryptTitle(name, key, ctx),
      keys: this.crypto.wrapForMembers(key, me, members, ctx, null),
    });
    return chatId;
  }

  /** Adds people to a group chat. They can read only what is sent from now on. */
  async addMembers(chatId: string, dids: string[]): Promise<void> {
    const adding = [...new Set(dids)];
    if (adding.length === 0) return;
    await this.rotate(chatId, 'group', (current) => {
      const next = new Set(current);
      for (const did of adding) next.add(did);
      if (next.size > LIMITS.chatMembersMax) throw new ChatError('invalid', `A chat can have at most ${LIMITS.chatMembersMax} people.`);
      return [...next];
    }, (call) => this.hub.call('add_chat_members', call));
  }

  /** Removes someone from a group chat. They cannot read anything sent after this. */
  async removeMember(chatId: string, memberDid: string): Promise<void> {
    if (memberDid === this.session.myDid) return this.leave(chatId);
    await this.rotate(chatId, 'group', (current) => current.filter((d) => d !== memberDid), (call) => this.hub.call('remove_chat_member', { ...call, memberDid }));
  }

  /**
   * Leaves a group chat. The chat needs a new key, and it must not be one I choose: I would know
   * it. So I supply none, and whoever remains does (`noticeKeyless`).
   */
  async leave(chatId: string): Promise<void> {
    await this.hub.call('leave_chat', { chatId });
  }

  /** Renames a group chat (owners and admins). The name is encrypted under the current epoch. */
  async rename(chatId: string, title: string): Promise<void> {
    const name = title.trim();
    if ([...name].length > LIMITS.chatTitleMax) throw new ChatError('invalid', `Chat names can be at most ${LIMITS.chatTitleMax} characters.`);
    for (let attempt = 0; attempt < ROTATION_ATTEMPTS; attempt++) {
      const { chat, key } = await this.usable(chatId);
      if (chat.kind !== 'group') throw new ChatError('notAllowed', 'Only group chats have names.');
      try {
        await this.hub.call('rename_chat', { chatId, title: this.crypto.encryptTitle(name, key.key, { chatId, epoch: chat.keyEpoch }) });
        return;
      } catch (error) {
        if (!(await this.moved(chatId, chat.keyEpoch))) throw error;
      }
    }
    throw new ChatError('conflict', 'The chat kept changing while renaming it. Try again.');
  }

  async setMuted(chatId: string, muted: boolean): Promise<void> {
    await this.hub.call('set_chat_muted', { chatId, muted });
  }

  async setRole(chatId: string, memberDid: string, role: ChatRole): Promise<void> {
    await this.hub.call('set_chat_member_role', { chatId, memberDid, role });
  }

  /** Moves my read marker to `seq` (call with the newest visible message). */
  async markRead(chatId: string, seq: number): Promise<void> {
    if (!Number.isInteger(seq) || seq <= 0) return;
    await this.hub.call('mark_chat_read', { chatId, seq });
  }

  /**
   * Downloads and decrypts an attachment (or its thumbnail). Thumbnails are cached in memory for the
   * session; full files are not, so a large video is not held twice.
   */
  async openAttachment(ref: EncryptedMediaRef, thumb = false): Promise<Uint8Array> {
    const target = thumb && ref.thumb ? ref.thumb : ref;
    const cacheKey = `${target.id}:${target.nonce}`;
    const cached = this.fileCache.get(cacheKey);
    if (cached) return cached;
    const ciphertext = await this.session.api.fetchBytes(RAW_PATHS.media(target.id));
    let bytes: Uint8Array;
    try {
      bytes = await this.crypto.decryptFile(ciphertext, target.key, target.nonce);
    } catch {
      throw new ChatError('failed', 'This file could not be decrypted. It may have been damaged.');
    }
    if (thumb) {
      if (this.fileCache.size > 200) this.fileCache.delete(this.fileCache.keys().next().value!);
      this.fileCache.set(cacheKey, bytes);
    }
    return bytes;
  }

  // ----- Internals ------------------------------------------------------------------------------

  private openKeys(
    input: { rows: readonly ChatKeyRow[]; chats: readonly ChatRow[]; members: readonly ChatMemberRow[]; kept: KeptKeys; pins: Pins },
    users: PeopleMap,
  ): KeyRing {
    const identity = this.keys.identity();
    const keys = new Map<string, Map<number, HeldKey>>();
    const failed = new Set<string>();
    const waiting = new Set<string>();
    const unvouched = new Map<string, Candidate & { epoch: number }>();
    if (!identity) return { keys, failed, waiting, unvouched, locked: true };
    if (this.keptLoadingFor !== identity.did) void this.loadKept(identity.did);
    const mine = input.rows.filter((row) => row.recipientDid === identity.did);
    // Until this device's kept keys and pins have been read, nothing can be judged, and nothing is
    // written over them.
    if (input.kept.did !== identity.did || input.pins.did !== identity.did) {
      for (const row of mine) waiting.add(`${row.chatId}#${row.epoch}`);
      return { keys, failed, waiting, unvouched, locked: false };
    }
    const pins = input.pins.keys;
    const self = this.selfOf(identity);

    const rowsByChat = new Map<string, ChatKeyRow[]>();
    for (const row of mine) {
      const rows = rowsByChat.get(row.chatId);
      if (rows) rows.push(row);
      else rowsByChat.set(row.chatId, [row]);
    }
    const keptByChat = new Map<string, [number, KeptKey][]>();
    for (const [id, value] of input.kept.sealed) {
      const at = id.lastIndexOf('#');
      const chatId = id.slice(0, at);
      const epochs = keptByChat.get(chatId);
      if (epochs) epochs.push([Number(id.slice(at + 1)), value]);
      else keptByChat.set(chatId, [[Number(id.slice(at + 1)), value]]);
    }

    for (const chatId of new Set([...rowsByChat.keys(), ...keptByChat.keys()])) {
      const rows = rowsByChat.get(chatId) ?? [];
      const held = new Map<number, HeldKey>();
      // A key this device trusted before stays trusted whatever has since happened to the row or
      // to the key of the person who sealed it.
      for (const [epoch, value] of keptByChat.get(chatId) ?? []) {
        const id = `${chatId}#${epoch}`;
        const opened = this.unwrapCached(`kept:${self.publicKey}:${id}:${value.sealed}`, value.sealed, identity, self, { chatId, epoch });
        if (!opened) continue;
        const dids = value.dids && this.digestOf(value.dids) === opened.members ? value.dids : undefined;
        held.set(epoch, dids ? { ...opened, by: value.by, dids } : { ...opened, by: value.by });
      }
      const candidates = new Map<number, Candidate>();
      for (const row of rows) {
        if (held.has(row.epoch)) continue;
        const id = `${chatId}#${row.epoch}`;
        // The key this device first saw for the sealer, not the one published today: otherwise
        // whoever can change the published key can seal as anyone.
        const pinned = row.wrappedBy === identity.did ? self.publicKey : pins.get(row.wrappedBy);
        const sealerKey = pinned ?? users.get(row.wrappedBy)?.e2eePublicKey ?? '';
        // Wait for the sealer's public key rather than calling the key bad.
        if (!sealerKey) {
          waiting.add(id);
          continue;
        }
        const opened = this.unwrapCached(`${self.publicKey}:${row.id}:${row.wrappedKey}:${sealerKey}`, row.wrappedKey, identity, { did: row.wrappedBy, publicKey: sealerKey }, { chatId, epoch: row.epoch });
        if (opened) candidates.set(row.epoch, { key: { ...opened, by: row.wrappedBy }, sealerKey, firstUse: !pinned });
        else failed.add(id);
      }
      const chat = input.chats.find((c) => c.id === chatId);
      const shown = input.members.filter((m) => m.chatId === chatId).map((m) => m.memberDid);
      if (chatId.startsWith(DM_PREFIX) || chat?.kind === 'dm') {
        // A direct message is between the two people its ID was worked out from. Nobody else has
        // any business sealing a key for it, whoever the server says has joined.
        const pair = this.isPair(chatId, shown, identity.did);
        for (const [epoch, { key }] of [...candidates]) {
          if (pair && shown.includes(key.by) && key.members === this.digestOf(shown)) continue;
          candidates.delete(epoch);
          // A list still arriving is short of two people; any other list is simply not this chat's.
          (shown.length < 2 && chatId.startsWith(DM_PREFIX) ? waiting : failed).add(`${chatId}#${epoch}`);
        }
      }
      const undecided = this.admit(chatId, candidates, held, chat?.keyEpoch ?? null, shown, (epoch, candidate) => {
        if (candidate.firstUse) this.notePin(candidate.key.by, candidate.sealerKey);
        this.keep(identity, self, `${chatId}#${epoch}`, { chatId, epoch }, candidate.key);
      });
      for (const [epoch, verdict] of undecided) {
        if (verdict === 'wait') waiting.add(`${chatId}#${epoch}`);
        else if (verdict === 'refuse') failed.add(`${chatId}#${epoch}`);
        else unvouched.set(chatId, { ...verdict, epoch });
      }
      this.learnLists(identity, chatId, held, shown, input.kept);
      if (held.size > 0) keys.set(chatId, held);
    }
    return { keys, failed, waiting, unvouched, locked: false };
  }

  /**
   * Decides which opened keys join the ones this device already trusts (`held`, which it adds to),
   * and answers what became of the rest. Opening a key only proves who sealed it. To be trusted it
   * must also belong to this chat's line of keys:
   *
   * - each key carries a link only someone holding the chat's previous key could compute. A key
   *   older than one this device trusts is trusted when the nearest trusted key above links to
   *   it; a newer one, when it links to the nearest trusted key below. (Not every epoch has a
   *   key: one that someone left is skipped.)
   * - a key not linked must be the chat's current key, newer than any this device holds, made for
   *   exactly the people the chat shows, by one of them. On a device that holds none, that is how
   *   a new device, or someone just added, starts; the keys before it then follow by their links.
   *   On a device that does, its maker must also be someone the newest trusted key was made for:
   *   they brought me back to the chat, or started it again after a key that did not open. Made
   *   by anyone else it may be the server's own account, put in the list and given an epoch out of
   *   order so that no link is missed, so it is left to the person (`Candidate` in the answer);
   * - any other key in the epoch right next to a trusted one is not of this line.
   *
   * The current key must be for the people shown however it arrived. One that is not waits (the
   * member list may be a moment behind) and is never used meanwhile.
   */
  private admit(
    chatId: string,
    candidates: Map<number, Candidate>,
    held: Map<number, HeldKey>,
    currentEpoch: number | null,
    shown: readonly string[],
    admitted: (epoch: number, candidate: Candidate) => void,
  ): Map<number, 'wait' | 'refuse' | Candidate> {
    const out = new Map<number, 'wait' | 'refuse' | Candidate>();
    const forShown = (key: HeldKey) => shown.includes(key.by) && key.members === this.digestOf(shown);
    let moved = true;
    while (moved && candidates.size > 0) {
      moved = false;
      for (const epoch of [...candidates.keys()].sort((a, b) => a - b)) {
        const candidate = candidates.get(epoch)!;
        const { key } = candidate;
        const epochs = [...held.keys()];
        const below = Math.max(0, ...epochs.filter((e) => e < epoch));
        const above = Math.min(Infinity, ...epochs.filter((e) => e > epoch));
        const current = epoch === currentEpoch;
        // With a trusted key above, only that key can vouch for this one: linking to an older key
        // is something anyone who was ever in the chat can arrange.
        const linked =
          above < Infinity
            ? this.crypto.linksTo(held.get(above)!.link, key.key, { chatId, epoch: above })
            : below > 0 && this.crypto.linksTo(key.link, held.get(below)!.key, { chatId, epoch });
        // Whether it may start the line again without a link: by its maker, not by what is shown.
        const newest = above === Infinity ? held.get(below) : undefined;
        const starts = above === Infinity && (!newest || (!candidate.firstUse && !!this.listOf(newest, held, shown)?.includes(key.by)));
        let verdict: 'admit' | 'wait' | 'refuse' | 'ask';
        if (linked) verdict = current && !forShown(key) ? 'wait' : 'admit';
        else if (starts) verdict = current && forShown(key) ? 'admit' : 'wait';
        else if (above === epoch + 1 || (newest && below === epoch - 1)) verdict = 'refuse';
        else verdict = newest && current && forShown(key) ? 'ask' : 'wait';
        if (verdict === 'wait') continue;
        candidates.delete(epoch);
        moved = true;
        if (verdict === 'refuse' || verdict === 'ask') {
          out.set(epoch, verdict === 'ask' ? candidate : 'refuse');
          continue;
        }
        held.set(epoch, key);
        admitted(epoch, candidate);
      }
    }
    // What is left has nothing trusted to link to. The current key may yet be admitted when the
    // member list catches up; a key from the middle of nowhere will not be.
    for (const epoch of candidates.keys()) out.set(epoch, currentEpoch === null || epoch === currentEpoch ? 'wait' : 'refuse');
    return out;
  }

  /** Whether the people a chat shows are me and the one other person its ID was worked out from. */
  private isPair(chatId: string, shown: readonly string[], me: string): boolean {
    if (shown.length !== 2 || !shown.includes(me) || shown[0] === shown[1]) return false;
    const id = `dm\n${[...shown].sort().join('\n')}`;
    let derivedId = this.digestCache.get(id);
    if (derivedId === undefined) {
      try {
        derivedId = this.crypto.dmId(shown[0]!, shown[1]!);
      } catch {
        derivedId = '';
      }
      this.digestCache.set(id, derivedId);
    }
    return derivedId === chatId;
  }

  /** The digest a key made for exactly these people carries. */
  private digestOf(dids: readonly string[]): string {
    const id = [...dids].sort().join('\n');
    let digest = this.digestCache.get(id);
    if (digest === undefined) {
      try {
        digest = this.crypto.membersDigest(dids);
      } catch {
        digest = '';
      }
      if (this.digestCache.size > 500) this.digestCache.clear();
      this.digestCache.set(id, digest);
    }
    return digest;
  }

  /**
   * Gives each trusted key of a chat the list of people it was made for, when one is at hand whose
   * digest is the one sealed into it, and keeps that list with the key on this device. The people
   * shown are tried for every key; for the newest, also lists put together with the people other
   * keys were made for (`listOf`). Keys kept before lists were kept get theirs this way.
   */
  private learnLists(identity: Identity, chatId: string, held: Map<number, HeldKey>, shown: readonly string[], kept: KeptKeys): void {
    if (held.size === 0) return;
    const newest = Math.max(...held.keys());
    const matchesShown = (key: HeldKey) => shown.length > 0 && this.digestOf(shown) === key.members;
    for (const [epoch, key] of held) {
      if (key.dids) continue;
      const dids = epoch === newest ? this.listOf(key, held, shown) : matchesShown(key) ? [...shown] : null;
      if (!dids) continue;
      held.set(epoch, { ...key, dids });
      const id = `${chatId}#${epoch}`;
      const entry = this.unkept.get(id) ?? kept.sealed.get(id);
      if (!entry || entry.dids) continue;
      this.unkept.set(id, { ...entry, dids });
      void Promise.resolve().then(() => this.flushKept(identity.did));
    }
  }

  /**
   * The people `key` was made for: its own list, or one put together from the people shown and
   * those the chat's other keys were made for, whose digest is the one sealed into `key`. Whoever
   * supplied the names, a list with that digest is the true one. Null when nothing at hand matches.
   */
  private listOf(key: HeldKey, held: ReadonlyMap<number, HeldKey>, shown: readonly string[]): readonly string[] | null {
    if (key.dids) return key.dids;
    const known = new Set<string>();
    for (const other of held.values()) for (const did of other.dids ?? []) if (!shown.includes(did)) known.add(did);
    const extra = [...known];
    for (const dids of [shown, ...extra.map((did) => [...shown, did]), [...shown, ...extra]]) {
      if (dids.length > 0 && this.digestOf(dids) === key.members) return [...dids];
    }
    return null;
  }

  /**
   * Who a chat's next key may be sealed to when it is built on `previous`, the newest key this
   * device trusts, and not on a current key made for the people shown: the people shown, if every
   * one of them was among those `previous` was made for (and, in a direct message, if they are its
   * pair). Anyone else in the list is someone this device has no reason to give the key to: the
   * server can put a name in the list, but only a person in the chat can add one to a key.
   */
  private nextFrom(chatId: string, previous: HeldKey, held: ReadonlyMap<number, HeldKey>, shown: string[]): string[] | ChatError {
    if (chatId.startsWith(DM_PREFIX) && !this.isPair(chatId, shown, this.session.myDid ?? '')) {
      return new ChatError('untrusted', 'This chat is shown with people it is not between, so this device will not give it a new key. Nothing was sent.');
    }
    const before = this.listOf(previous, held, shown);
    if (!before) {
      return new ChatError('untrusted', "This device cannot tell who this chat's last key was made for, so it will not make the next one. Someone else in the chat can. Nothing was sent.");
    }
    if (shown.some((did) => !before.includes(did))) {
      return new ChatError('untrusted', 'Someone is shown in this chat who was not in it when its key last changed, so this device will not give them the key. Nothing was sent.');
    }
    return [...shown];
  }

  private unwrapCached(cacheKey: string, wrapped: string, me: Identity, wrapper: PublicIdentity, ctx: EpochContext): OpenedKey | null {
    let key = this.unwrapCache.get(cacheKey);
    if (key === undefined) {
      try {
        key = this.crypto.unwrap(wrapped, me, wrapper, ctx);
      } catch {
        key = null;
      }
      this.unwrapCache.set(cacheKey, key);
    }
    return key;
  }

  private selfOf(identity: Identity): PublicIdentity {
    if (this.selfCache?.secretKey !== identity.secretKey) {
      this.selfCache = { secretKey: identity.secretKey, self: { did: identity.did, publicKey: this.crypto.publicKeyOf(identity.secretKey) } };
    }
    return this.selfCache.self;
  }

  /**
   * Keeps a trusted chat key on this device, sealed to my own key. Two things depend on it. A
   * `chat_key` row opens only with the public key of whoever sealed it, so without a copy, someone
   * replacing their key (they forgot their passphrase) would cost me every epoch they had sealed
   * for me. And it is this device's memory of the chat: the keys the next one must link to, and
   * the epoch the chat may not go back behind. Sealed to myself, the copy is useless without my
   * private key, so it can live in ordinary storage.
   */
  private keep(identity: Identity, self: PublicIdentity, id: string, ctx: EpochContext, key: HeldKey): void {
    if (this.unkept.has(id)) return;
    let sealed: string;
    try {
      sealed = this.crypto.sealForKeeping(key, identity, ctx);
    } catch {
      return;
    }
    this.unwrapCache.set(`kept:${self.publicKey}:${id}:${sealed}`, { key: key.key, members: key.members, link: key.link });
    this.unkept.set(id, key.dids ? { sealed, by: key.by, dids: key.dids } : { sealed, by: key.by });
    // After the store computation this was called from, not inside it.
    void Promise.resolve().then(() => this.flushKept(identity.did));
  }

  private flushKept(did: string): void {
    const current = peek(this.kept);
    if (current.did !== did || this.unkept.size === 0) return;
    const sealed = new Map([...current.sealed, ...this.unkept]);
    this.unkept = new Map();
    this.kept.set({ did, sealed });
    const json = JSON.stringify(Object.fromEntries([...sealed].map(([id, value]) => [id, { s: value.sealed, by: value.by, ...(value.dids ? { m: value.dids } : {}) }])));
    // One write at a time, in order, so an older snapshot never lands on top of a newer one.
    this.keptWrite = this.keptWrite
      .then(() => this.platform.storage.set(keptChatKeysName(did), json))
      .catch(() => undefined); // Still held in memory; the next key opened writes the whole set again.
  }

  private async loadKept(did: string): Promise<void> {
    this.keptLoadingFor = did;
    const sealed = new Map<string, KeptKey>();
    try {
      const parsed: unknown = JSON.parse((await this.platform.storage.get(keptChatKeysName(did))) ?? '{}');
      if (parsed && typeof parsed === 'object') {
        for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!value || typeof value !== 'object') continue;
          const { s, by, m } = value as { s?: unknown; by?: unknown; m?: unknown };
          if (typeof s !== 'string' || typeof by !== 'string') continue;
          const dids = Array.isArray(m) && m.every((did) => typeof did === 'string') ? (m as string[]) : undefined;
          sealed.set(id, dids ? { sealed: s, by, dids } : { sealed: s, by });
        }
      }
    } catch {
      // A damaged or unreadable set starts over; the rows refill it.
    }
    if (this.keptLoadingFor === did) this.kept.set({ did, sealed });
  }

  /**
   * Remembers a public key as the one this device trusts for a person, if it has none for them
   * yet. Called from store computations, so the write waits until they are done.
   */
  private notePin(did: string, publicKey: string): void {
    if (this.unpinned.has(did)) return;
    this.unpinned.set(did, publicKey);
    void Promise.resolve().then(() => {
      const noted = this.unpinned;
      this.unpinned = new Map();
      for (const [who, key] of noted) this.keys.noteKey(who, key);
    });
  }

  private decryptRow(row: ChatMessageRow, ring: KeyRing, ringReady: boolean): ChatMessageBody {
    if (row.deleted || !row.ciphertext) return { kind: 'deleted' };
    const key = ring.keys.get(row.chatId)?.get(row.epoch)?.key;
    const keyId = `${row.chatId}#${row.epoch}`;
    if (!key && !ring.locked && (!ringReady || ring.waiting.has(keyId))) return { kind: 'pending' };
    const cached = this.decryptCache.get(row.id);
    // A cached "no key" result is retried once a key exists (below); pending results are never cached.
    if (cached && cached.ciphertext === row.ciphertext && (cached.hadKey || !key)) return cached.body;
    let body: ChatMessageBody;
    if (!key) {
      body = { kind: 'undecryptable', reason: ring.locked ? 'locked' : ring.failed.has(keyId) ? 'corrupt' : 'noKey' };
    } else {
      try {
        body = { kind: 'message', payload: this.crypto.decryptMessage({ nonce: row.nonce, ciphertext: row.ciphertext }, key, { chatId: row.chatId, epoch: row.epoch, senderDid: row.senderDid }) };
      } catch {
        body = { kind: 'undecryptable', reason: 'corrupt' };
      }
    }
    this.decryptCache.set(row.id, { ciphertext: row.ciphertext, hadKey: !!key, body });
    return body;
  }

  private summarize(
    chat: ChatRow,
    allMembers: readonly ChatMemberRow[],
    ring: KeyRing,
    ringReady: boolean,
    me: string | null,
    users: PeopleMap,
    last: readonly ChatMessageRow[],
    /** The public keys this device trusts, or null until they are read. */
    known: ReadonlyMap<string, string> | null,
    /** The end of a timed mute still running, or 0. */
    mutedUntil: number,
  ): ChatSummary {
    const kind = chat.kind === 'dm' ? 'dm' : 'group';
    const members = allMembers
      .filter((m) => m.chatId === chat.id)
      .map((m) => ({ did: m.memberDid, person: personFrom(m.memberDid, users.get(m.memberDid)), role: chatRole(m.role), joinedAt: m.joinedAt, isMe: m.memberDid === me }))
      .sort((a, b) => Number(b.isMe) - Number(a.isMe) || a.person.displayName.localeCompare(b.person.displayName));
    const mine = allMembers.find((m) => m.chatId === chat.id && m.memberDid === me) ?? null;
    const others = members.filter((m) => !m.isMe);
    const other = kind === 'dm' ? (others[0]?.person ?? null) : null;

    let titleStatus: TitleStatus = 'none';
    let title = '';
    if (kind === 'group' && chat.title) {
      // After someone leaves, the chat is at an epoch with no key yet, and after an ordinary member
      // supplies one the name stays under the key it was written with.
      const titleEpoch = titleEpochOf(chat);
      const cacheKey = `${chat.id}#${titleEpoch}#${chat.title}`;
      const key = ring.keys.get(chat.id)?.get(titleEpoch)?.key;
      const cached = this.titleCache.get(cacheKey);
      if (cached) ({ status: titleStatus, title } = cached);
      else if (!key) titleStatus = 'locked'; // Covers "still loading" too: the UI shows the member names meanwhile.
      else {
        try {
          title = this.crypto.decryptTitle(chat.title, key, { chatId: chat.id, epoch: titleEpoch }).trim();
          titleStatus = title ? 'ok' : 'none';
        } catch {
          titleStatus = 'undecryptable';
        }
        this.titleCache.set(cacheKey, { status: titleStatus, title });
      }
    }
    if (titleStatus !== 'ok') {
      const names = others.map((m) => m.person.displayName);
      title = kind === 'dm' ? (other?.displayName ?? 'Chat') : names.length === 0 ? 'Just you' : names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`;
    }

    const newest = [...last].filter((r) => r.chatId === chat.id).sort((a, b) => b.seq - a.seq)[0];
    let lastMessage: ChatSummary['lastMessage'] = null;
    if (newest) {
      const body = this.decryptRow(newest, ring, ringReady);
      const preview =
        body.kind === 'message'
          ? previewOf(body.payload)
          : body.kind === 'deleted'
            ? 'Message deleted'
            : body.kind === 'pending' || body.reason === 'locked'
              ? 'Encrypted message'
              : 'Message could not be decrypted';
      lastMessage = { sender: personFrom(newest.senderDid, users.get(newest.senderDid)), isMine: newest.senderDid === me, preview, createdAt: newest.createdAt };
    }
    const lastReadSeq = Math.max(mine?.lastReadSeq ?? 0, mine?.joinedSeq ?? 0);
    const myRole = mine ? chatRole(mine.role) : null;
    const changedKeys: Person[] = [];
    if (known) {
      for (const { person } of others) {
        if (!person.e2eePublicKey) continue;
        const trusted = known.get(person.did);
        if (!trusted) this.notePin(person.did, person.e2eePublicKey);
        else if (trusted !== person.e2eePublicKey) changedKeys.push(person);
      }
    }
    // Said in the chat, not only when a send fails: a device also refuses on its own, unasked, when
    // it would otherwise supply a key someone left behind.
    const standing = ringReady && !ring.locked ? this.standingOf(chat, allMembers, ring) : null;
    const keyProblem = standing?.status === 'refused' ? standing.error.message.replace(/ Nothing was sent\.$/, '') : null;
    const unknown = standing?.status === 'refused' ? standing.unknown : undefined;
    return {
      id: chat.id,
      kind,
      title,
      titleStatus,
      members,
      other,
      myRole,
      canManage: kind === 'group' && (myRole === 'owner' || myRole === 'admin'),
      changedKeys,
      keyProblem,
      unknownKey: unknown ? { epoch: unknown.epoch, from: personFrom(unknown.key.by, users.get(unknown.key.by)) } : null,
      keyEpoch: chat.keyEpoch,
      messageSeq: chat.messageSeq,
      lastMessageAt: chat.lastMessageAt,
      createdAt: chat.createdAt,
      lastReadSeq,
      unread: Math.max(0, chat.messageSeq - lastReadSeq),
      muted: (mine?.muted ?? false) || mutedUntil > 0,
      mutedUntil,
      lastMessage,
    };
  }

  private putPending(p: PendingMessage): void {
    this.pending.update((map) => new Map(map).set(p.clientId, p));
  }

  private patchPending(clientId: string, patch: Partial<PendingMessage>): void {
    this.pending.update((map) => {
      const p = map.get(clientId);
      if (!p) return map;
      return new Map(map).set(clientId, { ...p, ...patch });
    });
  }

  private getPending(clientId: string): PendingMessage | undefined {
    let out: PendingMessage | undefined;
    this.pending.subscribe((m) => (out = m.get(clientId)))();
    return out;
  }

  /** Uploads any files, encrypts under the current epoch, and sends; rebuilds on an epoch change. */
  private async deliver(clientId: string): Promise<void> {
    const initial = this.getPending(clientId);
    if (!initial) return;
    const chatId = initial.chatId;
    try {
      const me = this.keys.requireIdentity();
      if (initial.files.length > 0) {
        const media = await this.uploadFiles(chatId, initial.files, (fraction) => this.patchPending(clientId, { progress: fraction }));
        // Once uploaded, the files are part of the payload and a retry does not upload them again.
        this.patchPending(clientId, { payload: { ...initial.payload, media }, files: [], progress: null });
      }
      for (let attempt = 0; attempt < ROTATION_ATTEMPTS; attempt++) {
        const p = this.getPending(clientId);
        if (!p) return;
        const { chat, key } = await this.usable(chatId);
        const encrypted = this.crypto.encryptMessage(p.payload, key.key, { chatId, epoch: chat.keyEpoch, senderDid: me.did });
        try {
          await this.hub.call('send_chat_message', { chatId, epoch: chat.keyEpoch, nonce: encrypted.nonce, ciphertext: encrypted.ciphertext, clientId });
          this.discard(clientId);
          return;
        } catch (error) {
          if (!(await this.moved(chatId, chat.keyEpoch))) throw error;
        }
      }
      throw new ChatError('conflict', 'The chat kept changing while sending. Try again.');
    } catch (error) {
      this.patchPending(clientId, { status: 'failed', error: sendFailure(error), progress: null });
      throw error;
    }
  }

  private async uploadFiles(chatId: string, files: PickedFile[], onProgress: (fraction: number) => void): Promise<EncryptedMediaRef[]> {
    const refs: EncryptedMediaRef[] = [];
    const total = files.reduce((n, f) => n + Math.max(1, f.size), 0);
    let done = 0;
    for (const original of files) {
      let file: PickedFile = original;
      let width: number | undefined;
      let height: number | undefined;
      const kind = mediaKindForMime(original.type);
      if (!kind) throw new ChatError('invalid', `${original.name}: This kind of file cannot be attached.`);
      const plan = planEncryptedUpload(original.type, original.size);
      if (plan.action === 'reject') throw new ChatError('invalid', `${original.name}: ${plan.reason}`);
      if (plan.action === 'compress') {
        const shrunk = await this.platform.shrinkImage(original, { maxBytes: LIMITS.attachmentMaxBytes, maxDimension: IMAGE_MAX_DIMENSION }).catch((error: unknown) => {
          // A photo small enough to send is held back all the same: sent as it is, it would take
          // the place it was taken with it. (A browser that is not Safari cannot read HEIC.)
          if (original.size > LIMITS.attachmentMaxBytes) throw error;
          throw new ChatError('invalid', `${original.name} could not be read on this device, so where it was taken could not be removed from it. Save it as a JPEG and send that.`);
        });
        if (shrunk.size > LIMITS.attachmentMaxBytes) {
          throw new ChatError('invalid', `${original.name} could not be made smaller than ${formatBytes(LIMITS.attachmentMaxBytes)}.`);
        }
        file = shrunk;
        width = shrunk.width;
        height = shrunk.height;
      }
      const bytes = await file.bytes();
      const encrypted = await this.crypto.encryptFile(bytes);
      const base = done;
      const { id } = await this.session.api.uploadEncrypted(encrypted.ciphertext, { chatId, kind }, ({ sent, total: t }) =>
        onProgress(Math.min(1, (base + (t > 0 ? (sent / t) * file.size : 0)) / total)),
      );
      // A re-encoded photo goes by its new name: `IMG_0001.HEIC` that holds a WebP opens nowhere once saved.
      const ref: EncryptedMediaRef = { id, kind, mime: file.type || original.type, size: bytes.length, name: file.name || original.name, key: encrypted.key, nonce: encrypted.nonce };
      if (width) ref.width = width;
      if (height) ref.height = height;
      if (kind === 'image') {
        try {
          const thumb = await this.platform.shrinkImage(file, { maxBytes: THUMB_MAX_BYTES, maxDimension: THUMB_DIMENSION });
          const thumbEncrypted = await this.crypto.encryptFile(await thumb.bytes());
          const uploaded = await this.session.api.uploadEncrypted(thumbEncrypted.ciphertext, { chatId, kind: 'image' });
          // The image's own size is stated only when it is known, which is when it was shrunk.
          // The thumbnail's is not it; apps lay out from `thumb` and need nothing more.
          ref.thumb = { id: uploaded.id, key: thumbEncrypted.key, nonce: thumbEncrypted.nonce, width: thumb.width, height: thumb.height };
        } catch {
          // A missing thumbnail only means the UI downloads the full image to show it.
        }
      }
      refs.push(ref);
      done += Math.max(1, original.size);
      onProgress(Math.min(1, done / total));
    }
    return refs;
  }

  /**
   * Gives the chat its next key, for `keyEpoch + 1`: sealed to exactly `nextMembers(current)`,
   * linked to the chat's last key, with the title re-encrypted under it. If another change landed
   * first, the server refuses our epoch; we wait for theirs to arrive and rebuild on top of it.
   *
   * `only` narrows when this applies: `group` for adding and removing people, `keyless` to supply
   * a missing key and otherwise do nothing.
   */
  private async rotate(
    chatId: string,
    only: 'group' | 'keyless' | 'any',
    nextMembers: (current: string[]) => string[],
    apply: (call: { chatId: string; newEpoch: number; title: string; keys: { did: string; wrappedKey: string }[] }) => Promise<void>,
  ): Promise<void> {
    const me = this.keys.requireIdentity();
    for (let attempt = 0; attempt < ROTATION_ATTEMPTS; attempt++) {
      const basis = await this.basis(chatId);
      const { chat, previous } = basis;
      if (only === 'group' && chat.kind !== 'group') throw new ChatError('notAllowed', 'People can be added to or removed from group chats only.');
      if (only === 'keyless' && basis.keyed) return;
      const next = [...new Set(nextMembers(basis.members))];
      // Only an owner or admin names a chat; from anyone else the server keeps the title as it is.
      // A name that does not decrypt is dropped rather than block the change (removing whoever
      // made it unreadable, say): an owner or admin can name the chat again.
      let title: string | null = null;
      const titleKey = chat.title && basis.manager ? (basis.titleKey ?? (await this.arriving(chatId, titleEpochOf(chat)))) : null;
      if (titleKey) {
        try {
          title = this.crypto.decryptTitle(chat.title, titleKey.key, { chatId, epoch: titleEpochOf(chat) });
        } catch {
          title = null;
        }
      }
      const identities = await this.publicIdentities(next);
      const newEpoch = chat.keyEpoch + 1;
      const newKey = this.crypto.newChatKey();
      const newCtx = { chatId, epoch: newEpoch };
      const call = {
        chatId,
        newEpoch,
        title: title ? this.crypto.encryptTitle(title, newKey, newCtx) : '',
        keys: this.crypto.wrapForMembers(newKey, me, identities, newCtx, previous.key),
      };
      try {
        await apply(call);
        return;
      } catch (error) {
        if (!(await this.moved(chatId, chat.keyEpoch))) throw error;
      }
    }
    throw new ChatError('conflict', 'The chat kept changing. Try again.');
  }

  /** An older key this device does not hold, after a moment for it to arrive if it still may (a new device). */
  private async arriving(chatId: string, epoch: number): Promise<HeldKey | null> {
    const ring = await waitFor(this.keyRing, (s) => s.status === 'ready' && !s.data.waiting.has(`${chatId}#${epoch}`), KEY_WAIT_MS).catch(() => null);
    return ring?.data.keys.get(chatId)?.get(epoch) ?? null;
  }

  /**
   * A new key for the people already in the chat. `renew` makes one even though the chat has one,
   * to re-seal it for somebody whose own key changed; otherwise only a missing key is supplied.
   */
  private rekey(chatId: string, renew: boolean): Promise<void> {
    const running = this.rekeying.get(chatId);
    if (running) return running;
    const run = this.rotate(chatId, renew ? 'any' : 'keyless', (current) => current, (call) => this.hub.call('rekey_chat', call)).finally(() => this.rekeying.delete(chatId));
    this.rekeying.set(chatId, run);
    return run;
  }

  /**
   * Someone left this chat knowing its key, so the server moved it to an epoch nobody has a key
   * for. Whoever remains and holds the last key supplies the next one; this device does, after a
   * short wait of its own length, if nobody has by then.
   */
  private noticeKeyless(chat: ChatRow, ring: KeyRing): void {
    const keyed = keyedEpochOf(chat);
    const id = `${chat.id}#${chat.keyEpoch}`;
    if (ring.locked || keyed >= chat.keyEpoch || !ring.keys.get(chat.id)?.has(keyed) || this.rekeysTried.has(id)) return;
    this.rekeysTried.add(id);
    setTimeout(() => void this.rekey(chat.id, false).catch(() => undefined), REKEY_DELAY_MS + Math.random() * REKEY_SPREAD_MS);
  }

  /** After I accept someone's new key: seals every chat I share with them again, so they can read on. */
  private async reseal(did: string): Promise<void> {
    if (!this.keys.identity()) return;
    try {
      const [chats, members] = await Promise.all([
        waitFor(this.chatsRows, (s) => s.status === 'ready', KEY_WAIT_MS),
        waitFor(this.memberRows, (s) => s.status === 'ready', KEY_WAIT_MS),
      ]);
      for (const chat of chats.data) {
        if (!members.data.some((m) => m.chatId === chat.id && m.memberDid === did)) continue;
        // Best effort: a chat that cannot be re-sealed now is re-sealed by its next membership change.
        await this.rekey(chat.id, true).catch(() => undefined);
      }
    } catch {
      // Not connected; the chats stay as they are.
    }
  }

  /**
   * The public keys to seal a chat key to. Refuses anyone whose published key is not the one this
   * device first saw for them: the server publishes the keys, so a changed one is either the
   * person starting over or somebody standing in for them, and only the person can say which.
   */
  private async publicIdentities(dids: string[]): Promise<{ did: string; publicKey: string }[]> {
    const rows = await this.people.fetch(dids);
    const me = this.keys.identity();
    const missing: string[] = [];
    const changed: string[] = [];
    const out: { did: string; publicKey: string }[] = [];
    for (const did of dids) {
      const key = did === me?.did ? this.selfOf(me).publicKey : (rows.get(did)?.e2eePublicKey ?? '');
      const name = personFrom(did, rows.get(did)).displayName;
      if (!key) missing.push(name);
      else if (did !== me?.did && (await this.keys.checkPin(did, key)).changed) changed.push(name);
      else out.push({ did, publicKey: key });
    }
    if (missing.length) {
      throw new ChatError('noPublicKey', `${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} not set up encrypted chat yet, so they cannot be added.`);
    }
    if (changed.length) {
      throw new ChatError(
        'keyChanged',
        `${changed.join(', ')} ${changed.length === 1 ? 'has' : 'have'} a different encryption key than this device remembers. Compare safety numbers with them and accept the new key first.`,
      );
    }
    return out;
  }

  /**
   * Where a chat stands, from what this device holds and what the server shows: `ok` with the key
   * to send under, `keyless` when someone left and the next key is for whoever remains to supply,
   * `refused` when what the server shows cannot be right, and `wait` while things are arriving.
   */
  private standing(chatId: string): Readable<Standing> {
    return derived([this.chatsRows, this.memberRows, this.keyRing], ([chats, members, ring]): Standing => {
      if (chats.status === 'loading') return { status: 'wait', epoch: null, mismatch: false };
      const chat = chats.data.find((c) => c.id === chatId);
      if (!chat) return { status: 'refused', epoch: null, error: new ChatError('notAllowed', 'You are not in this chat.') };
      if (ring.status !== 'ready' || members.status !== 'ready') return { status: 'wait', epoch: chat.keyEpoch, mismatch: false };
      return this.standingOf(chat, members.data, ring.data);
    });
  }

  /** `standing`, once the chat, its members and the key ring have all arrived. */
  private standingOf(chat: ChatRow, allMembers: readonly ChatMemberRow[], ring: KeyRing): Standing {
    const chatId = chat.id;
    const epoch = chat.keyEpoch;
    const held = ring.keys.get(chatId) ?? new Map<number, HeldKey>();
    const newest = Math.max(0, ...held.keys());
    const keyed = keyedEpochOf(chat);
    if (keyed < newest || keyed > epoch) {
      // Whoever was removed since still holds the older key: going back to it lets them read on.
      return { status: 'refused', epoch, error: new ChatError('untrusted', 'This chat is being offered an older key than this device has already used. Nothing was sent.') };
    }
    const shownRows = allMembers.filter((m) => m.chatId === chatId);
    const shown = shownRows.map((m) => m.memberDid);
    const role = shownRows.find((m) => m.memberDid === this.session.myDid)?.role;
    const footing: Footing = { chat, titleKey: held.get(titleEpochOf(chat)) ?? null, manager: chat.kind === 'group' && (role === 'owner' || role === 'admin') };
    const fromNewest = (previous: HeldKey, previousEpoch: number): Standing => {
      const next = this.nextFrom(chatId, previous, held, shown);
      if (next instanceof ChatError) return { status: 'refused', epoch, error: next };
      return { status: 'keyless', epoch, previous, previousEpoch, members: next, ...footing };
    };
    const key = held.get(keyed);
    if (!key) {
      const unvouched = ring.unvouched.get(chatId);
      const unknown = unvouched?.epoch === keyed ? unvouched : undefined;
      if (!unknown && !ring.failed.has(`${chatId}#${keyed}`)) return { status: 'wait', epoch, mismatch: false };
      // A key that does not open was given by someone in the chat (the server cannot make one), and
      // would otherwise leave it unusable for good. Its owner and admins start again from the
      // newest key they trust, for the people it was made for, and can then remove whoever did it.
      const again = footing.manager && newest > 0 ? fromNewest(held.get(newest)!, newest) : null;
      if (again && (again.status !== 'refused' || !unknown)) return again;
      if (unknown) {
        const error = new ChatError(
          'untrusted',
          'This chat has a new key from someone who was not in it when this device last had its key. That is expected if they added you back. If not, ask the others about them before you use it. Nothing was sent.',
        );
        return { status: 'refused', epoch, error, unknown };
      }
      return {
        status: 'refused',
        epoch,
        error: new ChatError('keyUnavailable', "The key for this chat could not be opened on this device, or is not one it can trust. The chat's owner or an admin can give it a new one by sending a message."),
      };
    }
    if (keyed < epoch) return fromNewest(key, keyed);
    // Checked again here, not only when the key was first trusted: the list may have changed since.
    if (!shown.includes(key.by) || key.members !== this.digestOf(shown)) return { status: 'wait', epoch, mismatch: true };
    return { status: 'ok', epoch, key, members: shown, ...footing };
  }

  /**
   * Takes the key of `ChatSummary.unknownKey`, on the word of the person using this device: they
   * know who made it. `epoch` is the one they were shown, so what they accept is what they saw.
   */
  async acceptNewKey(chatId: string, epoch: number, from: string): Promise<void> {
    const identity = this.keys.requireIdentity();
    const ring = await waitFor(this.keyRing, (s) => s.status === 'ready' && !s.data.locked, KEY_WAIT_MS);
    const asked = ring.data.unvouched.get(chatId);
    if (!asked || asked.epoch !== epoch || asked.key.by !== from) throw new ChatError('conflict', 'This chat has changed since. Look again before you use its key.');
    if (asked.firstUse) this.notePin(asked.key.by, asked.sealerKey);
    this.keep(identity, this.selfOf(identity), `${chatId}#${epoch}`, { chatId, epoch }, asked.key);
  }

  /** The chat's current key, once this device may send under it. Supplies the key if someone leaving left the chat without one. */
  private async usable(chatId: string): Promise<{ chat: ChatRow; key: HeldKey }> {
    this.keys.requireIdentity();
    const standing = this.standing(chatId);
    let now = await this.settled(standing);
    if (now.status === 'keyless') {
      await this.rekey(chatId, false).catch(() => undefined);
      now = await lastWithin(standing, (s) => s.status === 'ok' || s.status === 'refused', KEY_WAIT_MS);
    }
    if (now.status === 'ok') return { chat: now.chat, key: now.key };
    throw this.unsettled(now);
  }

  /** What the chat's next key is built on. */
  private async basis(chatId: string): Promise<Basis> {
    this.keys.requireIdentity();
    const standing = this.standing(chatId);
    const now = await this.settled(standing);
    const footing = (s: Footing): Footing => ({ chat: s.chat, titleKey: s.titleKey, manager: s.manager });
    if (now.status === 'ok') return { ...footing(now), members: now.members, previous: now.key, previousEpoch: now.epoch, keyed: true };
    if (now.status === 'keyless') return { ...footing(now), members: now.members, previous: now.previous, previousEpoch: now.previousEpoch, keyed: false };
    throw this.unsettled(now);
  }

  /** A chat's standing once everything it depends on has arrived, or what it is when the wait runs out. */
  private async settled(standing: Readable<Standing>): Promise<Standing> {
    const first = await lastWithin(standing, (s) => s.status !== 'wait' || s.mismatch, KEY_WAIT_MS);
    if (first.status !== 'wait' || !first.mismatch) return first;
    return lastWithin(standing, (s) => s.status !== 'wait', MISMATCH_WAIT_MS);
  }

  private unsettled(standing: Standing): ChatError {
    if (standing.status === 'refused') return standing.error;
    if (standing.status === 'wait' && standing.mismatch) {
      return new ChatError('untrusted', 'The people shown in this chat are not the people its key was made for. Nothing was sent.');
    }
    if (standing.epoch === null) return new ChatError('failed', 'Encrypted chats are not loaded yet. Check your connection.');
    return new ChatError('keyUnavailable', 'The key for this chat has not reached this device, or could not be opened.');
  }

  /** Whether the chat's epoch is (or within a moment becomes) different from `epoch`: why a call just failed, and the reason to try again. */
  private async moved(chatId: string, epoch: number): Promise<boolean> {
    // Offline, the call failed for that reason; there is no change to wait for.
    if (peek(this.hub.status) !== 'connected') return false;
    try {
      await waitFor(this.standing(chatId), (s) => s.epoch !== null && s.epoch !== epoch, EPOCH_WAIT_MS);
      return true;
    } catch {
      return false;
    }
  }

  private clearMemory(): void {
    this.unwrapCache.clear();
    this.digestCache.clear();
    this.keptLoadingFor = '';
    this.unkept = new Map();
    this.unpinned = new Map();
    this.rekeysTried.clear();
    this.selfCache = null;
    this.kept.set(NO_KEPT_KEYS);
    this.decryptCache.clear();
    this.titleCache.clear();
    this.fileCache.clear();
    this.pending.set(new Map());
  }
}
