/**
 * Android image shrinking with BitmapFactory. The bounds are read first, then the picture is
 * decoded subsampled by a power of two (so a 48-megapixel photo is held whole only when nothing
 * smaller would do), scaled and turned upright by its EXIF orientation in one matrix pass, and
 * written by `Bitmap.compress`, which writes no EXIF at all. HEIC decodes on Android 9 and later.
 */

import { Utils } from '@nativescript/core';
import type { writeCroppedJpeg as CropContract, writeScaledJpeg as Contract } from './image-scale.d.ts';
import { fitWithin, sampleSizeFor } from '../image-fit.ts';
import { planCrop, uprightSize } from '../crop.ts';

type Pfd = android.os.ParcelFileDescriptor;
// `outPadding` may be null; the typings say otherwise.
const NO_PADDING = null as unknown as android.graphics.Rect;

// A fresh descriptor for each read: the decoder and ExifInterface each move the file position.
function open(path: string): Pfd {
  if (path.startsWith('content://')) {
    const pfd = Utils.android.getApplicationContext().getContentResolver().openFileDescriptor(android.net.Uri.parse(path), 'r');
    if (!pfd) throw new Error('This image could not be read.');
    return pfd;
  }
  return android.os.ParcelFileDescriptor.open(new java.io.File(path), android.os.ParcelFileDescriptor.MODE_READ_ONLY);
}

function withFd<T>(path: string, use: (fd: java.io.FileDescriptor) => T): T {
  const pfd = open(path);
  try {
    return use(pfd.getFileDescriptor());
  } finally {
    pfd.close();
  }
}

function readOrientation(path: string): number {
  try {
    return withFd(path, (fd) => new android.media.ExifInterface(fd).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1));
  } catch {
    // No readable EXIF (a PNG, or a HEIC before Android 9) means the pixels are stored upright.
    return 1;
  }
}

/** Scale, then the EXIF orientation's flip and turn (the same table Glide and AndroidX use). */
function orient(matrix: android.graphics.Matrix, orientation: number): void {
  switch (orientation) {
    case 2: matrix.postScale(-1, 1); break;
    case 3: matrix.postRotate(180); break;
    case 4: matrix.postRotate(180); matrix.postScale(-1, 1); break;
    case 5: matrix.postRotate(90); matrix.postScale(-1, 1); break;
    case 6: matrix.postRotate(90); break;
    case 7: matrix.postRotate(-90); matrix.postScale(-1, 1); break;
    case 8: matrix.postRotate(-90); break;
  }
}

export const writeScaledJpeg: typeof Contract = (sourcePath, outPath, maxSide, quality) => {
  const bounds = new android.graphics.BitmapFactory.Options();
  bounds.inJustDecodeBounds = true;
  withFd(sourcePath, (fd) => android.graphics.BitmapFactory.decodeFileDescriptor(fd, NO_PADDING, bounds));
  const stored = { width: bounds.outWidth, height: bounds.outHeight };
  if (!(stored.width > 0 && stored.height > 0)) throw new Error('This image could not be read.');
  const orientation = readOrientation(sourcePath);
  // Fitting the stored size to a square box gives the same scale as fitting the upright one.
  const target = fitWithin(stored.width, stored.height, maxSide);

  const decode = new android.graphics.BitmapFactory.Options();
  decode.inSampleSize = sampleSizeFor(stored, target);
  const decoded = withFd(sourcePath, (fd) => android.graphics.BitmapFactory.decodeFileDescriptor(fd, NO_PADDING, decode));
  if (!decoded) throw new Error('This image could not be read.');

  let output = decoded;
  const sx = target.width / decoded.getWidth();
  const sy = target.height / decoded.getHeight();
  if (sx !== 1 || sy !== 1 || orientation !== 1) {
    const matrix = new android.graphics.Matrix();
    matrix.setScale(sx, sy);
    orient(matrix, orientation);
    output = android.graphics.Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), matrix, true);
    if (output !== decoded) decoded.recycle();
  }
  try {
    const stream = new java.io.FileOutputStream(outPath);
    try {
      if (!output.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, stream)) throw new Error('Could not shrink this image.');
    } finally {
      stream.close();
    }
    return { width: output.getWidth(), height: output.getHeight() };
  } finally {
    output.recycle();
  }
};

/**
 * Cropping decodes the whole picture subsampled only as far as the output still has a pixel for
 * every pixel it shows, then turns it upright, cuts and scales it in one matrix drawn onto a
 * bitmap of the output's size: the decoded picture and the output are all that is ever held.
 */
export const writeCroppedJpeg: typeof CropContract = (sourcePath, outPath, rect, aspect, maxSide, quality) => {
  const bounds = new android.graphics.BitmapFactory.Options();
  bounds.inJustDecodeBounds = true;
  withFd(sourcePath, (fd) => android.graphics.BitmapFactory.decodeFileDescriptor(fd, NO_PADDING, bounds));
  const stored = { width: bounds.outWidth, height: bounds.outHeight };
  if (!(stored.width > 0 && stored.height > 0)) throw new Error('This image could not be read.');
  const orientation = readOrientation(sourcePath);
  const upright = uprightSize(stored, orientation);
  const plan = planCrop(upright, rect, aspect, maxSide);

  const ratio = plan.out.width / plan.source.width;
  const decode = new android.graphics.BitmapFactory.Options();
  decode.inSampleSize = sampleSizeFor(stored, { width: Math.max(1, Math.ceil(stored.width * ratio)), height: Math.max(1, Math.ceil(stored.height * ratio)) });
  const decoded = withFd(sourcePath, (fd) => android.graphics.BitmapFactory.decodeFileDescriptor(fd, NO_PADDING, decode));
  if (!decoded) throw new Error('This image could not be read.');

  let output: android.graphics.Bitmap | null = null;
  try {
    // Upright, in decoded pixels: the turn about the origin leaves the picture off to one side, so
    // it is moved back to start at (0, 0).
    const matrix = new android.graphics.Matrix();
    orient(matrix, orientation);
    const box = new android.graphics.RectF(0, 0, decoded.getWidth(), decoded.getHeight());
    matrix.mapRect(box);
    matrix.postTranslate(-box.left, -box.top);
    const kx = box.width() / upright.width;
    const ky = box.height() / upright.height;
    matrix.postTranslate(-plan.source.x * kx, -plan.source.y * ky);
    matrix.postScale(plan.out.width / (plan.source.width * kx), plan.out.height / (plan.source.height * ky));

    output = android.graphics.Bitmap.createBitmap(plan.out.width, plan.out.height, android.graphics.Bitmap.Config.ARGB_8888);
    const canvas = new android.graphics.Canvas(output);
    // A transparent PNG would otherwise come out black: JPEG has no transparency.
    canvas.drawColor(android.graphics.Color.WHITE);
    canvas.drawBitmap(decoded, matrix, new android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG | android.graphics.Paint.ANTI_ALIAS_FLAG));
    decoded.recycle();

    const stream = new java.io.FileOutputStream(outPath);
    try {
      if (!output.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, stream)) throw new Error('Could not crop this image.');
    } finally {
      stream.close();
    }
    return { width: output.getWidth(), height: output.getHeight() };
  } finally {
    if (!decoded.isRecycled()) decoded.recycle();
    output?.recycle();
  }
};
