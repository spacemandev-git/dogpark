/**
 * The maths behind moving and zooming a picture inside a fixed frame before it is uploaded, so a
 * group picture or banner is cut where the person chose instead of wherever cover-fitting lands.
 *
 * The position is kept as the image point under the frame's centre (fractions of the image) and a
 * zoom over the smallest scale that fills the frame. That survives the frame changing size (a
 * window resized while editing), which pixel offsets would not.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Crop {
  /** 1 fills the frame exactly; larger shows less of the image. */
  zoom: number;
  /** The image point at the frame's centre, as fractions of the image's width and height. */
  cx: number;
  cy: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MAX_ZOOM = 5;

/** The scale at which the image just covers the frame. */
export function coverScale(image: Size, frame: Size): number {
  return Math.max(frame.width / image.width, frame.height / image.height);
}

export function centered(): Crop {
  return { zoom: 1, cx: 0.5, cy: 0.5 };
}

/** Keeps the zoom in range and the frame entirely over the image. */
export function clampCrop(image: Size, frame: Size, crop: Crop): Crop {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, crop.zoom));
  const scale = coverScale(image, frame) * zoom;
  const halfW = frame.width / scale / image.width / 2;
  const halfH = frame.height / scale / image.height / 2;
  const fit = (v: number, half: number) => (half >= 0.5 ? 0.5 : Math.min(1 - half, Math.max(half, v)));
  return { zoom, cx: fit(crop.cx, halfW), cy: fit(crop.cy, halfH) };
}

/** Moves the image by a drag of `dx`, `dy` frame pixels. */
export function panBy(image: Size, frame: Size, crop: Crop, dx: number, dy: number): Crop {
  const scale = coverScale(image, frame) * crop.zoom;
  return clampCrop(image, frame, { ...crop, cx: crop.cx - dx / (image.width * scale), cy: crop.cy - dy / (image.height * scale) });
}

/** Zooms to `zoom`, keeping the image point under frame point (`px`, `py`) where it is. */
export function zoomAbout(image: Size, frame: Size, crop: Crop, zoom: number, px = frame.width / 2, py = frame.height / 2): Crop {
  const next = Math.min(MAX_ZOOM, Math.max(1, zoom));
  const base = coverScale(image, frame);
  const before = base * crop.zoom;
  const after = base * next;
  const ox = px - frame.width / 2;
  const oy = py - frame.height / 2;
  const u = crop.cx + ox / (image.width * before);
  const v = crop.cy + oy / (image.height * before);
  return clampCrop(image, frame, { zoom: next, cx: u - ox / (image.width * after), cy: v - oy / (image.height * after) });
}

/** Where the image sits in the frame, for drawing it: its top-left corner and its scale. */
export function placement(image: Size, frame: Size, crop: Crop): { x: number; y: number; scale: number } {
  const scale = coverScale(image, frame) * crop.zoom;
  return { x: frame.width / 2 - crop.cx * image.width * scale, y: frame.height / 2 - crop.cy * image.height * scale, scale };
}

/** The part of the image the frame shows, in image pixels. */
export function sourceRect(image: Size, frame: Size, crop: Crop): Rect {
  const scale = coverScale(image, frame) * crop.zoom;
  const width = Math.min(image.width, frame.width / scale);
  const height = Math.min(image.height, frame.height / scale);
  const x = Math.min(image.width - width, Math.max(0, crop.cx * image.width - width / 2));
  const y = Math.min(image.height - height, Math.max(0, crop.cy * image.height - height / 2));
  return { x, y, width, height };
}

/** The size to write the crop at: the frame's shape, at most `maxWidth` wide, never enlarged. */
export function outputSize(rect: Rect, aspect: number, maxWidth: number): Size {
  const width = Math.max(1, Math.round(Math.min(rect.width, maxWidth)));
  return { width, height: Math.max(1, Math.round(width / aspect)) };
}
