/**
 * The one set of limits every community has, and the only place they are written down. Dog Park
 * is free for every community with every feature; what is limited is what costs the operator money
 * (media storage, very large uploads, custom domains' certificates). A site admin can change any
 * of them for one community (`LimitOverrides`). A self-hosted install has none, except a person's
 * own storage (`PERSONAL_STORAGE_BYTES`).
 *
 * A limit stops something new and never touches what is already there (CLAUDE.md, "Limits").
 */

import type { LimitName, Limits } from './types.ts';

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const LIMITS: Readonly<Limits> = {
  members: null,
  groups: null,
  storageBytes: 50 * GB,
  uploadBytes: 500 * MB,
  customDomains: 1
};

/**
 * A self-hosted install's (`SELF_HOSTED=1`). `uploadBytes` and `customDomains` are numbers in the
 * contract; these are "as much as the server and its proxy accept" and "as many as wanted".
 */
export const SELF_HOSTED_LIMITS: Readonly<Limits> = {
  members: null,
  groups: null,
  storageBytes: null,
  uploadBytes: 4 * GB,
  customDomains: 100
};

/**
 * What one person may keep outside any community: the files in their chats, and in groups that no
 * community here owns (a deleted community's, another deployment's). They count against no
 * community's storage, so without this they would count against nothing. It holds on a
 * self-hosted install too, whose one disk would otherwise fill from any stranger's chats.
 */
export const PERSONAL_STORAGE_BYTES = 5 * GB;

/**
 * What is never limited, named so pages can say so and so nobody adds a check for one: leaving
 * and safety never are.
 */
export const NEVER_LIMITED = [
  'history',
  'encryptedChat',
  'push',
  'rsvpsAndCheckIn',
  'addingOutsideGroups'
] as const;

/**
 * Communities one person may make, beyond which a site admin must allow more. An address is never
 * reused, so this is what stops one person taking many.
 */
export const COMMUNITIES_PER_PERSON = 3;

/**
 * Requests for an account from a country sign-up is not open to, said yes to in a day: by the
 * people who run one community, and by everyone together. Each yes is a new account on our PDS,
 * and these are apart from `SIGNUPS_PER_DAY`, so approvals can never use up the ordinary form's
 * share. A community may approve at all only once a site admin has allowed it.
 */
export const APPROVALS_PER_COMMUNITY_PER_DAY = 5;
export const APPROVALS_PER_DAY = 50;

/** How long one that was deleted still counts. */
export const DELETED_COUNTS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** The share of a limit at which people are warned. */
export const WARNING_RATIO = 0.8;

/** A site admin's limits for one community. A key present wins; null there is no limit. */
export type LimitOverrides = Partial<Record<LimitName, number | null>>;

export const LIMIT_NAMES: readonly LimitName[] = ['members', 'groups', 'storageBytes', 'uploadBytes', 'customDomains'];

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

/** The limits that apply: everyone's (or a self-hosted install's), with a site admin's overrides. */
export function limitsFor(overrides: LimitOverrides, selfHosted = false): Limits {
  const l: Limits = { ...(selfHosted ? SELF_HOSTED_LIMITS : LIMITS) };
  for (const name of LIMIT_NAMES) {
    if (name in overrides) (l as unknown as Record<LimitName, number | null>)[name] = overrides[name] ?? null;
  }
  return l;
}
