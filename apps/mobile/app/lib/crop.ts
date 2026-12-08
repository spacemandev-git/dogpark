/**
 * The maths behind cropping a picture before it is uploaded: a fixed frame of the target shape,
 * the picture behind it moved and zoomed by the person, and that frame turned back into a
 * rectangle of the picture to cut out. Kept free of NativeScript so `bun test` covers it; the crop
 * screen and the native writers (`native/image-scale`) both use it.
 *
 * Screen units are whatever the screen measures in (DIPs); picture units are pixels of the picture
 * the right way up. Offsets are where the picture's centre sits relative to the frame's centre.
 */

import type { Size } from './image-fit.ts';

/** Profile pictures are square and shown round; group pictures are square; banners are 3:1. */
export type PictureShape = 'round' | 'square' | 'banner';

export const SHAPES: Record<PictureShape, { aspect: number; maxSide: number }> = {
  round: { aspect: 1, maxSide: 1024 },
  square: { aspect: 1, maxSide: 1024 },
  banner: { aspect: 3, maxSide: 1800 },
};

/** How far in a person can zoom past "the picture just covers the frame". */
export const MAX_ZOOM = 5;

export interface CropView {
  /** The picture's size in its own pixels. */
  image: Size;
  /** The frame's size on screen. */
  frame: Size;
  /** 1 means the picture just covers the frame. */
  zoom: number;
  x: number;
  y: number;
}

/** A part of the picture as fractions (0 to 1) of its width and height, so it applies at any size. */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The frame that fits within `area` with the shape's aspect ratio, leaving `margin` on every side. */
export function frameFor(area: Size, aspect: number, margin: number): Size {
  const width = Math.max(1, Math.min(area.width - 2 * margin, (area.height - 2 * margin) * aspect));
  return { width, height: width / aspect };
}

/** Screen units per picture pixel at zoom 1: the smallest scale at which the picture covers the frame. */
export function coverScale(image: Size, frame: Size): number {
  return Math.max(frame.width / image.width, frame.height / image.height);
}

/** Keeps the zoom within bounds and the picture covering the frame: it may move only as far as it overhangs. */
export function clampView(v: CropView): CropView {
  const zoom = Math.max(1, Math.min(MAX_ZOOM, v.zoom));
  const s = coverScale(v.image, v.frame) * zoom;
  const maxX = Math.max(0, (v.image.width * s - v.frame.width) / 2);
  const maxY = Math.max(0, (v.image.height * s - v.frame.height) / 2);
  return { ...v, zoom, x: Math.max(-maxX, Math.min(maxX, v.x)), y: Math.max(-maxY, Math.min(maxY, v.y)) };
}

/** The picture centred and just covering the frame. */
export function initialView(image: Size, frame: Size): CropView {
  return { image, frame, zoom: 1, x: 0, y: 0 };
}

/** Moves the picture by a drag of (dx, dy) on screen. */
export function panBy(v: CropView, dx: number, dy: number): CropView {
  return clampView({ ...v, x: v.x + dx, y: v.y + dy });
}

/**
 * Zooms by `factor` about a point given relative to the frame's centre, so whatever is under the
 * fingers stays under them (or, for the zoom buttons, about the frame's centre).
 */
export function zoomAbout(v: CropView, factor: number, fx = 0, fy = 0): CropView {
  const zoom = Math.max(1, Math.min(MAX_ZOOM, v.zoom * factor));
  const k = zoom / v.zoom;
  return clampView({ ...v, zoom, x: fx - (fx - v.x) * k, y: fy - (fy - v.y) * k });
}

/** The part of the picture inside the frame. */
export function cropRectOf(v: CropView): CropRect {
  const c = clampView(v);
  const s = coverScale(c.image, c.frame) * c.zoom;
  const left = (c.image.width * s) / 2 - c.frame.width / 2 - c.x;
  const top = (c.image.height * s) / 2 - c.frame.height / 2 - c.y;
  const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
  const width = clamp01(c.frame.width / s / c.image.width);
  const height = clamp01(c.frame.height / s / c.image.height);
  return { x: clamp01(left / s / c.image.width), y: clamp01(top / s / c.image.height), width, height };
}

export interface CropPlan {
  /** Whole pixels of the upright picture to cut out. */
  source: { x: number; y: number; width: number; height: number };
  /** The size to write: exactly `aspect`, at most `maxSide` on the longest side, never larger than `source`. */
  out: Size;
}

/**
 * Turns a crop into whole pixels of a picture of `image` size (upright), with exactly the target
 * aspect ratio, and the size to write it at.
 */
export function planCrop(image: Size, rect: CropRect, aspect: number, maxSide: number): CropPlan {
  if (!(image.width > 0 && image.height > 0)) throw new Error('This image has no size.');
  // The largest rectangle of the right shape that fits the picture bounds the requested one.
  let width = Math.min(rect.width * image.width, image.width, image.height * aspect);
  let height = width / aspect;
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.min(image.height, Math.round(height)));
  const cx = (rect.x + rect.width / 2) * image.width;
  const cy = (rect.y + rect.height / 2) * image.height;
  const x = Math.max(0, Math.min(image.width - width, Math.round(cx - width / 2)));
  const y = Math.max(0, Math.min(image.height - height, Math.round(cy - height / 2)));
  const longest = Math.max(width, height);
  const scale = Math.min(1, Math.max(1, Math.floor(maxSide)) / longest);
  // The output's shape follows the aspect exactly, not the rounding of the source rectangle.
  const outLong = Math.max(1, Math.round(longest * scale));
  const out = aspect >= 1
    ? { width: outLong, height: Math.max(1, Math.round(outLong / aspect)) }
    : { width: Math.max(1, Math.round(outLong * aspect)), height: outLong };
  return { source: { x, y, width, height }, out };
}

/** The upright size of a picture stored `stored` with EXIF orientation `orientation` (5 to 8 turn it a quarter). */
export function uprightSize(stored: Size, orientation: number): Size {
  return orientation >= 5 && orientation <= 8 ? { width: stored.height, height: stored.width } : stored;
}
