/**
 * Shared logic for reducers and views: who the caller is, what they may read, JSON columns,
 * and the paging walk over `(container, seq)` indexes. Nothing here is a module export.
 */

import { Range, SenderError, type InferSchema, type ReadonlyDbView, type ReducerCtx } from 'spacetimedb/server';
import type { Identity } from 'spacetimedb';
import spacetimedb from './schema.ts';
import { notifyLevelFor, notifySettingId } from '../../packages/shared/src/notify-settings.ts';

export { LIMITS, STDB_SERVICE_SUBJECT } from '../../packages/shared/src/constants.ts';
export { parseStdbSubject } from '../../packages/shared/src/stdb-subject.ts';

export type Schema = InferSchema<typeof spacetimedb>;
export type Ctx = ReducerCtx<Schema>;
export type Db = ReadonlyDbView<Schema>;

/**
 * Largest `limit` a paged view honours. `packages/stdb/src/sql.ts` applies the same cap when it
 * filters rows per subscription, so the two must change together.
 */
export const VIEW_LIMIT_MAX = 500;

export function nowMs(ctx: Ctx): number {
  return Number(ctx.timestamp.microsSinceUnixEpoch / 1000n);
}

export function id(...parts: (string | number)[]): string {
  return parts.join('#');
}

/** Parses a JSON string column that should hold a string array. Malformed values read as empty. */
export function stringArray(json: string): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

// ---- Caller ----------------------------------------------------------------

export function isOwner(db: Db, sender: Identity): boolean {
  const cfg = db.config.id.find(0);
  return cfg !== null && cfg !== undefined && cfg.owner.isEqual(sender);
}

export function requireOwner(ctx: Ctx): void {
  if (!isOwner(ctx.db, ctx.sender)) throw new SenderError('Only the Dog Park service may do this.');
}

/** The DID bound to an identity when it connected, or undefined. */
export function didOf(db: Db, sender: Identity): string | undefined {
  return db.identityMap.identity.find(sender)?.did ?? undefined;
}

export function requireDid(ctx: Ctx): string {
  const did = didOf(ctx.db, ctx.sender);
  if (!did) throw new SenderError('Sign in again to continue.');
  return did;
}

// ---- Groups ----------------------------------------------------------------

export function membershipOf(db: Db, groupDid: string, memberDid: string) {
  return db.membership.id.find(id(groupDid, memberDid)) ?? undefined;
}

/** Member, or the group is public. */
export function canReadGroup(db: Db, groupDid: string, me: string): boolean {
  if (membershipOf(db, groupDid, me)) return true;
  return db.group.did.find(groupDid)?.visibility === 'public';
}

export function rolesOf(db: Db, groupDid: string, me: string): string[] {
  const m = membershipOf(db, groupDid, me);
  return m ? stringArray(m.roles) : [];
}

export function hasPower(db: Db, groupDid: string, me: string, power: string): boolean {
  for (const roleId of rolesOf(db, groupDid, me)) {
    const role = db.role.id.find(id(groupDid, roleId));
    if (role && stringArray(role.powers).includes(power)) return true;
  }
  return false;
}

/** Whether a member may read a channel: `readRoles` empty, or one of their roles listed. */
export function canReadChannel(db: Db, channel: { groupDid: string; readRoles: string }, me: string): boolean {
  const m = membershipOf(db, channel.groupDid, me);
  if (!m) return false;
  const allowed = stringArray(channel.readRoles);
  if (allowed.length === 0) return true;
  const mine = stringArray(m.roles);
  return allowed.some((r) => mine.includes(r));
}

// ---- Paging ------------------------------------------------------------------

/**
 * Walks a `(container, seq)` index from `newest` downwards in growing windows and keeps the first
 * `limit` rows that pass `keep`, never going at or below `floor`. Each window is one index range
 * scan, so the cost is proportional to the rows returned (plus any hidden ones skipped), not to
 * the size of the container.
 */
export function newestRows<Row extends { seq: number }>(
  scan: (range: Range<number>) => Iterable<Row>,
  newest: number,
  limit: number,
  floor: number,
  keep: (row: NoInfer<Row>) => boolean,
): Row[] {
  const want = Math.min(Math.max(0, Math.floor(limit)), VIEW_LIMIT_MAX);
  const out: Row[] = [];
  if (want === 0) return out;
  let hi = newest;
  let window = Math.max(want, 16);
  while (out.length < want && hi > floor) {
    const lo = Math.max(floor, hi - window);
    const rows = [...scan(new Range({ tag: 'excluded', value: lo }, { tag: 'included', value: hi }))];
    rows.sort((a, b) => b.seq - a.seq);
    for (const row of rows) {
      if (out.length >= want) break;
      if (keep(row)) out.push(row);
    }
    hi = lo;
    window *= 2;
  }
  return out;
}

// ---- Notifications -----------------------------------------------------------

/**
 * How many notifications one person keeps. `my_notifications` reads all of a person's rows to
 * find the newest, so without a ceiling one busy (or targeted) account makes every evaluation of
 * its view, and every insert after it, slower for good.
 */
export const NOTIFICATIONS_KEPT = 500;

/**
 * Stores a notification and announces it to the API for push, as the recipient's notification
 * settings say: `off` stores nothing, `app` stores the row but does not announce it (the event
 * table exists only to drive push). Then drops the recipient's oldest past the ceiling.
 */
export function addNotification(
  ctx: Ctx,
  item: { recipientDid: string; kind: string; actorDid: string; groupDid: string; subjectUri: string; preview: string; createdAt: number; postUri?: string },
): void {
  const level = notifyLevelFor(item, (scope, target) => ctx.db.notifySetting.id.find(notifySettingId(item.recipientDid, scope, target))?.settings);
  if (level === 'off') return;
  const row = ctx.db.notification.insert({ ...item, postUri: item.postUri ?? '', id: 0n, readAt: 0 });
  if (level === 'push') ctx.db.notificationEvent.insert(row);
  const mine = [...ctx.db.notification.recipientDid.filter(item.recipientDid)];
  if (mine.length <= NOTIFICATIONS_KEPT) return;
  mine.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const old of mine.slice(0, mine.length - NOTIFICATIONS_KEPT)) ctx.db.notification.id.delete(old.id);
}

// ---- Validation ------------------------------------------------------------

export function maxLen(value: string, max: number, what: string): void {
  if (value.length > max) throw new SenderError(`${what} is too long.`);
}
