/**
 * Attachment state for composers: picks are checked against the upload rules before anything is
 * sent, then uploaded one by one with progress, "compressing" while the server shrinks a big file.
 */

import { LIMITS, planEncryptedUpload, planUpload, type MediaRef } from '@dogpark/shared';
import type { PickedFile, UploadProgress } from '../data/types.ts';

export interface Attachment {
  key: string;
  file: PickedFile;
  progress: UploadProgress;
  media: MediaRef | null;
  error: string;
  /** Kept on the phone until sent (encrypted chats encrypt each file as the message is sent). */
  local?: boolean;
}

let counter = 0;

/** Turns picks into attachments, refusing what can never be sent. Returns the new list and any refusals. */
export function addAttachments(current: Attachment[], picked: PickedFile[], encrypted = false, local = false): { list: Attachment[]; refused: string[] } {
  const refused: string[] = [];
  const list = [...current];
  for (const file of picked) {
    if (list.length >= LIMITS.attachmentsPerItem) {
      refused.push(`You can attach up to ${LIMITS.attachmentsPerItem} files.`);
      break;
    }
    const plan = encrypted ? planEncryptedUpload(file.mime, file.size) : planUpload(file.mime, file.size);
    if (plan.action === 'reject') {
      refused.push(`${file.name}: ${plan.reason}`);
      continue;
    }
    list.push({ key: `a${++counter}`, file, progress: { fraction: 0, compressing: false }, media: null, error: '', ...(local ? { local: true } : {}) });
  }
  return { list, refused };
}

export function attachmentsReady(list: readonly Attachment[]): boolean {
  return list.every((a) => (a.media || a.local) && !a.error);
}
