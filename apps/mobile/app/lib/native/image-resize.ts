/**
 * On-device image shrinking: at most `maxSide` pixels on the longest side (never enlarged), the
 * right way up, re-encoded as JPEG with no metadata, so location and camera details are gone. Used
 * for every photo in an encrypted chat and its thumbnail, where the server cannot do it because it
 * cannot read them. The decoding is native per platform (`image-scale`): NativeScript's
 * `ImageAsset` fits a picture to cover its box, which scales small pictures up.
 */

import { knownFolders, path as fsPath } from '@nativescript/core';
import { readFileBytes } from './bytes.ts';
import { writeScaledJpeg } from './image-scale';

export interface ResizedImage {
  path: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

export async function resizeImage(sourcePath: string, maxSide = 2048, quality = 82): Promise<ResizedImage> {
  const out = fsPath.join(knownFolders.temp().path, `resized-${Date.now()}-${Math.floor(Math.random() * 1e6)}.jpg`);
  const { width, height } = writeScaledJpeg(sourcePath, out, maxSide, quality);
  return { path: out, bytes: readFileBytes(out), width, height };
}

/** Shrinks step by step until the JPEG fits `maxBytes`, or gives up below 640px. */
export async function shrinkToFit(sourcePath: string, maxBytes: number): Promise<ResizedImage> {
  let side = 4096;
  let quality = 85;
  for (;;) {
    const result = await resizeImage(sourcePath, side, quality);
    if (result.bytes.length <= maxBytes) return result;
    if (side <= 640) throw new Error('This image is too large to send, even after shrinking it.');
    side = Math.round(side * 0.7);
    quality = Math.max(60, quality - 8);
  }
}
