/**
 * iOS image shrinking with ImageIO. A thumbnail made "from the image always" at a capped size is
 * decoded already reduced (a 48-megapixel photo is never held whole), comes out rotated by its
 * orientation tag, and reads HEIC grids whole. The JPEG is written with no properties at all, so
 * nothing from the original's EXIF (location, camera) goes with it.
 */

import type { writeCroppedJpeg as CropContract, writeScaledJpeg as Contract } from './image-scale.d.ts';
import { planCrop, uprightSize } from '../crop.ts';

function readSize(source: unknown): { width: number; height: number } {
  const props = CGImageSourceCopyPropertiesAtIndex(source, 0, null);
  const width = Number(props?.objectForKey(kCGImagePropertyPixelWidth));
  const height = Number(props?.objectForKey(kCGImagePropertyPixelHeight));
  if (!(width > 0 && height > 0)) throw new Error('This image could not be read.');
  return { width, height };
}

export const writeScaledJpeg: typeof Contract = (sourcePath, outPath, maxSide, quality) => {
  const source = CGImageSourceCreateWithURL(NSURL.fileURLWithPath(sourcePath), null);
  if (!source) throw new Error('This image could not be read.');
  const { width, height } = readSize(source);
  // ImageIO would scale a small picture up to the requested size; ask for no more than it has.
  const side = Math.max(1, Math.min(Math.floor(maxSide), Math.max(width, height)));
  const options = NSDictionary.dictionaryWithObjectsForKeys(
    [true, true, true, side],
    [kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform, kCGImageSourceShouldCacheImmediately, kCGImageSourceThumbnailMaxPixelSize],
  );
  const image = CGImageSourceCreateThumbnailAtIndex(source, 0, options);
  if (!image) throw new Error('This image could not be read.');
  const dest = CGImageDestinationCreateWithURL(NSURL.fileURLWithPath(outPath), 'public.jpeg', 1, null);
  if (!dest) throw new Error('Could not shrink this image.');
  CGImageDestinationAddImage(dest, image, NSDictionary.dictionaryWithObjectForKey(quality / 100, kCGImageDestinationLossyCompressionQuality));
  if (!CGImageDestinationFinalize(dest)) throw new Error('Could not shrink this image.');
  return { width: CGImageGetWidth(image), height: CGImageGetHeight(image) };
};

function writeJpeg(image: unknown, outPath: string, quality: number): void {
  const dest = CGImageDestinationCreateWithURL(NSURL.fileURLWithPath(outPath), 'public.jpeg', 1, null);
  if (!dest) throw new Error('Could not crop this image.');
  CGImageDestinationAddImage(dest, image, NSDictionary.dictionaryWithObjectForKey(quality / 100, kCGImageDestinationLossyCompressionQuality));
  if (!CGImageDestinationFinalize(dest)) throw new Error('Could not crop this image.');
}

/**
 * Cropping asks ImageIO for an upright thumbnail only as large as the output needs across the
 * cut-out part (so a 48-megapixel photo is still never held whole), cuts the part out of it and
 * draws that into a bitmap of exactly the output's size.
 */
export const writeCroppedJpeg: typeof CropContract = (sourcePath, outPath, rect, aspect, maxSide, quality) => {
  const source = CGImageSourceCreateWithURL(NSURL.fileURLWithPath(sourcePath), null);
  if (!source) throw new Error('This image could not be read.');
  const stored = readSize(source);
  const props = CGImageSourceCopyPropertiesAtIndex(source, 0, null);
  const orientation = Number(props?.objectForKey(kCGImagePropertyOrientation)) || 1;
  const upright = uprightSize(stored, orientation);
  const plan = planCrop(upright, rect, aspect, maxSide);

  const longest = Math.max(upright.width, upright.height);
  const side = Math.max(1, Math.min(longest, Math.ceil((longest * plan.out.width) / plan.source.width)));
  const options = NSDictionary.dictionaryWithObjectsForKeys(
    [true, true, true, side],
    [kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform, kCGImageSourceShouldCacheImmediately, kCGImageSourceThumbnailMaxPixelSize],
  );
  const thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options);
  if (!thumb) throw new Error('This image could not be read.');
  const kx = CGImageGetWidth(thumb) / upright.width;
  const ky = CGImageGetHeight(thumb) / upright.height;
  const part = CGImageCreateWithImageInRect(
    thumb,
    CGRectMake(plan.source.x * kx, plan.source.y * ky, plan.source.width * kx, plan.source.height * ky),
  );
  if (!part) throw new Error('Could not crop this image.');

  // kCGImageAlphaNoneSkipLast and kCGInterpolationHigh: the typings declare const enums, which
  // isolated transpilation cannot inline.
  const context = CGBitmapContextCreate(null, plan.out.width, plan.out.height, 8, 0, CGColorSpaceCreateDeviceRGB(), 5 as unknown as CGBitmapInfo);
  if (!context) throw new Error('Could not crop this image.');
  CGContextSetInterpolationQuality(context, 3 as unknown as CGInterpolationQuality);
  // A transparent PNG would otherwise come out black: JPEG has no transparency.
  CGContextSetRGBFillColor(context, 1, 1, 1, 1);
  CGContextFillRect(context, CGRectMake(0, 0, plan.out.width, plan.out.height));
  CGContextDrawImage(context, CGRectMake(0, 0, plan.out.width, plan.out.height), part);
  const output = CGBitmapContextCreateImage(context);
  if (!output) throw new Error('Could not crop this image.');
  writeJpeg(output, outPath, quality);
  return { width: CGImageGetWidth(output), height: CGImageGetHeight(output) };
};
