/**
 * Web Mercator tile math for the native map (`components/AreaMap.svelte`): where a point lands at
 * a zoom level, which 256-point tiles cover a viewport, and how many metres a point is. Pure, so it
 * is tested under Bun; the component only lays out what this returns.
 */

import type { LatLng } from '@dogpark/shared';

export const TILE_SIZE = 256;
export const MIN_ZOOM = 2;
/** Mercator cannot show the poles; this is the latitude where the square world ends. */
export const MAX_LATITUDE = 85.05112878;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

/** A point in world pixels at one zoom: x from the antimeridian eastwards, y from the top. */
export interface WorldPoint {
  x: number;
  y: number;
}

export interface PlacedTile {
  /** Stable while the tile stays on screen, so its image view is kept rather than remade. */
  key: string;
  z: number;
  /** Tile column after wrapping round the world, as the tile server names it. */
  x: number;
  y: number;
  /** Where the tile's top-left corner sits in the viewport, in points. */
  left: number;
  top: number;
}

function worldSize(zoom: number): number {
  return TILE_SIZE * 2 ** zoom;
}

export function clampLatitude(latitude: number): number {
  return Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude));
}

/** Longitude into -180..180. */
export function wrapLongitude(longitude: number): number {
  const wrapped = ((((longitude + 180) % 360) + 360) % 360) - 180;
  // 180 itself stays 180 rather than becoming -180.
  return wrapped === -180 && longitude > 0 ? 180 : wrapped;
}

export function project(point: LatLng, zoom: number): WorldPoint {
  const size = worldSize(zoom);
  const lat = (clampLatitude(point.latitude) * Math.PI) / 180;
  const x = ((point.longitude + 180) / 360) * size;
  const y = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * size;
  return { x, y };
}

export function unproject(point: WorldPoint, zoom: number): LatLng {
  const size = worldSize(zoom);
  const longitude = wrapLongitude((point.x / size) * 360 - 180);
  const n = Math.PI - (2 * Math.PI * point.y) / size;
  const latitude = clampLatitude((180 / Math.PI) * Math.atan(Math.sinh(n)));
  return { latitude, longitude };
}

/** Metres covered by one point of the map at `latitude`. */
export function metersPerPoint(latitude: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos((clampLatitude(latitude) * Math.PI) / 180)) / worldSize(zoom);
}

/** The centre after dragging the map by `dx`, `dy` points (the content follows the finger). */
export function panBy(center: LatLng, zoom: number, dx: number, dy: number): LatLng {
  const p = project(center, zoom);
  const size = worldSize(zoom);
  // Keep the centre's y inside the world so the map never shows past the top or bottom edge.
  const y = Math.max(0, Math.min(size, p.y - dy));
  return unproject({ x: p.x - dx, y }, zoom);
}

/**
 * The tiles that cover a `width` by `height` viewport centred on `center`, plus `margin` tiles on
 * each side so a short drag shows no gaps. Rows past the poles are left out; columns wrap.
 */
export function visibleTiles(center: LatLng, zoom: number, width: number, height: number, margin = 1): PlacedTile[] {
  const z = Math.round(zoom);
  const count = 2 ** z;
  const c = project(center, z);
  const originX = c.x - width / 2;
  const originY = c.y - height / 2;
  const firstCol = Math.floor(originX / TILE_SIZE) - margin;
  const lastCol = Math.floor((originX + width) / TILE_SIZE) + margin;
  const firstRow = Math.max(0, Math.floor(originY / TILE_SIZE) - margin);
  const lastRow = Math.min(count - 1, Math.floor((originY + height) / TILE_SIZE) + margin);
  const tiles: PlacedTile[] = [];
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = firstCol; col <= lastCol; col++) {
      tiles.push({
        // Keyed by the unwrapped column: at low zoom the same tile can show twice side by side.
        key: `${z}/${col}/${row}`,
        z,
        x: ((col % count) + count) % count,
        y: row,
        left: Math.round(col * TILE_SIZE - originX),
        top: Math.round(row * TILE_SIZE - originY),
      });
    }
  }
  return tiles;
}

/**
 * The closest whole zoom at which a circle of `radiusMeters` fits within `fraction` of the
 * viewport's shorter side.
 */
export function zoomToFit(radiusMeters: number, latitude: number, viewport: number, maxZoom: number, fraction = 0.8): number {
  const available = Math.max(1, viewport * fraction);
  for (let z = maxZoom; z > MIN_ZOOM; z--) {
    if ((2 * radiusMeters) / metersPerPoint(latitude, z) <= available) return z;
  }
  return MIN_ZOOM;
}

/** The radius of a circle in points at this zoom. */
export function radiusInPoints(radiusMeters: number, latitude: number, zoom: number): number {
  return radiusMeters / metersPerPoint(latitude, zoom);
}

/** Fills a `{z}/{x}/{y}` template. */
export function tileUrl(template: string, tile: { z: number; x: number; y: number }): string {
  return template.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y));
}
