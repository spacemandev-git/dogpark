/**
 * The plans, as data. Nothing else in the code base says what a plan allows: code asks
 * `Communities.limits`, and pages that describe plans read `PLANS`.
 */

import type { LimitName, PlanLimits } from './types.ts';

const MB = 1024 * 1024;
const GB = 1024 * MB;

export type PlanId = 'free' | 'plus' | 'selfhost';

export interface Plan {
  id: PlanId;
  name: string;
  /** Whether the platform's pages show it and offer it. `selfhost` is never shown or sold. */
  offered: boolean;
  /** Prices in US cents; null where there is none. */
  price: { month: number; year: number } | null;
  limits: PlanLimits;
  /** Member handles under the community's own domain (`name.their.domain`). */
  memberHandles: boolean;
  /** The small "Powered by Dog Park" line in the community's app. */
  poweredBy: boolean;
}

export const PLANS: Readonly<Record<PlanId, Plan>> = {
  free: {
    id: 'free',
    name: 'Free',
    offered: true,
    price: { month: 0, year: 0 },
    limits: { members: 150, groups: 10, storageBytes: 5 * GB, uploadBytes: 100 * MB, customDomains: 0 },
    memberHandles: false,
    poweredBy: true
  },
  plus: {
    id: 'plus',
    name: 'Plus',
    offered: true,
    price: { month: 2000, year: 20000 },
    limits: { members: null, groups: null, storageBytes: 50 * GB, uploadBytes: 500 * MB, customDomains: 1 },
    memberHandles: true,
    poweredBy: false
  },
  selfhost: {
    id: 'selfhost',
    name: 'Self-hosted',
    offered: false,
    price: null,
    // `uploadBytes` and `customDomains` are numbers in the contract; these are "as much as the
    // server and its proxy accept" and "as many as wanted".
    limits: { members: null, groups: null, storageBytes: null, uploadBytes: 4 * GB, customDomains: 100 },
    memberHandles: true,
    poweredBy: false
  }
};

/**
 * What no plan ever limits, named so pages can say so and so nobody adds a check for one: leaving
 * and safety are never paid features.
 */
export const NEVER_LIMITED = [
  'history',
  'export',
  'encryptedChat',
  'push',
  'rsvpsAndCheckIn',
  'addingOutsideGroups',
  'movingAGroupAway'
] as const;

/** Free communities one person may make before more need Plus or a site admin's allowance. */
export const FREE_COMMUNITIES_PER_PERSON = 1;

/** The share of a limit at which people are warned. */
export const WARNING_RATIO = 0.8;

export function isPlanId(value: unknown): value is PlanId {
  return value === 'free' || value === 'plus' || value === 'selfhost';
}

export function planOf(id: string): Plan {
  // An unknown plan (a row written by a newer release, a typo by hand) gets the free plan's limits
  // rather than none.
  return isPlanId(id) ? PLANS[id] : PLANS.free;
}

/** A site admin's limits for one community. A key present wins; null there is no limit. */
export type LimitOverrides = Partial<Record<LimitName, number | null>>;

const LIMIT_NAMES: readonly LimitName[] = ['members', 'groups', 'storageBytes', 'uploadBytes', 'customDomains'];

/** Validates overrides from an admin form or the database. Throws on anything else. */
export function parseOverrides(value: unknown): LimitOverrides {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Limit overrides must be an object.');
  const out: LimitOverrides = {};
  for (const [key, v] of Object.entries(value)) {
    if (!(LIMIT_NAMES as readonly string[]).includes(key)) throw new Error(`Unknown limit: ${key}`);
    if (v !== null && !(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)) {
      throw new Error(`Limit ${key} must be a whole number of at least 0, or null for no limit.`);
    }
    if (v === null && (key === 'uploadBytes' || key === 'customDomains')) {
      throw new Error(`Limit ${key} needs a number.`);
    }
    out[key as LimitName] = v as number | null;
  }
  return out;
}

export function limitsFor(plan: Plan, overrides: LimitOverrides): PlanLimits {
  const l: PlanLimits = { ...plan.limits };
  for (const name of LIMIT_NAMES) {
    if (name in overrides) (l as unknown as Record<LimitName, number | null>)[name] = overrides[name] ?? null;
  }
  return l;
}
