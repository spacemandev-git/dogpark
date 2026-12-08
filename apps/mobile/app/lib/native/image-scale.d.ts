/**
 * Writes `sourcePath` (a file path, or on Android a content:// URI) to `outPath` as a JPEG at most
 * `maxSide` pixels on its longest side, never enlarged, the right way up, with no metadata.
 * Returns the size written. Throws if the image cannot be decoded.
 */
export declare function writeScaledJpeg(sourcePath: string, outPath: string, maxSide: number, quality: number): { width: number; height: number };

/**
 * Cuts `rect` (fractions of the picture the right way up, from `lib/crop.ts`) out of `sourcePath`
 * and writes it to `outPath` as a JPEG of exactly `aspect` (width over height), at most `maxSide`
 * pixels on its longest side, never enlarged, the right way up, with no metadata. Returns the size
 * written. Throws if the image cannot be decoded.
 */
export declare function writeCroppedJpeg(
  sourcePath: string,
  outPath: string,
  rect: import('../crop.ts').CropRect,
  aspect: number,
  maxSide: number,
  quality: number,
): { width: number; height: number };
