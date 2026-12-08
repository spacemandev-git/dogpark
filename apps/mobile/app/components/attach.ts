/** The "attach" choice shared by every composer: photo library, camera or any file. */

import { Dialogs } from '@nativescript/core';
import { pickFiles, pickMedia, takePhoto } from '../lib/native/files.ts';
import type { PickedFile } from '../data/types.ts';

export async function chooseAttachments(remaining: number): Promise<PickedFile[]> {
  const choice = await Dialogs.action({
    title: 'Attach',
    cancelButtonText: 'Cancel',
    actions: ['Photo or video', 'Take a photo', 'File'],
  });
  if (choice === 'Photo or video') return pickMedia(remaining);
  if (choice === 'Take a photo') {
    const photo = await takePhoto();
    return photo ? [photo] : [];
  }
  if (choice === 'File') return pickFiles(remaining > 1);
  return [];
}
