/**
 * Where a person is, and a group's posting area.
 *
 * A person has one last-known location, reported by their browser or phone. A group may set an
 * area (a point on the map and a radius in miles or kilometres); members whose last location is
 * outside it can read the group but not write in it. Holders of `manageGroup` are not held to it,
 * so the people who set the area cannot lock themselves out of their own group.
 *
 * atproto's data model has no floating-point numbers, so coordinates are decimal strings in
 * records (`AreaRecord`) and numbers everywhere else.
 */

export interface LatLng {
  latitude: number;
  longitude: number;
}

/** A person's last location, as the API returns it to them. `at` is when it was reported (ms). */
export interface LastLocation extends LatLng {
  at: number;
}

export const DISTANCE_UNITS = ['mi', 'km'] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

export interface GroupArea {
  center: LatLng;
  /** The radius in whole metres. */
  radiusMeters: number;
  /** How the group chose to show the radius. */
  unit: DistanceUnit;
}

/** A `GroupArea` as the group's settings record carries it. */
export interface AreaRecord {
  latitude: string;
  longitude: string;
  radiusMeters: number;
  unit: DistanceUnit;
}

export const AREA_LIMITS = {
  radiusMinMeters: 500,
  radiusMaxMeters: 1_000_000,
  /** A group's centre is kept to about a metre. */
  centerDecimals: 5,
  /**
   * A person's location is kept to about 100 metres: enough to tell inside from outside, and no
   * more precise than that needs.
   */
  personDecimals: 3,
} as const;

const METERS_PER: Record<DistanceUnit, number> = { mi: 1609.344, km: 1000 };
const EARTH_RADIUS_M = 6_371_008.8;

function round(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** A finite latitude and longitude in range, rounded to `decimals`. Null for anything else. */
export function normalizeLatLng(input: unknown, decimals: number = AREA_LIMITS.centerDecimals): LatLng | null {
  if (!input || typeof input !== 'object') return null;
  const { latitude, longitude } = input as { latitude?: unknown; longitude?: unknown };
  const lat = typeof latitude === 'string' && latitude.trim() !== '' ? Number(latitude) : latitude;
  const lng = typeof longitude === 'string' && longitude.trim() !== '' ? Number(longitude) : longitude;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  // `+ 0` turns -0 into 0, so a rounded value always prints the same way.
  return { latitude: round(lat, decimals) + 0, longitude: round(lng, decimals) + 0 };
}

/** A person's location as stored and checked: validated and rounded to `personDecimals`. */
export function normalizePersonLocation(input: unknown): LatLng | null {
  return normalizeLatLng(input, AREA_LIMITS.personDecimals);
}

/** Great-circle distance in metres (haversine). */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function toMeters(value: number, unit: DistanceUnit): number {
  return Math.round(value * METERS_PER[unit]);
}

/** A radius in the group's unit, to one decimal place. */
export function fromMeters(meters: number, unit: DistanceUnit): number {
  return round(meters / METERS_PER[unit], 1);
}

/** `5 mi`, `2.5 km`. Written by hand so every runtime formats it the same, whatever its locale tables. */
export function formatDistance(meters: number, unit: DistanceUnit): string {
  const value = fromMeters(meters, unit);
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

/** Validates and normalizes an area. Throws with a readable message when it is not one. */
export function normalizeArea(input: unknown): GroupArea {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('An area needs a centre and a radius');
  const value = input as { center?: unknown; radiusMeters?: unknown; unit?: unknown };
  const center = normalizeLatLng(value.center);
  if (!center) throw new Error('Pick the centre of the area on the map');
  const unit = value.unit === 'km' ? 'km' : value.unit === 'mi' ? 'mi' : null;
  if (!unit) throw new Error('The radius unit must be mi or km');
  const radius = value.radiusMeters;
  if (typeof radius !== 'number' || !Number.isFinite(radius)) throw new Error('The radius must be a number');
  const radiusMeters = Math.round(radius);
  if (radiusMeters < AREA_LIMITS.radiusMinMeters || radiusMeters > AREA_LIMITS.radiusMaxMeters) {
    throw new Error(
      `The radius must be between ${formatDistance(AREA_LIMITS.radiusMinMeters, unit)} and ${formatDistance(AREA_LIMITS.radiusMaxMeters, unit)}`,
    );
  }
  return { center, radiusMeters, unit };
}

export function areaRecord(area: GroupArea): AreaRecord {
  return {
    latitude: String(area.center.latitude),
    longitude: String(area.center.longitude),
    radiusMeters: area.radiusMeters,
    unit: area.unit,
  };
}

/** The area in a record, or null when there is none or it is malformed (records from other apps may be). */
export function areaFromRecord(raw: unknown): GroupArea | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  try {
    return normalizeArea({ center: { latitude: v.latitude, longitude: v.longitude }, radiusMeters: v.radiusMeters, unit: v.unit });
  } catch {
    return null;
  }
}

/** The JSON a `GroupRow.area` or `UserPrivateRow.location` column holds, parsed leniently. */
export function parseAreaColumn(json: string): GroupArea | null {
  if (!json) return null;
  try {
    return normalizeArea(JSON.parse(json));
  } catch {
    return null;
  }
}

export function parseLocationColumn(json: string): LastLocation | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json) as { at?: unknown };
    const point = normalizePersonLocation(raw);
    if (!point) return null;
    return { ...point, at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0 };
  } catch {
    return null;
  }
}

export type AreaDecision = { allowed: true } | { allowed: false; reason: 'noLocation' | 'outsideArea' };

/**
 * Whether someone whose last location is `location` may write in a group with `area`.
 * `exempt` is true for holders of `manageGroup`.
 */
export function checkArea(area: GroupArea | null | undefined, location: LatLng | null | undefined, exempt = false): AreaDecision {
  if (!area || exempt) return { allowed: true };
  if (!location) return { allowed: false, reason: 'noLocation' };
  return distanceMeters(area.center, location) <= area.radiusMeters ? { allowed: true } : { allowed: false, reason: 'outsideArea' };
}

export function areaDecisionMessage(decision: AreaDecision, area: GroupArea | null | undefined): string | null {
  if (decision.allowed) return null;
  const within = area ? `within ${formatDistance(area.radiusMeters, area.unit)} of its area` : 'in its area';
  switch (decision.reason) {
    case 'noLocation':
      return `Only people ${within} can post, comment or chat in this group. Share your location to join in; until then you can read along.`;
    case 'outsideArea':
      return `Only people ${within} can post, comment or chat in this group, and your last location is outside it. You can still read along, or update your location if you have moved.`;
  }
}
