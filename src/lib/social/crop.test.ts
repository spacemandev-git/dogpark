/** Tests for moving and zooming a picture inside its frame. */
import { describe, expect, test } from 'bun:test';
import { centered, clampCrop, outputSize, panBy, placement, sourceRect, zoomAbout } from './crop.ts';

const square = { width: 200, height: 200 };
const wide = { width: 300, height: 100 };
// A portrait photo: in a square frame only its width fits, so it can move up and down only.
const photo = { width: 1000, height: 2000 };

describe('crop', () => {
  test('starts centred and filling the frame', () => {
    expect(sourceRect(photo, square, centered())).toEqual({ x: 0, y: 500, width: 1000, height: 1000 });
    expect(placement(photo, square, centered())).toEqual({ x: 0, y: -100, scale: 0.2 });
  });

  test('a drag moves the image but never uncovers the frame', () => {
    const up = panBy(photo, square, centered(), 0, 60);
    expect(sourceRect(photo, square, up).y).toBe(200);
    const top = panBy(photo, square, centered(), 0, 1000);
    expect(sourceRect(photo, square, top).y).toBe(0);
    // No room sideways at zoom 1.
    expect(panBy(photo, square, centered(), 500, 0).cx).toBe(0.5);
  });

  test('zooming keeps the point under the pointer still', () => {
    const before = placement(photo, square, centered());
    const zoomed = zoomAbout(photo, square, centered(), 2, 50, 100);
    const after = placement(photo, square, zoomed);
    // The image point that was at frame (50, 100) is still there.
    const u = (50 - before.x) / before.scale;
    expect(after.x + u * after.scale).toBeCloseTo(50);
    expect(zoomed.zoom).toBe(2);
    expect(sourceRect(photo, square, zoomed).width).toBe(500);
  });

  test('zoom stays between filling the frame and five times that', () => {
    expect(zoomAbout(photo, square, centered(), 0.2).zoom).toBe(1);
    expect(zoomAbout(photo, square, centered(), 50).zoom).toBe(5);
    expect(clampCrop(photo, square, { zoom: 1, cx: -3, cy: 9 })).toEqual({ zoom: 1, cx: 0.5, cy: 0.75 });
  });

  test('a banner keeps its 3:1 shape and is never enlarged', () => {
    const rect = sourceRect(photo, wide, centered());
    expect(rect.width).toBe(1000);
    expect(rect.height).toBeCloseTo(333.33, 1);
    expect(outputSize(rect, 3, 1800)).toEqual({ width: 1000, height: 333 });
    expect(outputSize({ x: 0, y: 0, width: 4000, height: 4000 }, 1, 1024)).toEqual({ width: 1024, height: 1024 });
  });
});
