/**
 * The media core: who may upload to and read each scope, turning uploads into stored objects and
 * index rows, and the `MediaService` other parts of the API use to reference and delete media.
 *
 * An upload costs the machine disk while it arrives and memory and CPU while it is processed, and
 * anyone signed in can send one. So each cost has a bound here: where the file goes is checked
 * before any of it is kept, a person has a few uploads under way at most, the bytes on disk are
 * counted across everyone as they land, and image and ffmpeg work run in short queues.
 */

import { canReadGroup, canUseChannel, hasPowerIn, isClosed } from '../domain/access.ts';
import { limitReached, requireFileRoom } from '../domain/community.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LIMITS,
  MEDIA_KINDS,
  RAW_PATHS,
  mediaKindForMime,
  planUpload,
  type MediaInfo,
  type MediaKind,
  type MediaRef,
  type MediaStatus,
} from '@dogpark/shared';
import type { MediaCarrier, MediaRow } from '@dogpark/index';
import type { Deps, MediaScope, MediaService } from '../context.ts';
import { ApiError, forbidden, invalid, notFound } from '../errors.ts';
import { stopReading } from '../http/streams.ts';
import { FFMPEG_CONCURRENCY, FFMPEG_MAX_WAITING, JobQueue } from './ffmpeg.ts';
import { readMultipart, type PartSink } from './multipart.ts';
import { imageQueue, processUpload } from './process.ts';
import { SNIFF_BYTES, baseMime, isUndeclared, looksLikeText, sameFamily, sniffMime } from './sniff.ts';
import { createStorage, type MediaStorage } from './storage.ts';

export type MediaBase = Omit<Deps, 'media'>;

export interface MediaOptions {
  storage?: MediaStorage;
  /** Where uploads are spooled while they are processed. Defaults to the OS temp directory. */
  tmpDir?: string;
  /** Overrides of the limits, for tests that should not need 500 MB fixtures. */
  attachmentMaxBytes?: number;
  uploadHardMaxBytes?: number;
  spoolBudgetBytes?: number;
}

/** Most an encrypted upload adds to the file: a format byte and one 16-byte tag per 64 KiB chunk (see `@dogpark/crypto`'s media.ts). */
export const encryptedMaxBytes = (attachmentMax: number): number => attachmentMax + 1 + 16 * (Math.ceil(attachmentMax / 65536) + 1);

const TEXT_FIELD_MAX = 2048;
/**
 * The text fields an upload form may have, each at most once. Anything else is refused as it
 * arrives: the fields are kept in memory, so their number and total are bounded, not only each one.
 */
const TEXT_FIELDS = new Set(['scopeKind', 'scopeId', 'alt']);
/** Bytes of all the text fields together: alt text at its longest, in any script, and the rest. */
const TEXT_FIELDS_MAX_BYTES = 8 * 1024;
const NAME_MAX = 200;
/** Files whose carrier is remembered (`carrierOf`), and how long "carried by nothing" is. */
const CARRIERS_KEPT = 20_000;
const CARRIER_UNKNOWN_MS = 60_000;

export interface MediaCore {
  readonly deps: MediaBase;
  readonly storage: MediaStorage;
  readonly limits: { attachment: number; hard: number; encrypted: number };
  /** Whether `did` may read the file: its scope, and for a group's file the post, comment or message that carries it. */
  canRead(row: MediaRow, did: string): Promise<boolean>;
  sharedBanner(row: MediaRow, token: string): boolean;
  info(row: MediaRow): MediaInfo;
  /** `onReceived` is called once the whole file has arrived, before the work on it starts. */
  upload(did: string, body: ReadableStream<Uint8Array>, boundary: string, onReceived?: () => void, options?: UploadOptions): Promise<MediaInfo>;
  uploadEncrypted(did: string, chatId: string, kind: string, body: ReadableStream<Uint8Array>): Promise<{ id: string }>;
  service: MediaService;
}

export interface UploadOptions {
  /**
   * Whether the `profile` scope may be used. False for a member of another deployment: their
   * profile is at their own app, and a profile file here would be storage nobody counts.
   */
  profile?: boolean;
}

/** Media services made here carry their core, so the routes reuse the same storage and queue. */
const CORE = Symbol('mediaCore');
type ServiceWithCore = MediaService & { [CORE]?: MediaCore };

export function coreOf(service: MediaService): MediaCore | undefined {
  return (service as ServiceWithCore)[CORE];
}

/** One queue per process: the bound is on the machine's CPU, not per service instance. */
const sharedQueue = new JobQueue(FFMPEG_CONCURRENCY, FFMPEG_MAX_WAITING);

/**
 * Bytes of uploads that may be on the machine's disk at once, across everyone. An upload is
 * written to disk as it arrives and stays until it has been processed, and nothing about a request
 * says in advance how big it will turn out, so the bytes are counted as they land. The budget is
 * six of the largest uploads (the Dockerfile says where that disk space comes from).
 */
export const SPOOL_BUDGET_BYTES = 6 * LIMITS.uploadHardMaxBytes;
/** Uploads one person may have under way. `@dogpark/client` sends three at a time. */
export const UPLOADS_PER_PERSON = 4;

/** Per process, like the queues: what they measure is the machine. */
let spooledBytes = 0;
const underWay = new Map<string, number>();

export function createMediaCore(deps: MediaBase, options: MediaOptions = {}): MediaCore {
  const { config, index, secrets, log, now } = deps;
  const storage = options.storage ?? createStorage(config.media);
  const attachment = options.attachmentMaxBytes ?? LIMITS.attachmentMaxBytes;
  const limits = { attachment, hard: options.uploadHardMaxBytes ?? LIMITS.uploadHardMaxBytes, encrypted: encryptedMaxBytes(attachment) };
  const tools = { ffmpeg: config.media.ffmpegPath, ffprobe: config.media.ffprobePath, heifDec: config.media.heifDecPath, queue: sharedQueue, images: imageQueue, limit: attachment };
  const tmpRoot = options.tmpDir ?? tmpdir();
  const spoolBudget = options.spoolBudgetBytes ?? SPOOL_BUDGET_BYTES;

  /**
   * Runs one upload of `did`: refused at once when they have too many under way, and stopped when
   * the bytes it puts on disk (reported through `take`) would pass the budget for everyone.
   */
  async function underway<T>(did: string, job: (take: (bytes: number) => void) => Promise<T>): Promise<T> {
    const mine = underWay.get(did) ?? 0;
    if (mine >= UPLOADS_PER_PERSON) throw new ApiError('RateLimited', 'You have several uploads going already. Wait for one to finish, then try again.');
    underWay.set(did, mine + 1);
    let taken = 0;
    try {
      return await job((bytes) => {
        taken += bytes;
        spooledBytes += bytes;
        if (spooledBytes > spoolBudget) throw new ApiError('RateLimited', 'Lots of large files are arriving right now. Try again in a few minutes.');
      });
    } finally {
      spooledBytes -= taken;
      const left = (underWay.get(did) ?? 1) - 1;
      if (left > 0) underWay.set(did, left);
      else underWay.delete(did);
    }
  }

  /**
   * Which post, comment or channel message carries a group's file. Found once and kept: content
   * never moves, and a file goes when what carried it does. Not found is kept a minute only, since
   * content can reach the index after a file is first asked for.
   */
  const carriers = new Map<string, { carrier: MediaCarrier | null; at: number }>();
  async function carrierOf(row: MediaRow): Promise<MediaCarrier | null> {
    const known = carriers.get(row.id);
    if (known && (known.carrier || now() - known.at < CARRIER_UNKNOWN_MS)) return known.carrier;
    const carrier = (await index.findMediaCarrier(row.scopeId, row.ownerDid, row.id)) ?? null;
    if (carriers.size >= CARRIERS_KEPT) carriers.delete(carriers.keys().next().value!);
    carriers.set(row.id, { carrier, at: now() });
    return carrier;
  }

  /** Whether `did` may see the content carrying a file: not hidden from them, and in a channel they may read. */
  async function mayReadCarrier(row: MediaRow, did: string): Promise<boolean> {
    const group = index.getGroup(row.scopeId);
    const url = RAW_PATHS.media(row.id);
    // A group's own pictures and its events' banners are not in any post.
    if (group && (group.avatarUrl === url || group.bannerUrl === url)) return true;
    if (index.listEvents(row.scopeId).some((event) => event.bannerUrl === url)) return true;
    const carrier = await carrierOf(row);
    if (!carrier) return true;
    // As the views show content: a hidden one only to its author (the file's owner) and to moderators.
    const moderator = () => hasPowerIn(index, row.scopeId, did, 'moderate');
    if (carrier.kind === 'post') {
      const post = await index.getPost(carrier.uri);
      return !post?.hidden || moderator();
    }
    if (carrier.kind === 'comment') {
      const comment = await index.getComment(carrier.uri);
      const post = comment ? await index.getPost(comment.postUri) : undefined;
      return !(comment?.hidden || post?.hidden) || moderator();
    }
    const message = await index.getChannelMessage(carrier.uri);
    if (!message) return true;
    const channel = index.getChannel(message.channelId);
    if (!channel || !canUseChannel(index, channel, did)) return false;
    return !message.hidden || moderator();
  }

  async function canRead(row: MediaRow, did: string): Promise<boolean> {
    if (row.ownerDid === did) return true;
    if (row.scopeKind === 'profile') return true;
    if (row.scopeKind === 'chat') return index.getChatMember(row.scopeId, did) !== undefined;
    if (row.scopeKind === 'group') {
      // A suspended community's groups are closed, files included.
      if (isClosed(index, row.scopeId)) return false;
      const group = index.getGroup(row.scopeId);
      if (group && canReadGroup(index, group, did)) return mayReadCarrier(row, did);
      // Someone who came to one of the group's events by its share link sees that event's banner,
      // and nothing else of the group's.
      const url = RAW_PATHS.media(row.id);
      return index.listEvents(row.scopeId).some((event) => event.bannerUrl === url && index.getRsvp(event.uri, did) !== undefined);
    }
    return false;
  }

  /** Whether `token` is the share link of an event whose banner this file is: the link shows it to whoever holds it. */
  function sharedBanner(row: MediaRow, token: string): boolean {
    if (!token || token.length > 128 || row.scopeKind !== 'group') return false;
    const event = index.getEventByShareToken(token);
    return !!event && event.shareable && event.bannerUrl === RAW_PATHS.media(row.id) && !isClosed(index, event.groupDid);
  }

  function info(row: MediaRow): MediaInfo {
    const ready = row.status === 'ready';
    return {
      id: row.id,
      kind: row.kind as MediaKind,
      mime: row.mime,
      size: row.size,
      width: row.width,
      height: row.height,
      durationMs: row.durationMs,
      name: row.name,
      status: row.status as MediaStatus,
      error: row.error,
      url: ready ? RAW_PATHS.media(row.id) : '',
      thumbUrl: ready && row.thumbKey ? RAW_PATHS.mediaThumb(row.id) : '',
      compressed: row.compressed,
    };
  }

  const newKey = (prefix: string) => `${prefix}/${secrets.randomToken(24)}`;

  async function sha256File(path: string): Promise<string> {
    const hasher = new Bun.CryptoHasher('sha256');
    const reader = Bun.file(path).stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hasher.update(value);
    }
    return hasher.digest('hex');
  }

  function authorizeUpload(did: string, scopeKind: string, scopeId: string, profile: boolean): { kind: 'group' | 'profile'; id: string } {
    if (scopeKind === 'chat') {
      throw invalid('Files in encrypted chats are encrypted on your device and sent through the encrypted upload.');
    }
    if (scopeKind === 'profile') {
      if (!profile) throw forbidden('Files for your profile go to your own app, not to this one.');
      return { kind: 'profile', id: '' };
    }
    if (scopeKind !== 'group') throw invalid('Say where this file will be posted: a group or your profile.');
    if (!scopeId || scopeId.length > 256) throw invalid('Say which group this file is for.');
    if (!index.getGroup(scopeId)) throw notFound('That group');
    if (!index.getMembership(scopeId, did) || isClosed(index, scopeId)) throw forbidden('Only members of this group can attach files to it.');
    return { kind: 'group', id: scopeId };
  }

  /** Decides the stored type and kind from the bytes and the declared type, refusing any disagreement. */
  async function identify(path: string, size: number, declared: string): Promise<{ mime: string; kind: MediaKind }> {
    const head = new Uint8Array(await Bun.file(path).slice(0, SNIFF_BYTES).arrayBuffer());
    const sniffed = sniffMime(head);
    const declaredBase = baseMime(declared);
    if (sniffed) {
      // One picture format named as another (a WebP saved as `.png`, which browsers and phones do
      // often) is let through as what it really is: images are re-encoded before they are stored,
      // so the name gains nothing. Anything else that disagrees is refused.
      const bothImages = mediaKindForMime(declaredBase) === 'image' && mediaKindForMime(sniffed) === 'image';
      if (!isUndeclared(declared) && !sameFamily(declaredBase, sniffed) && !bothImages) {
        throw new ApiError('UnsupportedMedia', 'This file is not what its name or type says it is, so it cannot be attached.');
      }
      // The declared type decides between kinds a container can hold (an `.m4a` is audio in an MP4 box).
      const kind = (!isUndeclared(declared) && mediaKindForMime(declaredBase)) || mediaKindForMime(sniffed);
      if (!kind) throw new ApiError('UnsupportedMedia', 'This kind of file cannot be attached.');
      return { mime: sniffed, kind };
    }
    if ((declaredBase === 'text/plain' || declaredBase === 'text/csv') && looksLikeText(head, size <= SNIFF_BYTES)) {
      return { mime: declaredBase, kind: 'file' };
    }
    throw new ApiError('UnsupportedMedia', 'This kind of file cannot be attached, or its contents could not be recognised.');
  }

  const upload: MediaCore['upload'] = (did, body, boundary, onReceived, options) =>
    underway(did, (take) => receive(did, body, boundary, take, onReceived, options?.profile ?? true));

  async function receive(
    did: string,
    body: ReadableStream<Uint8Array>,
    boundary: string,
    take: (bytes: number) => void,
    onReceived: (() => void) | undefined,
    profile: boolean,
  ): Promise<MediaInfo> {
    const work = await mkdtemp(join(tmpRoot, 'dogpark-upload-'));
    try {
      const fields: Record<string, string> = {};
      const spool = join(work, 'upload');
      let file: { name: string; contentType: string; size: number } | null = null;
      let place: ReturnType<typeof authorizeUpload> | null = null;
      let sink: ReturnType<ReturnType<typeof Bun.file>['writer']> | null = null;
      const seen = new Set<string>();
      let textBytes = 0;

      try {
        await readMultipart(body, boundary, (part): PartSink => {
        if (part.name === 'file' && part.filename !== null) {
          if (file) throw invalid('Attach one file per upload.');
          // Where the file goes comes before the file in the form, and is checked before a byte
          // of it is kept: someone who may not post there does not get to fill the disk first.
          place = authorizeUpload(did, fields.scopeKind ?? '', fields.scopeId ?? '', profile);
          const current = { name: part.filename, contentType: part.contentType, size: 0 };
          file = current;
          const groupDid = place.kind === 'group' ? place.id : null;
          const owner = groupDid ? (deps.communities.communityOf(groupDid)?.id ?? null) : null;
          const uploadMax = owner ? deps.limits.of(owner).uploadBytes : Infinity;
          let checked = false;
          // Bun's FileSink writes synchronously once its buffer fills, so the request stream is
          // consumed as fast as the disk takes it and Bun buffers little of the body in memory.
          const writer = Bun.file(spool).writer({ highWaterMark: 1024 * 1024 });
          sink = writer;
          return {
            async write(chunk) {
              if (!checked) {
                // Before the first byte is kept: is there room for anything new at all?
                checked = true;
                await requireFileRoom(deps, did, groupDid);
              }
              current.size += chunk.length;
              // Stops the read here: the rest of an oversized body is never received.
              if (current.size > limits.hard) {
                throw new ApiError('PayloadTooLarge', `Files over ${Math.round(limits.hard / 1024 / 1024)} MB cannot be uploaded.`);
              }
              if (current.size > uploadMax) throw limitReached({ name: 'uploadBytes', limit: uploadMax, used: current.size });
              take(chunk.length);
              writer.write(chunk);
            },
            async end() {
              await writer.end();
              sink = null;
            },
          };
        }
        const name = part.name;
        if (part.name === 'file') throw invalid('Choose a file to upload.');
        if (!TEXT_FIELDS.has(name) || seen.has(name)) throw invalid('The upload form has fields it should not have. Try again.');
        seen.add(name);
        const decoder = new TextDecoder();
        let value = '';
        return {
          write(chunk) {
            textBytes += chunk.length;
            if (textBytes > TEXT_FIELDS_MAX_BYTES) throw invalid('The upload form is too long.');
            value += decoder.decode(chunk, { stream: true });
            if (value.length > TEXT_FIELD_MAX) throw invalid(`The ${name || 'form'} field is too long.`);
          },
          end() {
            fields[name] = value + decoder.decode();
          },
        };
      });
      } finally {
        // An aborted read leaves the spool file open.
        const open = sink as { end(): unknown } | null;
        if (open) await Promise.resolve(open.end()).catch(() => {});
      }

      const got = file as { name: string; contentType: string; size: number } | null;
      const scope = place as ReturnType<typeof authorizeUpload> | null;
      if (!got || !scope) throw invalid('Choose a file to upload.');
      // Now that the size is known: room for all of it, or for the most it can be once it is stored.
      await requireFileRoom(deps, did, scope.kind === 'group' ? scope.id : null, Math.min(got.size, limits.attachment));
      const { mime, kind } = await identify(spool, got.size, got.contentType);
      const plan = planUpload(mime, got.size);
      if (plan.action === 'reject') {
        throw new ApiError(got.size > limits.attachment ? 'PayloadTooLarge' : 'UnsupportedMedia', plan.reason);
      }
      if (got.size > limits.attachment && kind === 'file') {
        throw new ApiError('PayloadTooLarge', 'Documents over 25 MB cannot be attached.');
      }
      if ((kind === 'video' || kind === 'audio') && !sharedQueue.canAccept()) {
        throw new ApiError('RateLimited', 'Lots of videos are being processed right now. Try again in a few minutes.');
      }
      if (kind === 'image' && !imageQueue.canAccept()) {
        throw new ApiError('RateLimited', 'Lots of photos are being processed right now. Try again in a minute.');
      }

      const row: MediaRow = {
        id: secrets.randomToken(16),
        ownerDid: did,
        scopeKind: scope.kind,
        scopeId: scope.id,
        kind,
        mime,
        size: got.size,
        width: 0,
        height: 0,
        durationMs: 0,
        name: cleanName(got.name),
        status: 'processing',
        error: '',
        encrypted: false,
        storageKey: '',
        thumbKey: '',
        sha256: '',
        compressed: false,
        createdAt: now(),
        alt: cleanAlt(fields.alt ?? ''),
      };
      await index.putMedia(row);
      onReceived?.();

      const stored: string[] = [];
      try {
        const out = await processUpload({ path: spool, mime, kind, size: got.size, work }, tools);
        const sha256 = await sha256File(out.path);
        const storageKey = newKey('o');
        await storage.putFile(storageKey, out.path, out.mime);
        stored.push(storageKey);
        let thumbKey = '';
        if (out.thumbPath) {
          thumbKey = newKey('t');
          await storage.putFile(thumbKey, out.thumbPath, 'image/webp');
          stored.push(thumbKey);
        }
        const ready: MediaRow = {
          ...row,
          mime: out.mime,
          size: out.size,
          width: out.width,
          height: out.height,
          durationMs: out.durationMs,
          status: 'ready',
          storageKey,
          thumbKey,
          sha256,
          compressed: out.compressed,
        };
        await index.putMedia(ready);
        return info(ready);
      } catch (error) {
        for (const key of stored) await storage.delete(key).catch(() => {});
        const message = error instanceof ApiError ? error.message : 'This file could not be processed.';
        await index.putMedia({ ...row, status: 'failed', error: message }).catch((e: unknown) => log.warn('media: could not mark upload failed', { id: row.id, error: String(e) }));
        if (!(error instanceof ApiError)) log.error('media: processing failed', { id: row.id, kind, error: String(error) });
        throw error instanceof ApiError ? error : new ApiError('InternalError', message, { cause: error });
      }
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function uploadEncrypted(did: string, chatId: string, kind: string, body: ReadableStream<Uint8Array>): Promise<{ id: string }> {
    if (!chatId || chatId.length > 128) throw invalid('Say which chat this file is for.');
    if (!(MEDIA_KINDS as readonly string[]).includes(kind)) throw invalid('Say what kind of file this is.');
    if (!index.getChatMember(chatId, did)) throw forbidden('Only members of this chat can send files to it.');
    return underway(did, (take) => receiveEncrypted(did, chatId, kind, body, take));
  }

  async function receiveEncrypted(did: string, chatId: string, kind: string, body: ReadableStream<Uint8Array>, take: (bytes: number) => void): Promise<{ id: string }> {
    await requireFileRoom(deps, did, null);
    const work = await mkdtemp(join(tmpRoot, 'dogpark-upload-'));
    try {
      // To disk, not memory: twenty-five megabytes each adds up across everyone sending at once.
      const spool = join(work, 'upload');
      const writer = Bun.file(spool).writer({ highWaterMark: 1024 * 1024 });
      const hasher = new Bun.CryptoHasher('sha256');
      let size = 0;
      let open = true;
      const reader = body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > limits.encrypted) {
            throw new ApiError(
              'PayloadTooLarge',
              'Files over 25 MB cannot be sent in an encrypted chat, because the server cannot compress what it cannot read.',
            );
          }
          take(value.length);
          hasher.update(value);
          writer.write(value);
        }
        // Awaited here, where a failed write stops the upload instead of storing part of a file.
        await writer.end();
        open = false;
      } finally {
        stopReading(reader);
        if (open) await Promise.resolve(writer.end()).catch(() => {});
      }
      if (size === 0) throw invalid('The file is empty.');
      await requireFileRoom(deps, did, null, size);
      return await keepEncrypted(did, chatId, kind, spool, size, hasher.digest('hex'));
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function keepEncrypted(did: string, chatId: string, kind: string, path: string, size: number, sha256: string): Promise<{ id: string }> {
    const storageKey = newKey('e');
    await storage.putFile(storageKey, path, 'application/octet-stream');
    const row: MediaRow = {
      id: secrets.randomToken(16),
      ownerDid: did,
      scopeKind: 'chat',
      scopeId: chatId,
      kind,
      mime: 'application/octet-stream',
      size,
      width: 0,
      height: 0,
      durationMs: 0,
      name: '',
      status: 'ready',
      error: '',
      encrypted: true,
      storageKey,
      thumbKey: '',
      sha256,
      compressed: false,
      createdAt: now(),
      // Described inside the encrypted payload, where the server cannot read it.
      alt: '',
    };
    try {
      await index.putMedia(row);
    } catch (error) {
      await storage.delete(storageKey).catch(() => {});
      throw error;
    }
    return { id: row.id };
  }

  const service: ServiceWithCore = {
    refsFor(ids: readonly string[], ownerDid: string, scope: MediaScope): MediaRef[] {
      if (ids.length > LIMITS.attachmentsPerItem) throw invalid(`Attach at most ${LIMITS.attachmentsPerItem} files.`);
      if (new Set(ids).size !== ids.length) throw invalid('The same file is attached twice.');
      return ids.map((id) => {
        const row = typeof id === 'string' ? index.getMedia(id) : undefined;
        const usable =
          row &&
          row.ownerDid === ownerDid &&
          row.scopeKind === scope.kind &&
          row.scopeId === (scope.kind === 'profile' ? '' : scope.id) &&
          row.status === 'ready' &&
          !row.encrypted;
        if (!usable) throw invalid('One of the attachments is missing or still processing. Remove it and upload it again.');
        const ref: MediaRef = { id: row.id, kind: row.kind as MediaKind, mime: row.mime, size: row.size };
        if (row.sha256) ref.sha256 = row.sha256;
        if (row.width) ref.width = row.width;
        if (row.height) ref.height = row.height;
        if (row.durationMs) ref.durationMs = row.durationMs;
        if (row.name) ref.name = row.name;
        if (row.alt) ref.alt = row.alt;
        return ref;
      });
    },
    url: (id) => (id ? RAW_PATHS.media(id) : ''),
    thumbUrl: (id) => (id ? RAW_PATHS.mediaThumb(id) : ''),
    async remove(ids) {
      for (const id of ids) {
        const row = index.getMedia(id);
        if (!row) continue;
        for (const key of [row.storageKey, row.thumbKey]) {
          if (key) await storage.delete(key).catch((e: unknown) => log.warn('media: could not delete object', { id, error: String(e) }));
        }
        await index.deleteMedia(id);
      }
    },
  };

  const core: MediaCore = { deps, storage, limits, canRead, sharedBanner, info, upload, uploadEncrypted, service };
  service[CORE] = core;
  return core;
}

/** Alt text as typed, without control characters, within the limit. */
export function cleanAlt(alt: string): string {
  // eslint-disable-next-line no-control-regex
  return [...alt.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()].slice(0, LIMITS.altTextMax).join('');
}

/** A file name safe to show and to put in a download header: no paths, no control characters. */
export function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, NAME_MAX);
  return clean || 'file';
}
