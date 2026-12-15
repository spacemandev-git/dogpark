/**
 * The communities service: every community, host, group link and plan held in memory for the
 * synchronous reads in `types.ts`, and the writes that change them. Each write is one transaction;
 * after it commits the memory is reloaded from the database, so what was read back is what was
 * stored. Provisioning, domains and billing build on this (`provisioning.ts`, `domains.ts`,
 * `billing.ts`) through `CommunityService.core`.
 *
 * The client must be made with `transform: postgres.camel`, as the app's `createSql` does.
 */

import type postgres from 'postgres';
import { randomBytes } from 'node:crypto';
import { checkDomain, handleLabelProblem, normalizeHost, slugProblem } from './names.ts';
import {
  FREE_COMMUNITIES_PER_PERSON,
  WARNING_RATIO,
  isPlanId,
  limitsFor,
  parseOverrides,
  planOf,
  PLANS,
  type LimitOverrides,
  type Plan,
  type PlanId
} from './plans.ts';
import type {
  Communities,
  Community,
  CommunityStatus,
  Did,
  LimitCheck,
  LimitName,
  PlanLimits,
  Site,
  Usage
} from './types.ts';

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

const DAY = 24 * 60 * 60 * 1000;
/** A past-due community keeps everything working for this long. */
export const PAST_DUE_GRACE_MS = 14 * DAY;
/** Member handles under a domain keep resolving this long after the plan that allowed them ends. */
export const HANDLE_LAPSE_MS = 90 * DAY;

export type ErrorCode =
  | 'slug-invalid'
  | 'slug-taken'
  | 'invalid'
  | 'not-found'
  | 'group-taken'
  | 'domain-invalid'
  | 'domain-taken'
  | 'domain-not-verified'
  | 'limit'
  | 'billing-disabled'
  | 'already-subscribed'
  | 'resubscribe-after'
  | 'conflict';

/** A refusal the app turns into a message. `code` is stable; `message` is for logs. */
export class CommunityError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CommunityError';
  }
}

export type Log = (line: string, fields?: Record<string, unknown>) => void;

export interface CommunitiesOptions {
  db: Sql;
  /** `dogpark.space`, or `localhost` in development. Communities answer at `<slug>.<platformHost>`. */
  platformHost: string;
  /** `https://dogpark.space`, or `http://localhost:5173`: the scheme and port links are built with. */
  platformOrigin: string;
  now?: () => number;
  log?: Log;
  /** The plan new communities start on: `selfhost` for a single-community install. */
  defaultPlan?: PlanId;
}

// --- Rows as held in memory ------------------------------------------------------------------

export interface CommunityRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  accent: string;
  listed: boolean;
  iconVersion: number;
  status: CommunityStatus;
  provisionStep: 'made' | 'group_created' | 'handle_set' | 'active';
  provisionKey: string;
  provisionError: string;
  homeGroupDid: string | null;
  plan: string;
  limitOverrides: LimitOverrides;
  needsPaidPlan: boolean;
  handlesLapsedAt: number | null;
  createdBy: string;
  createdAt: number;
}

export interface DomainRow {
  id: string;
  communityId: string;
  host: string;
  token: string;
  status: 'pending' | 'verified' | 'failed';
  isPrimary: boolean;
  certStatus: 'none' | 'pending' | 'issued' | 'failed';
  certDetail: string;
  handlesReady: boolean;
  misses: number;
  failingSince: number | null;
  lastCheckedAt: number | null;
  verifiedAt: number | null;
  createdAt: number;
}

export type BillingState = 'none' | 'active' | 'past_due' | 'cancelling' | 'cancelled';

export interface BillingRow {
  communityId: string;
  customerId: string | null;
  subscriptionId: string | null;
  state: BillingState;
  billingInterval: string | null;
  periodEnd: number | null;
  pastDueSince: number | null;
  lastEventAt: number;
}

interface Snapshot {
  rows: Map<string, CommunityRow>;
  slugs: Map<string, string>;
  domains: Map<string, DomainRow[]>;
  verifiedHosts: Map<string, DomainRow>;
  groups: Map<string, Did[]>;
  groupOwner: Map<Did, string>;
  billing: Map<string, BillingRow>;
  handles: Map<string, { communityId: string; did: Did }>;
}

const ms = (d: Date | null | undefined): number | null => (d ? d.getTime() : null);

// --- What the rest of the package reaches through ---------------------------------------------

export interface Core {
  db: Sql;
  now(): number;
  log: Log;
  platformHost: string;
  refresh(): Promise<void>;
  row(id: string): CommunityRow | null;
  domains(id: string): readonly DomainRow[];
  billing(id: string): BillingRow | null;
  /** The plan whose features apply now (a lapsed grace period counts as free). */
  effectivePlan(id: string): Plan;
  subdomainHost(slug: string): string;
  originFor(host: string): string;
  /** Hosts nobody may claim as a custom domain. */
  ownDomains(): readonly string[];
  lock(tx: Tx, key: string): Promise<void>;
}

export interface IconInput {
  contentType: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

export interface CreateInput {
  slug: string;
  name: string;
  description?: string;
  accent: string;
  listed?: boolean;
  createdBy: Did;
}

export interface CommunityService extends Communities {
  core: Core;
  /** Makes a community in `provisioning`. Then run the provisioner (`provisioning.ts`). */
  create(input: CreateInput): Promise<{ community: Community; needsPaidPlan: boolean }>;
  /** Whether a slug is free to take, for the form as someone types. */
  slugAvailable(slug: string): Promise<{ ok: true } | { ok: false; reason: 'invalid' | 'reserved' | 'taken' }>;
  updateDetails(id: string, input: { name?: string; description?: string; accent?: string; listed?: boolean }): Promise<Community>;
  setIcon(id: string, icon: IconInput): Promise<Community>;
  clearIcon(id: string): Promise<Community>;
  icon(id: string): Promise<(IconInput & { version: number }) | null>;
  suspend(id: string): Promise<Community>;
  restore(id: string): Promise<Community>;
  /** Removes a community. Its slug stays taken forever. */
  remove(id: string): Promise<void>;
  /** A site admin sets the plan by hand (always, and the only way when billing is not configured). */
  setPlan(id: string, plan: PlanId): Promise<Community>;
  setLimitOverrides(id: string, overrides: unknown): Promise<void>;
  /** A site admin lets one person make `extraFree` more free communities. */
  setAllowance(did: Did, extraFree: number): Promise<void>;
  /** A group of this community is moving away (never limited). The home group cannot. */
  releaseGroup(communityId: string, groupDid: Did): Promise<void>;
  /** The communities a person made, for the platform's account page. */
  madeBy(did: Did): readonly Community[];
  /** Every community, for the directory (filter on `listed` and `status`). */
  all(): readonly Community[];
  /** Gives a member `label.<domain>` under the community's verified domain. Plus only. */
  setMemberHandle(communityId: string, did: Did, label: string): Promise<string>;
  removeMemberHandle(communityId: string, did: Did): Promise<void>;
  /** The member handle a person has in this community, if any. */
  memberHandle(communityId: string, did: Did): string | null;
  /**
   * `check` inside the caller's transaction, holding a lock on this community's count until it
   * commits. Use it where two requests could both take the last place (joins, uploads): call it,
   * then write the row in the same transaction.
   */
  checkInTx(tx: Tx, communityId: string, name: LimitName, adding?: number): Promise<LimitCheck>;
  limits: Communities['limits'] & {
    /** Every limit at 80% or more of its value, for the admin page. */
    warnings(communityId: string): Promise<{ name: LimitName; limit: number; used: number }[]>;
  };
}

// --- Implementation --------------------------------------------------------------------------

export async function createCommunities(options: CommunitiesOptions): Promise<CommunityService> {
  const db = options.db;
  const now = options.now ?? Date.now;
  const log: Log = options.log ?? (() => {});
  const platformHost = options.platformHost.toLowerCase();
  const origin = new URL(options.platformOrigin);
  const defaultPlan = options.defaultPlan ?? 'free';

  let snap: Snapshot = emptySnapshot();
  const added = new Map<string, Set<Did>>(); // `${cid}\n${did}` -> groups
  const addedIn = new Map<string, Set<string>>(); // `${groupDid}\n${did}` -> communities
  let built = new Map<string, { community: Community; validUntil: number }>();
  const listeners = new Set<(change: { communityId: string }) => void>();
  const moved = (communityId: string) => {
    for (const tell of listeners) tell({ communityId });
  };
  let refreshStarted = 0;
  let refreshApplied = 0;

  function emptySnapshot(): Snapshot {
    return {
      rows: new Map(),
      slugs: new Map(),
      domains: new Map(),
      verifiedHosts: new Map(),
      groups: new Map(),
      groupOwner: new Map(),
      billing: new Map(),
      handles: new Map()
    };
  }

  async function load(): Promise<Snapshot> {
    const s = emptySnapshot();
    const [rows, domains, groups, billing, handles] = await Promise.all([
      db`SELECT * FROM communities`,
      db`SELECT * FROM community_domains ORDER BY created_at, id`,
      db`SELECT group_did, community_id, is_home FROM community_groups ORDER BY is_home DESC, claimed_at, group_did`,
      db`SELECT * FROM community_billing`,
      db`SELECT handle, community_id, member_did FROM community_handles`
    ]);
    for (const r of rows) {
      const row: CommunityRow = {
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        accent: r.accent,
        listed: r.listed,
        iconVersion: r.iconVersion,
        status: r.status,
        provisionStep: r.provisionStep,
        provisionKey: r.provisionKey,
        provisionError: r.provisionError,
        homeGroupDid: r.homeGroupDid,
        plan: r.plan,
        limitOverrides: safeOverrides(r.limitOverrides),
        needsPaidPlan: r.needsPaidPlan,
        handlesLapsedAt: ms(r.handlesLapsedAt),
        createdBy: r.createdBy,
        createdAt: r.createdAt.getTime()
      };
      s.rows.set(row.id, row);
      s.slugs.set(row.slug, row.id);
    }
    for (const d of domains) {
      const row: DomainRow = {
        id: d.id,
        communityId: d.communityId,
        host: d.host,
        token: d.token,
        status: d.status,
        isPrimary: d.isPrimary,
        certStatus: d.certStatus,
        certDetail: d.certDetail,
        handlesReady: d.handlesReady,
        misses: d.misses,
        failingSince: ms(d.failingSince),
        lastCheckedAt: ms(d.lastCheckedAt),
        verifiedAt: ms(d.verifiedAt),
        createdAt: d.createdAt.getTime()
      };
      push(s.domains, row.communityId, row);
      if (row.status === 'verified') s.verifiedHosts.set(row.host, row);
    }
    for (const g of groups) {
      push(s.groups, g.communityId, g.groupDid);
      s.groupOwner.set(g.groupDid, g.communityId);
    }
    for (const b of billing) {
      s.billing.set(b.communityId, {
        communityId: b.communityId,
        customerId: b.customerId,
        subscriptionId: b.subscriptionId,
        state: b.state,
        billingInterval: b.billingInterval,
        periodEnd: ms(b.periodEnd),
        pastDueSince: ms(b.pastDueSince),
        lastEventAt: Number(b.lastEventAt)
      });
    }
    for (const h of handles) s.handles.set(h.handle, { communityId: h.communityId, did: h.memberDid });
    return s;
  }

  function safeOverrides(v: unknown): LimitOverrides {
    try {
      return parseOverrides(v ?? {});
    } catch (err) {
      log('communities: ignoring bad limit overrides', { error: String(err) });
      return {};
    }
  }

  async function refresh(): Promise<void> {
    // A refresh started later saw at least as much as one started earlier, so an earlier one
    // finishing last must not put older data back.
    const mine = ++refreshStarted;
    const next = await load();
    if (mine < refreshApplied) return;
    refreshApplied = mine;
    snap = next;
    built = new Map();
  }

  async function loadAdded(): Promise<void> {
    const rows = await db`SELECT community_id, member_did, group_did FROM community_added_groups`;
    for (const r of rows) noteAdded(r.communityId, r.memberDid, r.groupDid, true);
  }

  function noteAdded(cid: string, did: Did, groupDid: Did, on: boolean) {
    const k1 = `${cid}\n${did}`;
    const k2 = `${groupDid}\n${did}`;
    if (on) {
      getSet(added, k1).add(groupDid);
      getSet(addedIn, k2).add(cid);
    } else {
      added.get(k1)?.delete(groupDid);
      addedIn.get(k2)?.delete(cid);
    }
  }

  // --- Plans, hosts and the Community object -------------------------------------------------

  /**
   * When a paid plan stops applying on its own, without another event: the end of a cancelled
   * subscription's paid period, or the end of a failed renewal's grace. Null while it runs on.
   */
  function paidFeaturesEnd(id: string): number | null {
    const b = snap.billing.get(id);
    if (b?.state === 'past_due' && b.pastDueSince !== null) return b.pastDueSince + PAST_DUE_GRACE_MS;
    if (b?.state === 'cancelling') return b.periodEnd ?? 0;
    return null;
  }

  function effectivePlan(id: string): Plan {
    const row = snap.rows.get(id);
    if (!row) return PLANS.free;
    const plan = planOf(row.plan);
    const end = paidFeaturesEnd(id);
    if (plan.id === 'plus' && end !== null && now() >= end) return PLANS.free;
    return plan;
  }

  /** When the community's effective plan or hosts may next change with time alone. */
  function nextBoundary(id: string): number {
    const b = snap.billing.get(id);
    const row = snap.rows.get(id);
    const times: number[] = [];
    const end = paidFeaturesEnd(id);
    if (end !== null) times.push(end);
    if (b?.state === 'cancelling' && b.periodEnd !== null) times.push(b.periodEnd + HANDLE_LAPSE_MS);
    if (row?.handlesLapsedAt) times.push(row.handlesLapsedAt + HANDLE_LAPSE_MS);
    const t = now();
    const future = times.filter((x) => x > t);
    return future.length ? Math.min(...future) : Number.POSITIVE_INFINITY;
  }

  function limitsOf(id: string): PlanLimits {
    const row = snap.rows.get(id);
    return limitsFor(effectivePlan(id), row?.limitOverrides ?? {});
  }

  function subdomainHost(slug: string): string {
    return `${slug}.${platformHost}`;
  }

  function originFor(host: string): string {
    return `${origin.protocol}//${host}${origin.port ? `:${origin.port}` : ''}`;
  }

  /** The verified domains this community's plan lets it serve, the primary first. */
  function servedDomains(id: string): DomainRow[] {
    const allowed = limitsOf(id).customDomains;
    const verified = (snap.domains.get(id) ?? []).filter((d) => d.status === 'verified');
    verified.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || (a.verifiedAt ?? 0) - (b.verifiedAt ?? 0));
    return verified.slice(0, Math.max(0, allowed));
  }

  function community(id: string): Community | null {
    const cached = built.get(id);
    if (cached && now() < cached.validUntil) return cached.community;
    const row = snap.rows.get(id);
    if (!row) return null;
    const sub = subdomainHost(row.slug);
    const served = servedDomains(id);
    const primary = served.find((d) => d.isPrimary && d.certStatus === 'issued');
    const c: Community = Object.freeze({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      status: row.status,
      plan: row.plan,
      homeGroupDid: row.homeGroupDid,
      listed: row.listed,
      brand: Object.freeze({ accent: row.accent, iconVersion: row.iconVersion }),
      primaryHost: primary ? primary.host : sub,
      hosts: Object.freeze([...(primary ? [primary.host] : []), sub, ...served.filter((d) => d !== primary).map((d) => d.host)]),
      createdBy: row.createdBy,
      createdAt: row.createdAt
    });
    built.set(id, { community: c, validUntil: nextBoundary(id) });
    return c;
  }

  function require(id: string): CommunityRow {
    const row = snap.rows.get(id);
    if (!row) throw new CommunityError('not-found', 'No such community.');
    return row;
  }

  function ownDomains(): string[] {
    return [platformHost, 'localhost'];
  }

  async function lock(tx: Tx, key: string): Promise<void> {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  // --- Usage ---------------------------------------------------------------------------------

  async function countMembers(q: Sql | Tx, homeGroupDid: string | null): Promise<number> {
    if (!homeGroupDid) return 0;
    // The same rule as `social_groups.member_count` (src/lib/server/social/db/counters.ts), but
    // counted live so a check inside a transaction sees the rows committed just before it.
    const [r] = await q`
      SELECT count(*)::int AS n
        FROM social_memberships m
       WHERE m.group_did = ${homeGroupDid}
         AND NOT (m.role_ids && ARRAY(SELECT r.role_id FROM social_roles r WHERE r.group_did = ${homeGroupDid} AND r.is_bot))
    `;
    return r!.n as number;
  }

  async function countStorage(q: Sql | Tx, groups: readonly Did[]): Promise<number> {
    if (groups.length === 0) return 0;
    const [r] = await q`
      SELECT coalesce(sum(size), 0)::float8 AS n
        FROM social_media
       WHERE scope_kind = 'group' AND scope_id = ANY(${groups as Did[]}) AND status <> 'failed'
    `;
    return Number(r!.n);
  }

  async function used(q: Sql | Tx, id: string, name: LimitName): Promise<number> {
    const row = require(id);
    switch (name) {
      case 'members':
        return countMembers(q, row.homeGroupDid);
      // Groups and domains are counted in the database, not memory, so a check under `checkInTx`
      // sees a claim another request committed a moment ago.
      case 'groups': {
        const [r] = await q`SELECT count(*)::int AS n FROM community_groups WHERE community_id = ${id} AND NOT is_home`;
        return r!.n as number;
      }
      case 'storageBytes':
        return countStorage(q, snap.groups.get(id) ?? []);
      case 'customDomains': {
        const [r] = await q`SELECT count(*)::int AS n FROM community_domains WHERE community_id = ${id} AND status <> 'failed'`;
        return r!.n as number;
      }
      case 'uploadBytes':
        return 0;
    }
  }

  async function checkWith(q: Sql | Tx, id: string, name: LimitName, adding = 1): Promise<LimitCheck> {
    const limit = limitsOf(id)[name];
    if (name === 'uploadBytes') {
      // One upload against the largest allowed; nothing accumulates.
      return adding <= (limit as number) ? { ok: true } : { ok: false, name, limit: limit as number, used: adding };
    }
    if (limit === null) return { ok: true };
    const n = await used(q, id, name);
    // Only what is new is refused: being over already (after a downgrade) refuses more, and
    // touches nothing that is there.
    if (n + adding > limit) return { ok: false, name, limit, used: n };
    if (n + adding >= Math.ceil(limit * WARNING_RATIO)) return { ok: true, warning: { name, limit, used: n + adding } };
    return { ok: true };
  }

  // --- Writes --------------------------------------------------------------------------------

  async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const out = (await db.begin((tx) => fn(tx))) as T;
    await refresh();
    return out;
  }

  function validName(v: unknown): string {
    const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    if (s.length < 1 || s.length > 60) throw new CommunityError('invalid', 'A name is 1 to 60 characters.');
    return s;
  }
  function validDescription(v: unknown): string {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length > 300) throw new CommunityError('invalid', 'A description is at most 300 characters.');
    return s;
  }
  function validAccent(v: unknown): string {
    if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) throw new CommunityError('invalid', 'The accent is #rrggbb.');
    return v.toLowerCase();
  }

  const service: CommunityService = {
    core: {
      db,
      now,
      log,
      platformHost,
      refresh,
      row: (id) => snap.rows.get(id) ?? null,
      domains: (id) => snap.domains.get(id) ?? [],
      billing: (id) => snap.billing.get(id) ?? null,
      effectivePlan,
      subdomainHost,
      originFor,
      ownDomains,
      lock
    },

    siteFor(rawHost: string): Site {
      const host = normalizeHost(rawHost);
      if (!host) return { kind: 'unknown' };
      if (host === platformHost || host === `www.${platformHost}`) return { kind: 'platform' };
      const suffix = `.${platformHost}`;
      if (host.endsWith(suffix)) {
        const label = host.slice(0, -suffix.length);
        if (label.includes('.')) return { kind: 'unknown' };
        const c = service.bySlug(label);
        return c ? { kind: 'community', community: c } : { kind: 'unknown' };
      }
      const d = snap.verifiedHosts.get(host);
      if (!d) return { kind: 'unknown' };
      const c = community(d.communityId);
      if (!c) return { kind: 'unknown' };
      if (!c.hosts.includes(host)) return { kind: 'community', community: c, redirectTo: originFor(subdomainHost(c.slug)) };
      return { kind: 'community', community: c };
    },

    bySlug(slug) {
      const id = snap.slugs.get(slug.toLowerCase());
      return id ? community(id) : null;
    },

    byId: (id) => community(id),

    communityOf(groupDid) {
      const id = snap.groupOwner.get(groupDid);
      return id ? community(id) : null;
    },

    groupsOf: (id) => snap.groups.get(id) ?? [],

    homeOf(groupDid) {
      const id = snap.groupOwner.get(groupDid);
      return id && snap.rows.get(id)?.homeGroupDid === groupDid ? id : null;
    },

    addedGroups(cid, did) {
      return [...(added.get(`${cid}\n${did}`) ?? [])];
    },

    addedIn(groupDid, did) {
      return [...(addedIn.get(`${groupDid}\n${did}`) ?? [])];
    },

    async addGroup(cid, did, groupDid) {
      require(cid);
      // A group of this very community is already in its app.
      if (snap.groupOwner.get(groupDid) === cid) return;
      await db`
        INSERT INTO community_added_groups (community_id, member_did, group_did, added_at)
        VALUES (${cid}, ${did}, ${groupDid}, ${new Date(now())})
        ON CONFLICT DO NOTHING
      `;
      noteAdded(cid, did, groupDid, true);
    },

    async removeAddedGroup(cid, did, groupDid) {
      await db`DELETE FROM community_added_groups WHERE community_id = ${cid} AND member_did = ${did} AND group_did = ${groupDid}`;
      noteAdded(cid, did, groupDid, false);
    },

    async claimGroup(cid, groupDid) {
      require(cid);
      await write(async (tx) => {
        const [r] = await tx`
          INSERT INTO community_groups (group_did, community_id, claimed_at)
          VALUES (${groupDid}, ${cid}, ${new Date(now())})
          ON CONFLICT (group_did) DO UPDATE SET group_did = EXCLUDED.group_did
          RETURNING community_id
        `;
        if (r!.communityId !== cid) throw new CommunityError('group-taken', 'That group belongs to another community.');
        // Someone who had added it from outside now sees it as the community's own.
        await tx`DELETE FROM community_added_groups WHERE community_id = ${cid} AND group_did = ${groupDid}`;
      });
      for (const [k, set] of addedIn) {
        if (k.startsWith(`${groupDid}\n`) && set.has(cid)) noteAdded(cid, k.slice(groupDid.length + 1), groupDid, false);
      }
      moved(cid);
    },

    async forgetGroup(groupDid) {
      await write(async (tx) => {
        await tx`DELETE FROM community_groups WHERE group_did = ${groupDid} AND NOT is_home`;
        await tx`DELETE FROM community_added_groups WHERE group_did = ${groupDid}`;
      });
      for (const [k, set] of addedIn) {
        if (!k.startsWith(`${groupDid}\n`)) continue;
        const did = k.slice(groupDid.length + 1);
        for (const cid of [...set]) noteAdded(cid, did, groupDid, false);
      }
    },

    async releaseGroup(cid, groupDid) {
      const row = require(cid);
      if (row.homeGroupDid === groupDid) throw new CommunityError('invalid', 'The home group is the community; it cannot leave it.');
      await write((tx) => tx`DELETE FROM community_groups WHERE group_did = ${groupDid} AND community_id = ${cid}`);
      moved(cid);
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    originOf(cid) {
      const c = community(cid);
      if (!c) throw new CommunityError('not-found', 'No such community.');
      return originFor(c.primaryHost);
    },

    handleFor(rawHost) {
      const host = normalizeHost(rawHost);
      if (!host) return null;
      const h = snap.handles.get(host);
      if (!h) return null;
      const row = snap.rows.get(h.communityId);
      if (!row || row.status === 'suspended') return null;
      const parent = host.slice(host.indexOf('.') + 1);
      const domain = (snap.domains.get(h.communityId) ?? []).find((d) => d.host === parent && d.status === 'verified');
      if (!domain) return null;
      if (effectivePlan(row.id).memberHandles) return h.did;
      // The plan ended: they keep working for a while so people can move to another handle.
      const lapsed = row.handlesLapsedAt ?? graceEnd(row.id);
      return lapsed !== null && now() < lapsed + HANDLE_LAPSE_MS ? h.did : null;
    },

    limits: {
      of: (id) => {
        require(id);
        return limitsOf(id);
      },
      async usage(id): Promise<Usage> {
        const row = require(id);
        const groups = snap.groups.get(id) ?? [];
        const [members, storageBytes] = await Promise.all([countMembers(db, row.homeGroupDid), countStorage(db, groups)]);
        return { members, groups: groups.filter((g) => g !== row.homeGroupDid).length, storageBytes };
      },
      check: (id, name, adding) => checkWith(db, id, name, adding),
      async warnings(id) {
        const limits = limitsOf(id);
        const out: { name: LimitName; limit: number; used: number }[] = [];
        for (const name of ['members', 'groups', 'storageBytes', 'customDomains'] as const) {
          const limit = limits[name];
          if (limit === null || limit === 0) continue;
          const n = await used(db, id, name);
          if (n >= limit * WARNING_RATIO) out.push({ name, limit, used: n });
        }
        return out;
      }
    },

    async checkInTx(tx, id, name, adding) {
      await lock(tx, `community-limit:${id}:${name}`);
      return checkWith(tx, id, name, adding);
    },

    async slugAvailable(raw) {
      const slug = raw.trim().toLowerCase();
      const problem = slugProblem(slug);
      if (problem) return { ok: false, reason: problem === 'reserved' ? 'reserved' : 'invalid' };
      const [r] = await db`SELECT 1 AS x FROM community_slugs WHERE slug = ${slug}`;
      return r ? { ok: false, reason: 'taken' } : { ok: true };
    },

    async create(input) {
      const slug = String(input.slug ?? '').trim().toLowerCase();
      const problem = slugProblem(slug);
      if (problem) throw new CommunityError('slug-invalid', `Slug refused: ${problem}`, { problem });
      const name = validName(input.name);
      const description = validDescription(input.description ?? '');
      const accent = validAccent(input.accent);
      if (typeof input.createdBy !== 'string' || !input.createdBy.startsWith('did:')) {
        throw new CommunityError('invalid', 'createdBy must be a DID.');
      }
      const at = new Date(now());
      const result = await write(async (tx) => {
        // One person making two at once must not get two free ones.
        await lock(tx, `community-create:${input.createdBy}`);
        const [taken] = await tx`
          INSERT INTO community_slugs (slug, community_id, taken_at)
          VALUES (${slug}, gen_random_uuid(), ${at})
          ON CONFLICT (slug) DO NOTHING
          RETURNING community_id
        `;
        if (!taken) throw new CommunityError('slug-taken', 'That address is taken.');
        let needsPaidPlan = false;
        if (defaultPlan === 'free') {
          const [{ n }] = (await tx`
            SELECT count(*)::int AS n FROM communities WHERE created_by = ${input.createdBy} AND NOT needs_paid_plan
          `) as unknown as [{ n: number }];
          const [allow] = await tx`SELECT extra_free FROM community_allowances WHERE did = ${input.createdBy}`;
          needsPaidPlan = n >= FREE_COMMUNITIES_PER_PERSON + ((allow?.extraFree as number | undefined) ?? 0);
        }
        await tx`
          INSERT INTO communities (id, slug, name, description, accent, listed, plan, provision_key,
                                   needs_paid_plan, created_by, created_at, updated_at)
          VALUES (${taken.communityId}, ${slug}, ${name}, ${description}, ${accent}, ${input.listed ?? false},
                  ${defaultPlan}, ${randomBytes(16).toString('hex')}, ${needsPaidPlan}, ${input.createdBy}, ${at}, ${at})
        `;
        return { id: taken.communityId as string, needsPaidPlan };
      });
      log('communities: created', { id: result.id, slug });
      return { community: community(result.id)!, needsPaidPlan: result.needsPaidPlan };
    },

    async updateDetails(id, input) {
      require(id);
      const name = input.name === undefined ? null : validName(input.name);
      const description = input.description === undefined ? null : validDescription(input.description);
      const accent = input.accent === undefined ? null : validAccent(input.accent);
      const listed = input.listed === undefined ? null : Boolean(input.listed);
      await write(
        (tx) => tx`
          UPDATE communities SET
            name = coalesce(${name}, name),
            description = coalesce(${description}, description),
            accent = coalesce(${accent}, accent),
            listed = coalesce(${listed}::boolean, listed),
            updated_at = ${new Date(now())}
          WHERE id = ${id}
        `
      );
      return community(id)!;
    },

    async setIcon(id, icon) {
      require(id);
      if (!/^image\/(png|jpeg|webp)$/.test(icon.contentType)) throw new CommunityError('invalid', 'An icon is PNG, JPEG or WebP.');
      if (icon.bytes.byteLength === 0 || icon.bytes.byteLength > 512 * 1024) throw new CommunityError('invalid', 'An icon is at most 512 KB.');
      if (!(icon.width > 0 && icon.height > 0 && icon.width <= 2048 && icon.height <= 2048)) {
        throw new CommunityError('invalid', 'Icon dimensions out of range.');
      }
      const at = new Date(now());
      await write(async (tx) => {
        await tx`
          INSERT INTO community_icons (community_id, content_type, bytes, width, height, updated_at)
          VALUES (${id}, ${icon.contentType}, ${Buffer.from(icon.bytes)}, ${icon.width}, ${icon.height}, ${at})
          ON CONFLICT (community_id) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes,
            width = EXCLUDED.width, height = EXCLUDED.height, updated_at = EXCLUDED.updated_at
        `;
        await tx`UPDATE communities SET icon_version = nextval('community_icon_version_seq'), updated_at = ${at} WHERE id = ${id}`;
      });
      return community(id)!;
    },

    async clearIcon(id) {
      require(id);
      await write(async (tx) => {
        await tx`DELETE FROM community_icons WHERE community_id = ${id}`;
        await tx`UPDATE communities SET icon_version = 0, updated_at = ${new Date(now())} WHERE id = ${id}`;
      });
      return community(id)!;
    },

    async icon(id) {
      const [r] = await db`
        SELECT i.content_type, i.bytes, i.width, i.height, c.icon_version
          FROM community_icons i JOIN communities c ON c.id = i.community_id
         WHERE i.community_id = ${id}
      `;
      if (!r) return null;
      return { contentType: r.contentType, bytes: new Uint8Array(r.bytes), width: r.width, height: r.height, version: r.iconVersion };
    },

    async suspend(id) {
      require(id);
      const at = new Date(now());
      await write((tx) => tx`UPDATE communities SET status = 'suspended', suspended_at = ${at}, updated_at = ${at} WHERE id = ${id}`);
      log('communities: suspended', { id });
      return community(id)!;
    },

    async restore(id) {
      require(id);
      await write(
        (tx) => tx`
          UPDATE communities
             SET status = CASE WHEN provision_step = 'active' THEN 'active' ELSE 'provisioning' END,
                 suspended_at = NULL, updated_at = ${new Date(now())}
           WHERE id = ${id} AND status = 'suspended'
        `
      );
      log('communities: restored', { id });
      return community(id)!;
    },

    async remove(id) {
      await write((tx) => tx`DELETE FROM communities WHERE id = ${id}`);
      log('communities: removed', { id });
    },

    async setPlan(id, plan) {
      require(id);
      if (!isPlanId(plan)) throw new CommunityError('invalid', 'Unknown plan.');
      await write((tx) => applyPlan(tx, id, plan));
      return community(id)!;
    },

    async setLimitOverrides(id, overrides) {
      require(id);
      let parsed: LimitOverrides;
      try {
        parsed = parseOverrides(overrides);
      } catch (err) {
        throw new CommunityError('invalid', err instanceof Error ? err.message : String(err));
      }
      await write((tx) => tx`UPDATE communities SET limit_overrides = ${tx.json(parsed as postgres.JSONValue)}, updated_at = ${new Date(now())} WHERE id = ${id}`);
    },

    async setAllowance(did, extraFree) {
      if (!Number.isSafeInteger(extraFree) || extraFree < 0) throw new CommunityError('invalid', 'extraFree is a whole number.');
      await db`
        INSERT INTO community_allowances (did, extra_free, updated_at) VALUES (${did}, ${extraFree}, ${new Date(now())})
        ON CONFLICT (did) DO UPDATE SET extra_free = EXCLUDED.extra_free, updated_at = EXCLUDED.updated_at
      `;
    },

    madeBy(did) {
      return [...snap.rows.values()].filter((r) => r.createdBy === did).map((r) => community(r.id)!);
    },

    all() {
      return [...snap.rows.keys()].map((id) => community(id)!);
    },

    async setMemberHandle(cid, did, rawLabel) {
      require(cid);
      if (!effectivePlan(cid).memberHandles) throw new CommunityError('limit', 'Member handles need the Plus plan.');
      const label = rawLabel.trim().toLowerCase();
      if (handleLabelProblem(label)) throw new CommunityError('invalid', 'That name cannot be a handle.');
      const domain = servedDomains(cid).find((d) => d.isPrimary && d.handlesReady);
      if (!domain) throw new CommunityError('domain-not-verified', 'The community domain is not set up for member handles.');
      const handle = `${label}.${domain.host}`;
      const ok = checkDomain(handle, ownDomains());
      if (!ok.ok) throw new CommunityError('invalid', 'That name cannot be a handle.');
      await write(async (tx) => {
        await tx`DELETE FROM community_handles WHERE community_id = ${cid} AND member_did = ${did}`;
        const [r] = await tx`
          INSERT INTO community_handles (handle, community_id, member_did, created_at)
          VALUES (${handle}, ${cid}, ${did}, ${new Date(now())})
          ON CONFLICT (handle) DO NOTHING RETURNING handle
        `;
        if (!r) throw new CommunityError('conflict', 'Someone already has that handle.');
      });
      return handle;
    },

    async removeMemberHandle(cid, did) {
      await write((tx) => tx`DELETE FROM community_handles WHERE community_id = ${cid} AND member_did = ${did}`);
    },

    memberHandle(cid, did) {
      for (const [handle, h] of snap.handles) if (h.communityId === cid && h.did === did) return handle;
      return null;
    }
  };

  function graceEnd(id: string): number | null {
    return paidFeaturesEnd(id);
  }

  /** Sets a plan, noting when member handles stop being part of it. Shared with billing. */
  async function applyPlan(tx: Tx, id: string, plan: PlanId, featuresEndedAt?: number): Promise<void> {
    const handles = PLANS[plan].memberHandles;
    // Handles lapse from when the paid features ended (the end of the paid period), which can be
    // before this write.
    const lapse = new Date(Math.min(featuresEndedAt ?? now(), now()));
    const at = new Date(now());
    await tx`
      UPDATE communities SET
        plan = ${plan},
        handles_lapsed_at = CASE
          WHEN ${handles}::boolean THEN NULL
          ELSE coalesce(handles_lapsed_at, ${lapse})
        END,
        updated_at = ${at}
      WHERE id = ${id}
    `;
  }
  (service.core as Core & { applyPlan: typeof applyPlan }).applyPlan = applyPlan;

  snap = await load();
  await loadAdded();
  return service;
}

/** Billing reaches the plan write through here, so the handle lapse rule lives in one place. */
export type ApplyPlan = (tx: Tx, id: string, plan: PlanId, featuresEndedAt?: number) => Promise<void>;
export function applyPlanOf(core: Core): ApplyPlan {
  return (core as Core & { applyPlan: ApplyPlan }).applyPlan;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

function getSet<K, V>(m: Map<K, Set<V>>, k: K): Set<V> {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  return s;
}
