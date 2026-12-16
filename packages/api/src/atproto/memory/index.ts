/**
 * The in-memory gateway: a stand-in for a PDS and the group host that keeps everything in process.
 * It backs `DEV_AUTH=1` and every route test, so it enforces the rules the real servers enforce:
 * a group-authored write needs a role whose permissions carry the matching power, join policies
 * and invites decide who gets in, each person holds one membership per group, members write only
 * their own records in spaces they may read, and roles are assigned only within `canAssign`.
 *
 * There is no sign-in here: the site signs people in, and an account is whatever DID the site
 * hands `welcome`. Tests make accounts with `account(handle)`, whose DID is derived from the
 * handle. Groups do not survive a restart, so a group the index still knows is rebuilt from the
 * index on first use.
 *
 * Like the production host it can be closed (only founders start groups), and then it believes the
 * site's admissions exactly as the real host does (`../admission.ts`): closed by default when the
 * site has a key to vouch with (`SITE_DID_PRIVATE_JWK`), open otherwise, as `DEV_AUTH` always was.
 */

import {
  isDid,
  isGroupAddress,
  isRecordKey,
  normalizeHandle,
  NSID,
  parseRecordUri,
  permissionsToPowers,
  POWERS,
  powersToPermissions,
  recordUri,
  SELF,
  spaceUri,
  BUILTIN_ROLES,
  BOT_ROLE_PERMISSIONS,
  type ChannelInfoRecord,
  type EventRecord,
  type FlairRecord,
  type JoinPolicy,
  type Power,
  type ProfileRecord,
  type ReportReason,
  type SettingsRecord,
  type SpaceRecordRef,
  type SpaceRef,
} from '@dogpark/shared';
import { createHash, randomBytes } from 'node:crypto';
import type { GatewayDeps } from '../../context.ts';
import { conflict, forbidden, invalid, notFound } from '../../errors.ts';
import { ADMISSION_LXM, asFounder, parseSiteKey, readAdmission, signAdmission, siteDidFor } from '../admission.ts';
import { isXrpcError, toApiError, XrpcError } from '../live/xrpc.ts';
import type {
  CreateGroupInput,
  Gateway,
  GroupMemberState,
  GroupRoleState,
  GroupState,
  JoinRequestState,
  ModQueueItem,
  RoleWrite,
  SpaceRecord,
  WrittenRecord,
} from '../gateway.ts';

/** Every power, plus the markers the group host gives a founder's `admin` role. */
export const ADMIN_PERMISSIONS = ['include:org.atgrp.authManageAdmin', 'space:*?collection=*', ...powersToPermissions(POWERS)];
const BOT_PERMISSIONS = ['space:*?read', ...BOT_ROLE_PERMISSIONS];

interface StoredRecord {
  ref: SpaceRecordRef;
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

interface Report {
  count: number;
  status: 'open' | 'resolved';
  updatedAt: number;
}

interface MemGroup {
  state: GroupState;
  joinRequests: Map<string, JoinRequestState>;
  invites: Map<string, { message: string; createdAt: number }>;
  /** Space URI → record URI → record. */
  spaces: Map<string, Map<string, StoredRecord>>;
  takedowns: Set<string>;
  reports: Map<string, Report>;
  /** The label under the handle domain it was made with, kept whatever handle it takes later. */
  address?: string;
  /** Its public repo: `<collection>/<rkey>` → record. */
  publicRecords?: Map<string, Record<string, unknown>>;
}

export interface MemoryGateway extends Gateway {
  /** DID of the Dog Park service account, which holds the bot role in every group. */
  readonly serviceDid: string;
  /** Makes (or finds) an account without signing it in. For tests and seeding. */
  account(handle: string): { did: string; handle: string };
  /** Whether only founders may start groups here, as on the production host. */
  readonly closedHost: boolean;
  /** Who may start groups, and on whose word: the site's DID, or `operator`. */
  readonly founders: ReadonlyMap<string, string>;
  /** The member of every admission this host redeemed, in order. */
  readonly redeemed: readonly string[];
  /** Names a founder, as an operator (`HOST_ADMINS`, an invite code) would. */
  addFounder(did: string): void;
  /** The `space.dogpark.profile` record in the account's public repo, if there is one. For tests. */
  profileOf(did: string): ProfileRecord | undefined;
  /** A record in a group's public repo (`putGroupRecord`), if there is one. For tests. */
  groupRecordOf(groupDid: string, collection: string, rkey: string): Record<string, unknown> | undefined;
}

export interface MemoryGatewayOptions {
  /** Only founders start groups. Default: closed when the site has a key to vouch with. */
  closedHost?: boolean;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(bytes: ArrayLike<number>, length: number): string {
  let out = '';
  for (let i = 0; out.length < length; i++) out += BASE32[bytes[i % bytes.length]! % 32];
  return out;
}

/** The DID the memory gateway gives a handle. Stable, so a development account keeps its DID. */
export function memoryDidFor(handle: string): string {
  return `did:plc:${base32(createHash('sha256').update(`dogpark-dev:${normalizeHandle(handle)}`).digest(), 24)}`;
}

function cidOf(value: unknown): string {
  return `bafyrei${base32(createHash('sha256').update(JSON.stringify(value)).digest(), 52)}`;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function createMemoryGateway(base: GatewayDeps, options: MemoryGatewayOptions = {}): MemoryGateway {
  const { config, index, now } = base;
  const site = config.atproto.sitePrivateJwk ? { did: siteDidFor(config.publicUrl), key: parseSiteKey(config.atproto.sitePrivateJwk) } : null;
  const closedHost = options.closedHost ?? site !== null;
  const founders = new Map<string, string>();
  const redeemed: string[] = [];
  const accounts = new Map<string, string>(); // did → handle
  const profiles = new Map<string, ProfileRecord>();
  const groups = new Map<string, MemGroup>();
  const deletedGroups = new Set<string>();

  const ensureAccount = (handle: string) => {
    const normalized = normalizeHandle(handle);
    const did = memoryDidFor(normalized);
    accounts.set(did, normalized);
    return { did, handle: normalized };
  };
  const service = ensureAccount(config.atproto.serviceHandle || 'app.dogpark.test');

  // ----- Groups and permissions --------------------------------------------------------------

  /** Rebuilds a group the index knows from the index, after a restart lost the in-memory copy. */
  const adopt = (groupDid: string): MemGroup | undefined => {
    if (deletedGroups.has(groupDid)) return undefined;
    const row = index.getGroup(groupDid);
    if (!row) return undefined;
    const parse = (json: string): string[] => {
      try {
        const value = JSON.parse(json) as unknown;
        return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
      } catch {
        return [];
      }
    };
    const group: MemGroup = {
      state: {
        did: row.did,
        handle: row.handle,
        displayName: row.name,
        description: row.description,
        avatarUrl: row.avatarUrl,
        joinPolicy: row.joinPolicy as JoinPolicy,
        boardPublic: row.visibility === 'public',
        roles: index.listRoles(groupDid).map((r) => ({
          roleId: r.roleId,
          displayName: r.name,
          description: r.description,
          permissions: parse(r.permissions),
          canAssign: parse(r.canAssign),
          isDefault: r.isDefault,
          isBot: r.isBot,
        })),
        members: index.listMembers(groupDid).map((m) => ({
          did: m.memberDid,
          roles: parse(m.roles),
          joinedAt: m.joinedAt,
          confirmed: m.confirmed,
        })),
        channels: index.listChannels(groupDid).map((ch) => {
          const parts = ch.id.split('/');
          return {
            space: { authority: groupDid, type: NSID.channelSpace, skey: parts[parts.length - 1] ?? '' },
            readRoles: parse(ch.readRoles),
          };
        }),
      },
      joinRequests: new Map(index.listJoinRequests(groupDid).map((r) => [r.memberDid, { memberDid: r.memberDid, message: r.message, createdAt: r.createdAt }])),
      invites: new Map(),
      spaces: new Map(),
      takedowns: new Set(),
      reports: new Map(),
    };
    groups.set(groupDid, group);
    return group;
  };

  const groupOf = (groupDid: string): MemGroup => {
    const group = groups.get(groupDid) ?? adopt(groupDid);
    if (!group) throw notFound('That group');
    return group;
  };

  const memberOf = (group: MemGroup, did: string): GroupMemberState | undefined =>
    group.state.members.find((m) => m.did === did);

  const rolesOf = (group: MemGroup, did: string): GroupRoleState[] => {
    const member = memberOf(group, did);
    if (!member) return [];
    return group.state.roles.filter((r) => member.roles.includes(r.roleId));
  };

  const powersOf = (group: MemGroup, did: string): Power[] =>
    permissionsToPowers(rolesOf(group, did).flatMap((r) => r.permissions));

  const isAdmin = (group: MemGroup, did: string) => memberOf(group, did)?.roles.includes(BUILTIN_ROLES.admin) ?? false;

  const requireMember = (group: MemGroup, did: string): GroupMemberState => {
    const member = memberOf(group, did);
    if (!member) throw forbidden('Only members of this group can do that.');
    return member;
  };

  const requirePower = (group: MemGroup, actor: string, ...anyOf: Power[]) => {
    requireMember(group, actor);
    const held = powersOf(group, actor);
    if (!anyOf.some((p) => held.includes(p))) throw forbidden();
  };

  const defaultRole = (group: MemGroup) =>
    group.state.roles.find((r) => r.isDefault)?.roleId ?? BUILTIN_ROLES.member;

  const admit = (group: MemGroup, did: string) => {
    if (memberOf(group, did)) throw conflict('You are already a member of this group.');
    group.state.members.push({ did, roles: [defaultRole(group)], joinedAt: now(), confirmed: true });
    group.joinRequests.delete(did);
    group.invites.delete(did);
  };

  const spaceRecords = (group: MemGroup, space: SpaceRef) => {
    const key = spaceUri(space);
    let records = group.spaces.get(key);
    if (!records) {
      records = new Map();
      group.spaces.set(key, records);
    }
    return records;
  };

  const writeAsGroup = (group: MemGroup, space: SpaceRef, collection: string, rkey: string, value: Record<string, unknown>): WrittenRecord => {
    const ref: SpaceRecordRef = { ...space, repo: group.state.did, collection, rkey };
    const uri = recordUri(ref);
    const cid = cidOf(value);
    spaceRecords(group, space).set(uri, { ref, uri, cid, value: clone(value) });
    return { uri, cid };
  };

  const deleteAsGroup = (group: MemGroup, space: SpaceRef, collection: string, rkey: string) => {
    spaceRecords(group, space).delete(recordUri({ ...space, repo: group.state.did, collection, rkey }));
  };

  const boardSpace = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.boardSpace, skey: SELF });
  const eventsSpace = (groupDid: string): SpaceRef => ({ authority: groupDid, type: NSID.eventsSpace, skey: SELF });

  const channelOf = (group: MemGroup, space: SpaceRef) =>
    group.state.channels.find((ch) => ch.space.type === space.type && ch.space.skey === space.skey);

  /** Whether `did` may read and write a channel: every member when it has no roles, else holders of one (and admins). */
  const mayUseChannel = (group: MemGroup, did: string, readRoles: string[]) => {
    const member = memberOf(group, did);
    if (!member) return false;
    return readRoles.length === 0 || isAdmin(group, did) || member.roles.some((r) => readRoles.includes(r));
  };

  // A group keeps its address after it takes a handle elsewhere, so no other group gets it.
  const takenHandles = () => new Set([...groups.values()].flatMap((g) => [g.state.handle, ...(g.address ? [`${g.address}${config.atproto.groupHandleDomain}`] : [])]));

  // ----- The closed host and the site's word ------------------------------------------------------

  /** The host's `founding()` check inside `createGroup`. */
  const requireFounder = async (actor: string) => {
    if (closedHost && !founders.has(actor)) throw new XrpcError('org.atgrp.internal.createGroup', 403, 'NotAllowed', 'Only founders may start a group here.');
  };

  /** `redeemAdmission` as the host runs it, `caller` being whoever the member's PDS signed the call for. */
  const redeemAdmission = async (caller: string, token: string) => {
    if (!site) throw new XrpcError(ADMISSION_LXM, 400, 'InvalidAdmission', 'This host believes no site.');
    const read = await readAdmission(token, { key: site.key, iss: site.did, aud: config.atproto.groupHostDid, caller, now: now() });
    if (!read.ok) throw new XrpcError(ADMISSION_LXM, 400, read.error, 'The admission was refused.');
    founders.set(caller, read.claims.iss);
    redeemed.push(caller);
  };

  /** The site's side, as the live gateway does it: an admission for the member themself, redeemed as them. */
  const vouchFor = (actor: string) => async () => {
    if (!site) return;
    const token = await signAdmission({ key: site.key, iss: site.did, aud: config.atproto.groupHostDid, sub: actor, now: now() });
    await redeemAdmission(actor, token);
  };

  // ----- The gateway ---------------------------------------------------------------------------

  const gateway: MemoryGateway = {
    serviceDid: service.did,
    account: ensureAccount,
    closedHost,
    founders,
    redeemed,
    addFounder(did) {
      founders.set(did, 'operator');
    },

    async welcome({ did, handle }) {
      // The site vouches for the person; here that is all an account is.
      if (!isDid(did)) throw invalid('That account is not valid.');
      accounts.set(did, normalizeHandle(handle));
    },
    async resolveHandle(handle) {
      const normalized = normalizeHandle(handle);
      for (const [did, h] of accounts) if (h === normalized) return did;
      for (const group of groups.values()) if (group.state.handle === normalized) return group.state.did;
      return null;
    },
    async handleOf(did) {
      return accounts.get(did) ?? groups.get(did)?.state.handle ?? null;
    },
    async serviceAuth({ actor, aud, lxm }) {
      if (!accounts.has(actor)) throw notFound('That account');
      // Unsigned: there is no PDS here to sign with. A home that checks signatures refuses it,
      // which is right, since nobody vouched for anyone.
      const claims = { iss: actor, aud, lxm, exp: Math.floor(now() / 1000) + 60 };
      return `memory.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
    },
    async deploymentOf(groupDid) {
      const record = groups.get(groupDid)?.publicRecords?.get(`${NSID.groupHome}/${SELF}`);
      return typeof record?.service === 'string' ? record.service : null;
    },

    async putProfile(actor, record) {
      if (!accounts.has(actor)) throw notFound('That account');
      profiles.set(actor, clone(record));
      return { uri: `at://${actor}/${NSID.profile}/self`, cid: cidOf(record) };
    },

    async deleteProfile(actor) {
      if (!accounts.has(actor)) throw notFound('That account');
      profiles.delete(actor);
    },

    groupRecordOf(groupDid, collection, rkey) {
      const value = groups.get(groupDid)?.publicRecords?.get(`${collection}/${rkey}`);
      return value ? clone(value) : undefined;
    },
    profileOf(did) {
      const record = profiles.get(did);
      return record ? clone(record) : undefined;
    },

    async putRecord({ actor, space, collection, rkey, record }) {
      if (!isRecordKey(rkey)) throw invalid('That record key is not valid.');
      const group = groupOf(space.authority);
      const member = requireMember(group, actor);
      if (!member.confirmed) throw forbidden('Confirm your membership first.');
      if (space.type === NSID.boardSpace && space.skey === SELF) {
        if (collection !== NSID.post && collection !== NSID.comment) throw forbidden();
      } else if (space.type === NSID.channelSpace) {
        const channel = channelOf(group, space);
        if (!channel) throw notFound('That channel');
        if (!mayUseChannel(group, actor, channel.readRoles)) throw forbidden('You cannot post in that channel.');
        if (collection !== NSID.message) throw forbidden();
      } else {
        throw forbidden();
      }
      const ref: SpaceRecordRef = { ...space, repo: actor, collection, rkey };
      const uri = recordUri(ref);
      const cid = cidOf(record);
      spaceRecords(group, space).set(uri, { ref, uri, cid, value: clone(record) });
      return { uri, cid };
    },

    async deleteRecord({ actor, ref }) {
      if (ref.repo !== actor) throw forbidden('You can only delete your own posts.');
      const group = groupOf(ref.authority);
      const records = spaceRecords(group, ref);
      const uri = recordUri(ref);
      if (!records.delete(uri)) throw notFound('That record');
    },

    async checkGroupAddress(address) {
      if (!isGroupAddress(address)) throw invalid('Use 3 to 63 lowercase letters, digits and dashes.');
      const handle = `${address}${config.atproto.groupHandleDomain}`;
      const taken = takenHandles().has(handle) || [...accounts.values()].includes(handle);
      return { available: !taken, handle };
    },

    async createGroup(input: CreateGroupInput) {
      if (!accounts.has(input.actor)) throw notFound('That account');
      const { available, handle } = await gateway.checkGroupAddress(input.address);
      if (!available) throw conflict('That address is taken. Try another.');
      try {
        await asFounder(() => requireFounder(input.actor), (e) => isXrpcError(e, 'NotAllowed'), site ? vouchFor(input.actor) : null);
      } catch (e) {
        throw toApiError(e, 'start the group');
      }
      const did = `did:plc:${base32(randomBytes(16), 24)}`;
      const at = now();
      const group: MemGroup = {
        state: {
          did,
          handle,
          displayName: input.name,
          description: input.description,
          avatarUrl: '',
          joinPolicy: input.joinPolicy,
          boardPublic: input.isPublic,
          roles: [
            { roleId: BUILTIN_ROLES.admin, displayName: 'Admin', description: 'Runs the group.', permissions: [...ADMIN_PERMISSIONS], canAssign: ['*'], isDefault: false, isBot: false },
            { roleId: BUILTIN_ROLES.member, displayName: 'Member', description: '', permissions: [], canAssign: [], isDefault: true, isBot: false },
            { roleId: BUILTIN_ROLES.app, displayName: 'App', description: 'Keeps the app in sync with this group.', permissions: [...BOT_PERMISSIONS], canAssign: [], isDefault: false, isBot: true },
          ],
          members: [
            { did: input.actor, roles: [BUILTIN_ROLES.member, BUILTIN_ROLES.admin], joinedAt: at, confirmed: true },
            { did: service.did, roles: [BUILTIN_ROLES.app], joinedAt: at, confirmed: true },
          ],
          channels: [],
        },
        joinRequests: new Map(),
        invites: new Map(),
        spaces: new Map(),
        takedowns: new Set(),
        reports: new Map(),
        address: input.address,
        publicRecords: new Map(),
      };
      groups.set(did, group);
      deletedGroups.delete(did);
      writeAsGroup(group, boardSpace(did), NSID.settings, SELF, { ...input.settings });
      spaceRecords(group, eventsSpace(did));
      return clone(group.state);
    },

    async readGroup(groupDid) {
      const group = groups.get(groupDid) ?? adopt(groupDid);
      return group ? clone(group.state) : null;
    },

    async updateGroup({ actor, groupDid, name, description, joinPolicy, isPublic }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageGroup');
      if (name !== undefined) group.state.displayName = name;
      if (description !== undefined) group.state.description = description;
      if (joinPolicy !== undefined) group.state.joinPolicy = joinPolicy;
      if (isPublic !== undefined) group.state.boardPublic = isPublic;
    },

    async deleteGroup({ actor, groupDid }) {
      const group = groupOf(groupDid);
      if (!isAdmin(group, actor)) throw forbidden('Only an admin can delete the group.');
      groups.delete(groupDid);
      deletedGroups.add(groupDid);
    },

    async deleteGroupForCommunity({ groupDid }) {
      const group = groupOf(groupDid);
      // As the host decides: only a role holding the admin set may delete, and the service
      // account holds it through the bot role alone.
      const roles = memberOf(group, service.did)?.roles ?? [];
      const held = group.state.roles.filter((r) => roles.includes(r.roleId)).flatMap((r) => r.permissions);
      if (!held.includes('include:org.atgrp.authManageAdmin')) throw forbidden('The group host did not let this group be deleted.');
      groups.delete(groupDid);
      deletedGroups.add(groupDid);
    },

    async findGroupByAddress(address) {
      if (!isGroupAddress(address)) throw invalid('That is not a group address.');
      const handle = `${address}${config.atproto.groupHandleDomain}`;
      // As the host answers resolveHandle: only while the address is still the group's handle.
      for (const group of groups.values()) if (group.state.handle === handle) return group.state.did;
      return null;
    },

    async setGroupHandle({ actor, groupDid, handle }) {
      const group = groupOf(groupDid);
      // As the host decides (`updateGroupHandle`): `group.configure`, which the admin role holds;
      // under the host's domain only the group's own address; never another account's handle. That
      // the handle names the group is not checked here: nothing in memory can resolve it.
      if (!isAdmin(group, actor)) throw forbidden('Only an admin can change the group’s handle.');
      const wanted = normalizeHandle(handle);
      const domain = config.atproto.groupHandleDomain;
      const address = `${group.address ?? group.state.handle.slice(0, -domain.length)}${domain}`;
      if (wanted.endsWith(domain) && wanted !== address) throw invalid('Under the group host’s domain a group may have only its own address.');
      for (const other of groups.values()) {
        if (other !== group && other.state.handle === wanted) throw conflict('Another account here has that handle.');
      }
      group.state.handle = wanted;
    },

    async putGroupRecord({ actor, groupDid, collection, rkey, record }) {
      const group = groupOf(groupDid);
      if (!isRecordKey(rkey)) throw invalid('That record key is not valid.');
      // An admin may write any collection as the group (`space:*?collection=*`), so may publish any.
      if (!isAdmin(group, actor)) throw forbidden('Only an admin can publish the group’s records.');
      group.publicRecords ??= new Map();
      if (record === null) group.publicRecords.delete(`${collection}/${rkey}`);
      else group.publicRecords.set(`${collection}/${rkey}`, clone({ ...record, $type: collection }));
    },

    async requestJoin({ actor, groupDid, message }) {
      const group = groupOf(groupDid);
      if (memberOf(group, actor)) throw conflict('You are already a member of this group.');
      if (group.invites.has(actor) || group.state.joinPolicy === 'open') {
        admit(group, actor);
        return 'admitted';
      }
      if (group.state.joinPolicy === 'invite') throw forbidden('This group is invite only.');
      group.joinRequests.set(actor, { memberDid: actor, message: message ?? '', createdAt: now() });
      return 'pending';
    },

    async cancelJoinRequest({ actor, groupDid }) {
      const group = groupOf(groupDid);
      if (!group.joinRequests.delete(actor)) throw notFound('Your request to join');
    },

    async leaveGroup({ actor, groupDid }) {
      const group = groupOf(groupDid);
      requireMember(group, actor);
      if (isAdmin(group, actor)) {
        const admins = group.state.members.filter((m) => m.roles.includes(BUILTIN_ROLES.admin));
        if (admins.length === 1) throw conflict('You are the only admin. Make someone else an admin before you leave.');
      }
      group.state.members = group.state.members.filter((m) => m.did !== actor);
    },

    async listJoinRequests({ actor, groupDid }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageMembers');
      return [...group.joinRequests.values()].map(clone);
    },

    async decideJoinRequest({ actor, groupDid, memberDid, approve }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageMembers');
      if (!group.joinRequests.has(memberDid)) throw notFound('That request to join');
      if (approve) admit(group, memberDid);
      else group.joinRequests.delete(memberDid);
    },

    async invite({ actor, groupDid, memberDid, message }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageMembers');
      if (memberOf(group, memberDid)) throw conflict('They are already a member.');
      group.invites.set(memberDid, { message: message ?? '', createdAt: now() });
    },

    async revokeInvite({ actor, groupDid, memberDid }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageMembers');
      if (!group.invites.delete(memberDid)) throw notFound('That invite');
    },

    async respondToInvite({ actor, groupDid, accept }) {
      const group = groupOf(groupDid);
      if (!group.invites.has(actor)) throw notFound('That invite');
      if (!accept) {
        group.invites.delete(actor);
        return 'declined';
      }
      admit(group, actor);
      return 'admitted';
    },

    async setMemberRoles({ actor, groupDid, memberDid, roles }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageMembers');
      const target = memberOf(group, memberDid);
      if (!target) throw notFound('That member');
      const known = new Set(group.state.roles.map((r) => r.roleId));
      for (const role of roles) if (!known.has(role)) throw invalid(`There is no role "${role}".`);
      const assignable = new Set(rolesOf(group, actor).flatMap((r) => r.canAssign));
      const wildcard = assignable.has('*');
      const next = new Set(roles);
      next.add(defaultRole(group));
      const changed = [...next].filter((r) => !target.roles.includes(r)).concat(target.roles.filter((r) => !next.has(r)));
      for (const role of changed) {
        if (role === BUILTIN_ROLES.app) throw forbidden('That role belongs to the app itself.');
        if (!wildcard && !assignable.has(role)) throw forbidden('Your roles do not let you assign or remove that role.');
      }
      target.roles = [...next];
    },

    async removeMember({ actor, groupDid, memberDid }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageMembers', 'moderate');
      if (memberDid === service.did) throw forbidden('The app needs to stay in the group to keep it in sync.');
      if (!memberOf(group, memberDid)) throw notFound('That member');
      if (isAdmin(group, memberDid) && !isAdmin(group, actor)) throw forbidden('Only an admin can remove an admin.');
      group.state.members = group.state.members.filter((m) => m.did !== memberDid);
    },

    async putRole({ actor, groupDid, role }: { actor: string; groupDid: string; role: RoleWrite }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageGroup');
      if (role.roleId === BUILTIN_ROLES.admin || role.roleId === BUILTIN_ROLES.app) {
        throw forbidden('That role is built in and cannot be changed.');
      }
      const held = powersOf(group, actor);
      for (const power of permissionsToPowers(role.permissions)) {
        if (!held.includes(power)) throw forbidden('You cannot give a role powers you do not have.');
      }
      const existing = group.state.roles.find((r) => r.roleId === role.roleId);
      if (existing) {
        Object.assign(existing, { displayName: role.displayName, description: role.description, permissions: [...role.permissions], canAssign: [...role.canAssign] });
      } else {
        group.state.roles.push({ ...clone(role), permissions: [...role.permissions], canAssign: [...role.canAssign], isDefault: false, isBot: false });
      }
    },

    async deleteRole({ actor, groupDid, roleId }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageGroup');
      const role = group.state.roles.find((r) => r.roleId === roleId);
      if (!role) throw notFound('That role');
      if (role.isDefault || role.isBot || roleId === BUILTIN_ROLES.admin) throw forbidden('That role is built in and cannot be deleted.');
      group.state.roles = group.state.roles.filter((r) => r.roleId !== roleId);
      for (const member of group.state.members) member.roles = member.roles.filter((r) => r !== roleId);
      for (const channel of group.state.channels) {
        if (!channel.readRoles.includes(roleId)) continue;
        const remaining = channel.readRoles.filter((r) => r !== roleId);
        channel.readRoles = remaining.length > 0 ? remaining : [BUILTIN_ROLES.admin];
      }
    },

    async putSettings({ actor, groupDid, record }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageGroup');
      return writeAsGroup(group, boardSpace(groupDid), NSID.settings, SELF, { ...record });
    },

    async putFlair({ actor, groupDid, roleId, record }: { actor: string; groupDid: string; roleId: string; record: FlairRecord }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageGroup');
      return writeAsGroup(group, boardSpace(groupDid), NSID.flair, roleId, { ...record });
    },

    async deleteFlair({ actor, groupDid, roleId }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageGroup');
      deleteAsGroup(group, boardSpace(groupDid), NSID.flair, roleId);
    },

    async createChannel({ actor, groupDid, skey, info, readRoles }: { actor: string; groupDid: string; skey: string; info: ChannelInfoRecord; readRoles: string[] }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageChannels');
      if (!isRecordKey(skey)) throw invalid('That channel key is not valid.');
      const space: SpaceRef = { authority: groupDid, type: NSID.channelSpace, skey };
      if (channelOf(group, space)) throw conflict('That channel already exists.');
      group.state.channels.push({ space, readRoles: [...readRoles] });
      writeAsGroup(group, space, NSID.channelInfo, SELF, { ...info });
      return space;
    },

    async updateChannel({ actor, space, info, readRoles }) {
      const group = groupOf(space.authority);
      requirePower(group, actor, 'manageChannels');
      const channel = channelOf(group, space);
      if (!channel) throw notFound('That channel');
      if (readRoles) channel.readRoles = [...readRoles];
      if (info) writeAsGroup(group, space, NSID.channelInfo, SELF, { ...info });
    },

    async deleteChannel({ actor, space }) {
      const group = groupOf(space.authority);
      requirePower(group, actor, 'manageChannels');
      if (!channelOf(group, space)) throw notFound('That channel');
      group.state.channels = group.state.channels.filter((ch) => ch.space.skey !== space.skey);
      group.spaces.delete(spaceUri(space));
    },

    async putEvent({ actor, groupDid, rkey, record }: { actor: string; groupDid: string; rkey: string; record: EventRecord }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'manageEvents');
      if (!isRecordKey(rkey)) throw invalid('That record key is not valid.');
      return writeAsGroup(group, eventsSpace(groupDid), NSID.event, rkey, { ...record });
    },

    async deleteEvent({ actor, ref }) {
      const group = groupOf(ref.authority);
      requirePower(group, actor, 'manageEvents');
      deleteAsGroup(group, eventsSpace(ref.authority), NSID.event, ref.rkey);
    },

    async setTakedown({ actor, groupDid, uri, hidden }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'moderate');
      const ref = parseRecordUri(uri);
      if (!ref || ref.authority !== groupDid) throw invalid('That is not a record of this group.');
      // A label beside its subject, as the live gateway writes it, so a reconciler pass reads it too.
      const space: SpaceRef = { authority: ref.authority, type: ref.type, skey: ref.skey };
      const rkey = `td-${createHash('sha256').update(uri).digest('hex').slice(0, 26)}`;
      if (hidden) {
        group.takedowns.add(uri);
        writeAsGroup(group, space, NSID.label, rkey, { $type: NSID.label, uri, val: '!takedown', cts: new Date(now()).toISOString() });
      } else {
        group.takedowns.delete(uri);
        deleteAsGroup(group, space, NSID.label, rkey);
      }
    },

    async submitReport({ actor, groupDid, subject, reason: _reason }: { actor: string; groupDid: string; subject: string; reason: ReportReason; text?: string }) {
      const group = groupOf(groupDid);
      if (!memberOf(group, actor) && !group.state.boardPublic) throw forbidden('Only members of this group can report here.');
      const report = group.reports.get(subject) ?? { count: 0, status: 'open' as const, updatedAt: 0 };
      report.count++;
      report.status = 'open';
      report.updatedAt = now();
      group.reports.set(subject, report);
    },

    async listModQueue({ actor, groupDid }): Promise<ModQueueItem[]> {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'moderate');
      return [...group.reports.entries()]
        .map(([subject, r]) => ({ subject, status: r.status, reportCount: r.count, updatedAt: r.updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async resolveModSubject({ actor, groupDid, subject }) {
      const group = groupOf(groupDid);
      requirePower(group, actor, 'moderate');
      const report = group.reports.get(subject);
      if (!report) throw notFound('That report');
      report.status = 'resolved';
      report.updatedAt = now();
    },

    async *readSpace(space: SpaceRef): AsyncIterable<SpaceRecord> {
      const group = groups.get(space.authority);
      if (!group) return;
      for (const record of [...(group.spaces.get(spaceUri(space))?.values() ?? [])]) {
        yield { ref: { ...record.ref }, uri: record.uri, cid: record.cid, value: clone(record.value) };
      }
    },

    async readTakedowns(space) {
      const group = groups.get(space.authority);
      if (!group) return new Set();
      const prefix = `${spaceUri(space)}/`;
      return new Set([...group.takedowns].filter((uri) => uri.startsWith(prefix)));
    },

    async spaceRevision(space: SpaceRef) {
      // A digest of what the space holds stands in for the host's revision: it moves exactly when
      // something read from the space would differ. The members and meta spaces are the group's state.
      const group = groups.get(space.authority) ?? adopt(space.authority);
      if (!group) return null;
      const hash = createHash('sha256');
      if (space.type === NSID.atgrpMembers || space.type === NSID.atgrpMeta) hash.update(JSON.stringify(group.state));
      else for (const r of [...(group.spaces.get(spaceUri(space))?.values() ?? [])].sort((a, b) => (a.uri < b.uri ? -1 : 1))) hash.update(`${r.uri} ${JSON.stringify(r.value)}\n`);
      return hash.digest('hex');
    },

    async watchSpace() {
      // Nothing to watch: writes happen in this process.
    },

    async listServiceGroups() {
      return [...groups.values()].filter((g) => memberOf(g, service.did)).map((g) => g.state.did);
    },
  };

  return gateway;
}
