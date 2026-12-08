/** Tests for the picture-crop maths (`crop.ts`). */

import { describe, expect, test } from 'bun:test';
import { clampView, coverScale, cropRectOf, frameFor, initialView, MAX_ZOOM, panBy, planCrop, SHAPES, uprightSize, zoomAbout } from './crop.ts';

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9);

describe('picture crop', () => {
  test('the frame fits the area with the shape and a margin', () => {
    expect(frameFor({ width: 400, height: 600 }, 1, 20)).toEqual({ width: 360, height: 360 });
    expect(frameFor({ width: 400, height: 600 }, 3, 20)).toEqual({ width: 360, height: 120 });
    // A short, wide area: the height limits a square.
    expect(frameFor({ width: 800, height: 300 }, 1, 10)).toEqual({ width: 280, height: 280 });
  });

  test('at zoom 1 the picture just covers the frame, centred', () => {
    const v = initialView({ width: 4000, height: 3000 }, { width: 300, height: 300 });
    expect(coverScale(v.image, v.frame)).toBe(0.1);
    const r = cropRectOf(v);
    close(r.width, 0.75);
    close(r.height, 1);
    close(r.x, 0.125);
    close(r.y, 0);
  });

  test('a drag cannot uncover the frame', () => {
    const v = initialView({ width: 4000, height: 3000 }, { width: 300, height: 300 });
    // The picture is 400 wide on screen, so it overhangs 50 on each side and not at all vertically.
    const moved = panBy(v, 500, 80);
    expect(moved.x).toBe(50);
    expect(moved.y).toBe(0);
    close(cropRectOf(moved).x, 0);
    close(cropRectOf(panBy(v, -500, 0)).x, 0.25);
  });

  test('zoom stays between 1 and the maximum', () => {
    const v = initialView({ width: 1000, height: 1000 }, { width: 300, height: 300 });
    expect(zoomAbout(v, 0.2).zoom).toBe(1);
    expect(zoomAbout(v, 100).zoom).toBe(MAX_ZOOM);
    expect(clampView({ ...v, zoom: 0 }).zoom).toBe(1);
  });

  test('zooming about a point keeps that point of the picture under it', () => {
    const v = initialView({ width: 1000, height: 1000 }, { width: 300, height: 300 });
    const s0 = coverScale(v.image, v.frame);
    // The picture pixel under (60, -30) from the frame's centre before the zoom...
    const before = { x: (60 - v.x) / s0, y: (-30 - v.y) / s0 };
    const z = zoomAbout(v, 2, 60, -30);
    const s1 = s0 * z.zoom;
    close((60 - z.x) / s1, before.x);
    close((-30 - z.y) / s1, before.y);
  });

  test('zoomed in, the crop is the part under the frame', () => {
    const v = zoomAbout(initialView({ width: 1000, height: 1000 }, { width: 300, height: 300 }), 2);
    const r = cropRectOf(v);
    close(r.width, 0.5);
    close(r.x, 0.25);
    const left = cropRectOf(panBy(v, 1000, 1000));
    close(left.x, 0);
    close(left.y, 0);
  });

  test('a banner crop of a portrait photo', () => {
    const v = initialView({ width: 3000, height: 4000 }, { width: 360, height: 120 });
    const r = cropRectOf(v);
    close(r.width, 1);
    close(r.height, 0.25);
    close(r.y, 0.375);
    const plan = planCrop({ width: 3000, height: 4000 }, r, SHAPES.banner.aspect, SHAPES.banner.maxSide);
    expect(plan.source).toEqual({ x: 0, y: 1500, width: 3000, height: 1000 });
    expect(plan.out).toEqual({ width: 1800, height: 600 });
  });

  test('the plan is never larger than the source and keeps the shape exactly', () => {
    const small = planCrop({ width: 500, height: 400 }, { x: 0.1, y: 0, width: 0.8, height: 1 }, 1, 1024);
    expect(small.source).toEqual({ x: 50, y: 0, width: 400, height: 400 });
    expect(small.out).toEqual({ width: 400, height: 400 });
    const banner = planCrop({ width: 601, height: 900 }, { x: 0, y: 0.3, width: 1, height: 601 / 3 / 900 }, 3, 1800);
    expect(banner.out.width).toBe(601);
    expect(banner.out.height).toBe(200);
  });

  test('a rectangle reaching past the edge is pulled back inside', () => {
    const plan = planCrop({ width: 1000, height: 1000 }, { x: 0.9, y: 0.9, width: 0.5, height: 0.5 }, 1, 1024);
    expect(plan.source).toEqual({ x: 500, y: 500, width: 500, height: 500 });
  });

  test('orientations 5 to 8 swap width and height', () => {
    expect(uprightSize({ width: 4000, height: 3000 }, 6)).toEqual({ width: 3000, height: 4000 });
    expect(uprightSize({ width: 4000, height: 3000 }, 3)).toEqual({ width: 4000, height: 3000 });
  });
});
