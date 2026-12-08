/**
 * Draws a QR matrix into a native bitmap (Android `Bitmap`, iOS `UIImage`) so a ticket renders as one
 * crisp image instead of hundreds of views. Colours come from the caller (the theme's ink and surface).
 */

import { Color, ImageSource } from '@nativescript/core';
import { qrMatrix } from '../qr.ts';

/** `scale` is device pixels per module; the quiet zone is 4 modules, as the QR spec asks. */
export function qrImage(text: string, dark: string, light: string, scale = 12): ImageSource {
  const matrix = qrMatrix(text);
  const quiet = 4;
  const modules = matrix.length + quiet * 2;
  const size = modules * scale;
  const fg = new Color(dark);
  const bg = new Color(light);
  if (__ANDROID__) {
    const pixels = Array.create('int', size * size);
    const on = fg.android;
    const off = bg.android;
    for (let y = 0; y < size; y++) {
      const my = Math.floor(y / scale) - quiet;
      for (let x = 0; x < size; x++) {
        const mx = Math.floor(x / scale) - quiet;
        pixels[y * size + x] = matrix[my]?.[mx] ? on : off;
      }
    }
    const bitmap = android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888);
    bitmap.setPixels(pixels, 0, size, 0, 0, size, size);
    return new ImageSource(bitmap);
  }
  const renderer = UIGraphicsImageRenderer.alloc().initWithSize(CGSizeMake(size, size));
  const image = renderer.imageWithActions((ctx: UIGraphicsImageRendererContext) => {
    bg.ios.setFill();
    UIRectFill(CGRectMake(0, 0, size, size));
    fg.ios.setFill();
    for (let y = 0; y < matrix.length; y++) {
      for (let x = 0; x < matrix.length; x++) {
        if (matrix[y]![x]) UIRectFill(CGRectMake((x + quiet) * scale, (y + quiet) * scale, scale, scale));
      }
    }
    void ctx;
  });
  return new ImageSource(image);
}
