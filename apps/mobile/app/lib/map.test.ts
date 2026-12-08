/** Tests for the map's tile math (`map.ts`). Run with `bun test` inside apps/mobile. */

import { describe, expect, test } from 'bun:test';
import { MAX_LATITUDE, metersPerPoint, panBy, project, radiusInPoints, TILE_SIZE, tileUrl, unproject, visibleTiles, wrapLongitude, zoomToFit } from './map.ts';

describe('projection', () => {
  test('the origin is the middle of the world', () => {
    expect(project({ latitude: 0, longitude: 0 }, 0)).toEqual({ x: 128, y: 128 });
    expect(project({ latitude: 0, longitude: 0 }, 3)).toEqual({ x: 1024, y: 1024 });
  });

  test('a point goes there and back', () => {
    const sf = { latitude: 37.7749, longitude: -122.4194 };
    for (const z of [2, 10, 17]) {
      const back = unproject(project(sf, z), z);
      expect(back.latitude).toBeCloseTo(sf.latitude, 9);
      expect(back.longitude).toBeCloseTo(sf.longitude, 9);
    }
  });

  test('San Francisco is in the tile OpenStreetMap names for it', () => {
    const p = project({ latitude: 37.7749, longitude: -122.4194 }, 12);
    expect(Math.floor(p.x / TILE_SIZE)).toBe(655);
    expect(Math.floor(p.y / TILE_SIZE)).toBe(1583);
  });

  test('poles are clamped to the square world', () => {
    expect(project({ latitude: 90, longitude: 0 }, 1).y).toBeCloseTo(0, 6);
    expect(unproject({ x: 0, y: -100 }, 1).latitude).toBe(MAX_LATITUDE);
  });

  test('longitudes wrap', () => {
    expect(wrapLongitude(190)).toBe(-170);
    expect(wrapLongitude(-190)).toBe(170);
    expect(wrapLongitude(180)).toBe(180);
    expect(wrapLongitude(540)).toBe(180);
  });
});

describe('scale', () => {
  test('metres per point halves with each zoom and shrinks towards the poles', () => {
    expect(metersPerPoint(0, 0)).toBeCloseTo(156543.03, 1);
    expect(metersPerPoint(0, 1)).toBeCloseTo(metersPerPoint(0, 0) / 2, 6);
    expect(metersPerPoint(60, 5)).toBeCloseTo(metersPerPoint(0, 5) / 2, 6);
  });

  test('a radius is drawn at its size in points', () => {
    expect(radiusInPoints(metersPerPoint(0, 12) * 50, 0, 12)).toBeCloseTo(50, 9);
  });

  test('zoomToFit picks the closest zoom that keeps the circle inside', () => {
    const z = zoomToFit(8047, 37.77, 320, 19);
    expect((2 * 8047) / metersPerPoint(37.77, z)).toBeLessThanOrEqual(256);
    expect((2 * 8047) / metersPerPoint(37.77, z + 1)).toBeGreaterThan(256);
    expect(zoomToFit(1_000_000, 0, 320, 19)).toBeGreaterThanOrEqual(2);
    expect(zoomToFit(500, 0, 320, 15)).toBe(15);
  });
});

describe('tiles', () => {
  test('covers the viewport with a margin and no more', () => {
    const tiles = visibleTiles({ latitude: 37.7749, longitude: -122.4194 }, 12, 360, 240, 1);
    // 360 wide spans 2 or 3 columns, 240 high 1 or 2 rows; plus one on each side.
    expect(tiles.length).toBeGreaterThanOrEqual(4 * 3);
    expect(tiles.length).toBeLessThanOrEqual(5 * 4);
    for (const t of tiles) {
      expect(t.left).toBeGreaterThan(-TILE_SIZE * 2 - 1);
      expect(t.left).toBeLessThan(360 + TILE_SIZE + 1);
    }
    const keys = new Set(tiles.map((t) => t.key));
    expect(keys.size).toBe(tiles.length);
  });

  test('the centre of the viewport is the centre point', () => {
    const center = { latitude: 51.5, longitude: -0.12 };
    const z = 14;
    const p = project(center, z);
    const tiles = visibleTiles(center, z, 300, 200, 0);
    const col = Math.floor(p.x / TILE_SIZE);
    const row = Math.floor(p.y / TILE_SIZE);
    const t = tiles.find((x) => x.x === col && x.y === row)!;
    expect(t).toBeDefined();
    expect(t.left + (p.x - col * TILE_SIZE)).toBeCloseTo(150, 0);
    expect(t.top + (p.y - row * TILE_SIZE)).toBeCloseTo(100, 0);
  });

  test('columns wrap across the antimeridian and rows stop at the poles', () => {
    const tiles = visibleTiles({ latitude: 84, longitude: 179.9 }, 2, 600, 600, 1);
    for (const t of tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(4);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThan(4);
    }
  });

  test('fills a tile template', () => {
    expect(tileUrl('https://x/map/tiles/{z}/{x}/{y}.png?t=a', { z: 3, x: 4, y: 5 })).toBe('https://x/map/tiles/3/4/5.png?t=a');
  });
});

describe('panning', () => {
  test('dragging right moves the centre west, by the points dragged', () => {
    const start = { latitude: 0, longitude: 0 };
    const moved = panBy(start, 4, 100, 0);
    expect(moved.longitude).toBeLessThan(0);
    expect(project(moved, 4).x).toBeCloseTo(project(start, 4).x - 100, 6);
  });

  test('dragging down moves the centre north, never past the edge', () => {
    expect(panBy({ latitude: 0, longitude: 0 }, 4, 0, 50).latitude).toBeGreaterThan(0);
    expect(panBy({ latitude: 80, longitude: 0 }, 2, 0, 10_000).latitude).toBeCloseTo(MAX_LATITUDE, 6);
  });
});
