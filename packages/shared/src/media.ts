/** What may be attached, and what happens to a file that is too big. */

import { LIMITS, type MediaKind } from './constants.ts';

const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/heic', 'image/heif'];
const VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska', 'video/3gpp'];
const AUDIO_MIMES = ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/x-m4a'];
/** Other files people share. Served as downloads, never rendered inline. */
const FILE_MIMES = [
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

export function mediaKindForMime(mime: string): MediaKind | null {
  const base = mime.split(';')[0]!.trim().toLowerCase();
  if (IMAGE_MIMES.includes(base)) return 'image';
  if (VIDEO_MIMES.includes(base)) return 'video';
  if (AUDIO_MIMES.includes(base)) return 'audio';
  if (FILE_MIMES.includes(base)) return 'file';
  return null;
}

export const ACCEPTED_MIMES: readonly string[] = [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES, ...FILE_MIMES];

export type UploadPlan =
  /** Ready soon after it arrives. (Images are always re-encoded, which takes a second.) */
  | { action: 'store' }
  /** Made smaller, which takes long enough to tell the person: any video, and whatever is over the limit. */
  | { action: 'compress' }
  | { action: 'reject'; reason: string };

/**
 * What the server does with an upload of `size` bytes. Images, video and audio over the limit are
 * compressed until they fit; other files cannot be, so they are refused.
 */
export function planUpload(mime: string, size: number): UploadPlan {
  const kind = mediaKindForMime(mime);
  if (!kind) return { action: 'reject', reason: 'This kind of file cannot be attached.' };
  if (size <= 0) return { action: 'reject', reason: 'The file is empty.' };
  if (size > LIMITS.uploadHardMaxBytes) {
    return { action: 'reject', reason: `Files over ${formatBytes(LIMITS.uploadHardMaxBytes)} cannot be uploaded.` };
  }
  if (size <= LIMITS.attachmentMaxBytes) return { action: kind === 'video' ? 'compress' : 'store' };
  if (kind === 'file') {
    return { action: 'reject', reason: `Documents over ${formatBytes(LIMITS.attachmentMaxBytes)} cannot be attached.` };
  }
  return { action: 'compress' };
}

/** The formats a phone's camera writes. They carry the place a photo was taken. */
export function isCameraPhoto(mime: string): boolean {
  return ['image/jpeg', 'image/heic', 'image/heif'].includes(mime.toLowerCase().split(';')[0]!.trim());
}

/** A PNG over this is re-encoded before it goes into an encrypted chat. */
const PNG_SHRINK_BYTES = 512 * 1024;

/**
 * The same decision for an encrypted chat, where the server only ever sees ciphertext and so cannot
 * compress anything: the client must shrink images itself, and anything else over the limit is refused.
 * Nor can it strip a photo's metadata, so photos are always re-encoded by the client.
 */
export function planEncryptedUpload(mime: string, size: number): UploadPlan {
  const kind = mediaKindForMime(mime);
  if (!kind) return { action: 'reject', reason: 'This kind of file cannot be attached.' };
  if (size <= 0) return { action: 'reject', reason: 'The file is empty.' };
  // A camera's photo is re-encoded on the device whatever its size. That takes out where it was
  // taken, which the server does for posts and cannot do here, and it turns an iPhone's HEIC into
  // a format every device opens. A big PNG is a photo or a screenshot that shrinks to a fraction.
  if (isCameraPhoto(mime) || (mime.startsWith('image/png') && size > PNG_SHRINK_BYTES)) return { action: 'compress' };
  if (size <= LIMITS.attachmentMaxBytes) return { action: 'store' };
  if (kind === 'image') return { action: 'compress' };
  return {
    action: 'reject',
    reason: `Files over ${formatBytes(LIMITS.attachmentMaxBytes)} cannot be sent in an encrypted chat, because the server cannot compress what it cannot read.`,
  };
}

/** A whole number with thousands separators: 10000 becomes "10,000", the same on the server and in every browser. */
export function formatCount(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
