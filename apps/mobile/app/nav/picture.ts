/**
 * Choosing a profile picture, group picture or banner: the photo library, then the crop screen,
 * then the chosen part cut out on the phone as a JPEG of exactly the picture's shape (upright, no
 * metadata, at most 1024 px for a picture and 1800 px for a banner, never enlarged). What comes
 * back is uploaded as it is; the server keeps it as it keeps any image.
 */

import { File, knownFolders, path as fsPath } from '@nativescript/core';
import { pickMedia } from '../lib/native/files.ts';
import { readFileBytes } from '../lib/native/bytes.ts';
import { writeCroppedJpeg, writeScaledJpeg } from '../lib/native/image-scale';
import { SHAPES, type CropRect, type PictureShape } from '../lib/crop.ts';
import type { PickedFile } from '../data/types.ts';
import { dismiss, present } from './nav.ts';
import CropPicture from '../screens/media/CropPicture.svelte';

export type { PictureShape } from '../lib/crop.ts';

/** Big enough to place a picture by eye, small enough that no phone struggles to show it. */
const PREVIEW_SIDE = 1600;

function tempPath(prefix: string): string {
  return fsPath.join(knownFolders.temp().path, `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.jpg`);
}

function remove(path: string): void {
  try {
    if (File.exists(path)) File.fromPath(path).removeSync();
  } catch {
    // A leftover file in the temp folder is cleared by the system.
  }
}

/** Shows the crop screen for an image already picked; null if the person cancels. */
export async function cropPicture(sourcePath: string, shape: PictureShape): Promise<PickedFile | null> {
  const preview = tempPath('crop-preview');
  let image: { width: number; height: number };
  try {
    image = writeScaledJpeg(sourcePath, preview, PREVIEW_SIDE, 85);
  } catch {
    remove(preview);
    throw new Error('This picture could not be opened. Try another one.');
  }
  let rect: CropRect | undefined;
  try {
    rect = await present<CropRect, Record<string, unknown>>(CropPicture, {
      src: preview,
      image,
      shape,
      onuse: (r: CropRect) => dismiss(r),
      oncancel: () => dismiss(),
    });
  } finally {
    remove(preview);
  }
  if (!rect) return null;

  const out = tempPath('picture');
  const { aspect, maxSide } = SHAPES[shape];
  try {
    writeCroppedJpeg(sourcePath, out, rect, aspect, maxSide, 88);
  } catch {
    remove(out);
    throw new Error('This picture could not be cropped. Try another one.');
  }
  const bytes = readFileBytes(out);
  const name = shape === 'banner' ? 'banner.jpg' : 'picture.jpg';
  return { name, mime: 'image/jpeg', size: bytes.length, bytes, previewPath: out };
}

/** One image from the library, placed in the frame for `shape`; null if nothing was chosen. */
export async function pickPicture(shape: PictureShape): Promise<PickedFile | null> {
  const picked = (await pickMedia(1)).find((f) => f.mime.startsWith('image/') && f.previewPath);
  if (!picked?.previewPath) return null;
  return cropPicture(picked.previewPath, shape);
}
