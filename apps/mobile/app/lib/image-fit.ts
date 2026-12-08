/**
 * Sizes for shrinking a picture on the phone: fit within a square box without ever enlarging, and
 * the power-of-two subsampling Android's decoder can apply while decoding. NativeScript's own
 * `keepAspectRatio` covers the box instead (and scales up), which is why the app does not use it.
 */

export interface Size {
  width: number;
  height: number;
}

/** The size that fits within `maxSide` on its longest side, keeping the aspect ratio; never larger than the source. */
export function fitWithin(width: number, height: number, maxSide: number): Size {
  if (!(width > 0 && height > 0)) throw new Error('This image has no size.');
  const scale = Math.min(1, Math.max(1, Math.floor(maxSide)) / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The largest power of two to subsample by while decoding that still leaves at least `target` on
 * each side, so the picture is scaled down (never up) from there and is never held at full size
 * when a quarter of it would do.
 */
export function sampleSizeFor(source: Size, target: Size): number {
  let sample = 1;
  while (Math.floor(source.width / (sample * 2)) >= target.width && Math.floor(source.height / (sample * 2)) >= target.height) sample *= 2;
  return sample;
}
