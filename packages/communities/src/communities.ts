/**
 * The communities service: every community, host and group link held in memory for the
 * synchronous reads in `types.ts`, and the writes that change them. Each write is one transaction;
 * after it commits the memory is reloaded from the database, so what was read back is what was
 * stored. Provisioning and domains build on this (`provisioning.ts`, `domains.ts`) through
 * `CommunityService.core`.
 *
 * The client must be made with `transform: postgres.camel`, as the app's `createSql` does.
 */

import type postgres from 'postgres';
import { randomBytes } from 'node:crypto';
import { checkDomain, handleLabelProblem, normalizeHost, slugProblem } from './names.ts';
import { COMMUNITIES_PER_PERSON, DELETED_COUNTS_FOR_MS, PERSONAL_STORAGE_BYTES, WARNING_RATIO, limitsFor, parseOverrides, type LimitOverrides } from './limits.ts';
import type {
  Communities,
  Community,
  CommunityStatus,
  Did,
  LimitCheck,
  LimitName,
  Limits,
  Site,
  Usage
} from './types.ts';

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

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
  | 'domains-disabled'
  | 'not-member'
  | 'conflict'
  /** Not allowed for this person at all: on a self-hosted install, starting a community is for site admins. */
  | 'forbidden';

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
  /**
   * A single-community install on its own server (`SELF_HOSTED=1`): no limits, and site admins
   * may make as many communities as they like.
   */
  selfHosted?: boolean;
  /**
   * Whether anyone signed in may start a community. Always on the hosted platform; on a
   * self-hosted install only when its operator says so (`SELF_HOSTED_OPEN_START=1`), since sign-in
   * there is open to every atproto account and an address, once taken, is never given back.
   */
  anyoneMayStart?: boolean;
}

/** What one try at making a community's home group is known by on the group host (`provisioning.ts`). */
export const newProvisionKey = (): string => randomBytes(16).toString('hex');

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
  limitOverrides: LimitOverrides;
  /** A site admin has let its runners say yes to requests for an account (`signup/requests.ts`). */
  approvesSignups: boolean;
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
  /** An admin turned member handles on, so the wildcard certificate is (to be) requested. */
  wildcardRequested: boolean;
  misses: number;
  failingSince: number | null;
  lastCheckedAt: number | null;
  verifiedAt: number | null;
  createdAt: number;
}

interface Snapshot {
  rows: Map<string, CommunityRow>;
  slugs: Map<string, string>;
  domains: Map<string, DomainRow[]>;
  verifiedHosts: Map<string, DomainRow>;
  groups: Map<string, Did[]>;
  groupOwner: Map<Did, string>;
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
  limitsOf(id: string): Limits;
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
  /**
   * The maker is a site admin. On a self-hosted install they are not held to the number of
   * communities one person may make.
   */
  bySiteAdmin?: boolean;
}

export interface CommunityService extends Communities {
  core: Core;
  /** Makes a community in `provisioning`. Then run the provisioner (`provisioning.ts`). */
  create(input: CreateInput): Promise<{ community: Community }>;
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
  setLimitOverrides(id: string, overrides: unknown): Promise<void>;
  /** Whether its runners may say yes to requests for an account. A site admin's switch; off by default. */
  setApprovesSignups(id: string, on: boolean): Promise<void>;
  /** How many communities one person may make: `COMMUNITIES_PER_PERSON` plus what a site admin allowed. */
  allowanceOf(did: Did): Promise<{ extra: number; total: number; made: number }>;
  /** A site admin lets one person make `extra` more communities than everyone may. */
  setAllowance(did: Did, extra: number): Promise<void>;
  /** A group of this community is moving away (never limited). The home group cannot. */
  releaseGroup(communityId: string, groupDid: Did): Promise<void>;
  /** The communities a person made, for the platform's account page. */
  madeBy(did: Did): readonly Community[];
  /** Every community, for the directory (filter on `listed` and `status`). */
  all(): readonly Community[];
  /**
   * Gives a member `label.<domain>` under the community's verified domain, once handles are set up
   * there. Replaces the one they had in this community. Refuses (`not-member`) anyone who is not a
   * member of the home group, checked in the same transaction as the write.
   */
  setMemberHandle(communityId: string, did: Did, label: string): Promise<string>;
  removeMemberHandle(communityId: string, did: Did): Promise<void>;
  /** The member handle a person has in this community, if any. */
  memberHandle(communityId: string, did: Did): string | null;
  /** Every member handle a person holds, in any community. */
  memberHandlesOf(did: Did): { communityId: string; handle: string }[];
  /** The domain member handles go under in this community (`<label>.<host>`), or null when none is ready. */
  memberHandleDomain(communityId: string): string | null;
  /** Whether a person is a member of the community's home group, read now. */
  isMember(communityId: string, did: Did): Promise<boolean>;
  /** The communities whose home group a person is a member of, read now. */
  communitiesOf(did: Did): Promise<string[]>;
  /**
   * Gives up the member handles of people no longer in the community, once they have been out of
   * it for `graceMs` (two sweeps at least). A community whose home group has no membership rows at
   * all is skipped: that is an index still loading, not everyone leaving. Answers the handles let go.
   */
  releaseFormerMembersHandles(graceMs?: number): Promise<string[]>;
  /**
   * A person deleted their account here: forgets what this package keeps of theirs (the outside
   * groups they added to any community's app, and their member handles). Communities they made
   * stay: they are their members' too. Addresses they took in the last 30 days stay counted
   * against their DID until `forgetOldMakers` clears them, so deleting one's data does not let one
   * take three more at once.
   */
  forgetPerson(did: Did): Promise<void>;
  /** Housekeeping: forgets who took addresses that no longer count against anyone. Answers how many. */
  forgetOldMakers(): Promise<number>;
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
  const selfHosted = options.selfHosted ?? false;
  const anyoneMayStart = !selfHosted || (options.anyoneMayStart ?? false);

  let snap: Snapshot = emptySnapshot();
  const added = new Map<string, Set<Did>>(); // `${cid}\n${did}` -> groups
  const addedIn = new Map<string, Set<string>>(); // `${groupDid}\n${did}` -> communities
  let built = new Map<string, Community>();
  const listeners = new Set<(change: { communityId: string }) => void>();
  const moved = (communityId: string) => {
    for (const tell of listeners) tell({ communityId });
  };
  /** Member handles whose holder was found out of the community, and since when (`releaseFormerMembersHandles`). */
  const formerSince = new Map<string, number>();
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
      handles: new Map()
    };
  }

  async function load(): Promise<Snapshot> {
    const s = emptySnapshot();
    const [rows, domains, groups, handles] = await Promise.all([
      db`SELECT * FROM communities`,
      db`SELECT * FROM community_domains ORDER BY created_at, id`,
      db`SELECT group_did, community_id, is_home FROM community_groups ORDER BY is_home DESC, claimed_at, group_did`,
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
        limitOverrides: safeOverrides(r.limitOverrides),
        approvesSignups: r.approvesSignups === true,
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
        wildcardRequested: d.wildcardRequested,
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

  // --- Hosts and the Community object -------------------------------------------------------

  function limitsOf(id: string): Limits {
    return limitsFor(snap.rows.get(id)?.limitOverrides ?? {}, selfHosted);
  }

  function subdomainHost(slug: string): string {
    return `${slug}.${platformHost}`;
  }

  function originFor(host: string): string {
    return `${origin.protocol}//${host}${origin.port ? `:${origin.port}` : ''}`;
  }

  /**
   * The verified domains this community answers at, the primary first. All of them: a lower
   * domain limit stops a new one, never one that works (CLAUDE.md, "Limits").
   */
  function servedDomains(id: string): DomainRow[] {
    const verified = (snap.domains.get(id) ?? []).filter((d) => d.status === 'verified');
    verified.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || (a.verifiedAt ?? 0) - (b.verifiedAt ?? 0));
    return verified;
  }

  function community(id: string): Community | null {
    const cached = built.get(id);
    if (cached) return cached;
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
      homeGroupDid: row.homeGroupDid,
      listed: row.listed,
      brand: Object.freeze({ accent: row.accent, iconVersion: row.iconVersion }),
      primaryHost: primary ? primary.host : sub,
      hosts: Object.freeze([...(primary ? [primary.host] : []), sub, ...served.filter((d) => d !== primary).map((d) => d.host)]),
      createdBy: row.createdBy,
      createdAt: row.createdAt
    });
    built.set(id, c);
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

  async function memberIn(q: Sql | Tx, homeGroupDid: string | null, did: Did): Promise<boolean> {
    if (!homeGroupDid) return false;
    const [r] = await q`SELECT 1 AS one FROM social_memberships WHERE group_did = ${homeGroupDid} AND member_did = ${did}`;
    return Boolean(r);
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
      limitsOf,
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
      return c ? { kind: 'community', community: c } : { kind: 'unknown' };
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
      return domain ? h.did : null;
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
      // Kept on a self-hosted install too: its disk is shared with the database and the account
      // server, and anyone with an atproto account can sign in and send files to a chat.
      personalStorageBytes: PERSONAL_STORAGE_BYTES,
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
      if (!anyoneMayStart && !input.bySiteAdmin) throw new CommunityError('forbidden', 'Only site admins start communities here.');
      const at = new Date(now());
      const result = await write(async (tx) => {
        // One person making two at once must not get past the number they may make.
        await lock(tx, `community-create:${input.createdBy}`);
        const [taken] = await tx`
          INSERT INTO community_slugs (slug, community_id, taken_by, taken_at)
          VALUES (${slug}, gen_random_uuid(), ${input.createdBy}, ${at})
          ON CONFLICT (slug) DO NOTHING
          RETURNING community_id
        `;
        if (!taken) throw new CommunityError('slug-taken', 'That address is taken.');
        if (!(selfHosted && input.bySiteAdmin)) {
          // The address just taken is one of them.
          const made = (await countMade(tx, input.createdBy)) - 1;
          const allowed = COMMUNITIES_PER_PERSON + (await extraFor(tx, input.createdBy));
          if (made >= allowed) {
            throw new CommunityError('limit', `One person can make ${allowed} communities.`, { name: 'communities', limit: allowed, used: made });
          }
        }
        await tx`
          INSERT INTO communities (id, slug, name, description, accent, listed, provision_key,
                                   created_by, created_at, updated_at)
          VALUES (${taken.communityId}, ${slug}, ${name}, ${description}, ${accent}, ${input.listed ?? false},
                  ${newProvisionKey()}, ${input.createdBy}, ${at}, ${at})
        `;
        return taken.communityId as string;
      });
      log('communities: created', { id: result, slug });
      return { community: community(result)! };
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
      // Its groups close in every app (the social API's access rules): open pages follow.
      moved(id);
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
      moved(id);
      return community(id)!;
    },

    async remove(id) {
      // Certificates are paid for until given up, and only `Domains.remove` gives them up.
      const held = (snap.domains.get(id) ?? []).filter((d) => d.certStatus !== 'none' || d.wildcardRequested);
      if (held.length) throw new CommunityError('conflict', 'Remove the community\'s domains first (Domains.remove), so their certificates are given up.');
      await write((tx) => tx`DELETE FROM communities WHERE id = ${id}`);
      log('communities: removed', { id });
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

    async setApprovesSignups(id, on) {
      require(id);
      await write((tx) => tx`UPDATE communities SET approves_signups = ${on}, updated_at = ${new Date(now())} WHERE id = ${id}`);
    },

    async allowanceOf(did) {
      const [made, extra] = await Promise.all([countMade(db, did), extraFor(db, did)]);
      return { extra, total: COMMUNITIES_PER_PERSON + extra, made };
    },

    async setAllowance(did, extra) {
      if (!Number.isSafeInteger(extra) || extra < 0) throw new CommunityError('invalid', 'The allowance is a whole number.');
      await db`
        INSERT INTO community_allowances (did, extra, updated_at) VALUES (${did}, ${extra}, ${new Date(now())})
        ON CONFLICT (did) DO UPDATE SET extra = EXCLUDED.extra, updated_at = EXCLUDED.updated_at
      `;
    },

    madeBy(did) {
      return [...snap.rows.values()].filter((r) => r.createdBy === did).map((r) => community(r.id)!);
    },

    all() {
      return [...snap.rows.keys()].map((id) => community(id)!);
    },

    async setMemberHandle(cid, did, rawLabel) {
      const row = require(cid);
      const label = rawLabel.trim().toLowerCase();
      if (handleLabelProblem(label)) throw new CommunityError('invalid', 'That name cannot be a handle.');
      const domain = servedDomains(cid).find((d) => d.isPrimary && d.handlesReady);
      if (!domain) throw new CommunityError('domain-not-verified', 'The community domain is not set up for member handles.');
      const handle = `${label}.${domain.host}`;
      const ok = checkDomain(handle, ownDomains());
      if (!ok.ok) throw new CommunityError('invalid', 'That name cannot be a handle.');
      await write(async (tx) => {
        if (!(await memberIn(tx, row.homeGroupDid, did))) {
          throw new CommunityError('not-member', 'Only members of the community can take a handle on its domain.');
        }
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
    },

    memberHandlesOf(did) {
      const out: { communityId: string; handle: string }[] = [];
      for (const [handle, h] of snap.handles) if (h.did === did) out.push({ communityId: h.communityId, handle });
      return out;
    },

    memberHandleDomain(cid) {
      if (!snap.rows.get(cid)) return null;
      return servedDomains(cid).find((d) => d.isPrimary && d.handlesReady)?.host ?? null;
    },

    async isMember(cid, did) {
      return memberIn(db, require(cid).homeGroupDid, did);
    },

    async communitiesOf(did) {
      const rows = await db`
        SELECT c.id FROM communities c
          JOIN social_memberships m ON m.group_did = c.home_group_did AND m.member_did = ${did}
      `;
      return rows.map((r) => r.id as string);
    },

    async releaseFormerMembersHandles(graceMs = 20 * 60_000) {
      const rows = await db`
        SELECT h.handle, h.community_id, h.member_did FROM community_handles h
          JOIN communities c ON c.id = h.community_id
         WHERE c.home_group_did IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM social_memberships m WHERE m.group_did = c.home_group_did AND m.member_did = h.member_did)
           AND EXISTS (SELECT 1 FROM social_memberships m WHERE m.group_did = c.home_group_did)
      `;
      const t = now();
      const outNow = new Set(rows.map((r) => r.handle as string));
      for (const handle of formerSince.keys()) if (!outNow.has(handle)) formerSince.delete(handle);
      const due: { handle: string; cid: string; did: string }[] = [];
      for (const r of rows) {
        const since = formerSince.get(r.handle as string);
        if (since === undefined) formerSince.set(r.handle as string, t);
        else if (t - since >= graceMs) due.push({ handle: r.handle as string, cid: r.communityId as string, did: r.memberDid as string });
      }
      if (!due.length) return [];
      await write(async (tx) => {
        for (const d of due) {
          // Checked again in the transaction: they may have come back since the read above.
          const [cr] = await tx`SELECT home_group_did FROM communities WHERE id = ${d.cid}`;
          if (cr && (await memberIn(tx, cr.homeGroupDid as string | null, d.did))) continue;
          await tx`DELETE FROM community_handles WHERE handle = ${d.handle} AND member_did = ${d.did}`;
        }
      });
      for (const d of due) formerSince.delete(d.handle);
      if (due.length) log('communities: member handles of people who left were let go', { count: due.length });
      return due.map((d) => d.handle);
    },

    async forgetPerson(did) {
      const gone = await write(async (tx) => {
        const rows = await tx`DELETE FROM community_added_groups WHERE member_did = ${did} RETURNING community_id, group_did`;
        await tx`DELETE FROM community_handles WHERE member_did = ${did}`;
        // Only those that no longer count (`countMade`): a recent one would otherwise free a place.
        await tx`
          UPDATE community_slugs s SET taken_by = NULL
           WHERE taken_by = ${did} AND taken_at <= ${new Date(now() - DELETED_COUNTS_FOR_MS)}
             AND NOT EXISTS (SELECT 1 FROM communities c WHERE c.slug = s.slug)
        `;
        return rows.map((r) => ({ cid: r.communityId as string, groupDid: r.groupDid as string }));
      });
      for (const { cid, groupDid } of gone) noteAdded(cid, did, groupDid, false);
    },

    async forgetOldMakers() {
      const rows = await db`
        UPDATE community_slugs s SET taken_by = NULL
         WHERE taken_by IS NOT NULL AND taken_at <= ${new Date(now() - DELETED_COUNTS_FOR_MS)}
           AND NOT EXISTS (SELECT 1 FROM communities c WHERE c.slug = s.slug)
        RETURNING slug
      `;
      return rows.length;
    }
  };

  /**
   * Communities a person has, suspended ones too, and those they made and deleted lately: an
   * address is never reused, so deleting must not let one person go on taking them.
   */
  async function countMade(q: Sql | Tx, did: Did): Promise<number> {
    const [r] = await q`
      SELECT count(*)::int AS n FROM community_slugs s
       WHERE s.taken_by = ${did}
         AND (s.taken_at > ${new Date(now() - DELETED_COUNTS_FOR_MS)} OR EXISTS (SELECT 1 FROM communities c WHERE c.slug = s.slug))
    `;
    return r!.n as number;
  }

  async function extraFor(q: Sql | Tx, did: Did): Promise<number> {
    const [r] = await q`SELECT extra FROM community_allowances WHERE did = ${did}`;
    return (r?.extra as number | undefined) ?? 0;
  }

  snap = await load();
  await loadAdded();
  return service;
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
