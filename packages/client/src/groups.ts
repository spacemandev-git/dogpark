/**
 * Groups: my groups, one group with its roles, members and what the viewer may do there, and every
 * group action (create, update, join, leave, join requests, invites, roles, member management).
 */

import { derived, type Readable } from 'svelte/store';
import {
  BUILTIN_ROLES,
  LIMITS,
  POWERS,
  areaDecisionMessage,
  checkArea,
  isGroupAddress,
  isRoleId,
  normalizeArea,
  parseAreaColumn,
  type CreateGroupRequest,
  type FlairColor,
  type GroupPreview,
  type GroupSummary,
  type JoinPolicy,
  type MeResponse,
  type Power,
  type RoleInput,
  type UpdateGroupRequest,
  type UserSummary,
  type ViewerGroupStatus,
  type Visibility,
  type AreaDecision,
  type GroupArea,
  type LatLng,
} from '@dogpark/shared';
import type { GroupInviteRow, GroupRow, JoinRequestRow, MembershipRow, RoleRow, UserRow } from '@dogpark/index';
import { combine, fanOut, peek, ready, stableKeys, type Loadable, type RealtimeHub } from './live.ts';
import { MemberList } from './member-list.ts';
import { parseFlairColor, parsePowers, parseStringArray } from './parse.ts';
import { personFrom, type People, type Person } from './people.ts';
import { invalid, type Session } from './session.ts';

export interface GroupView {
  did: string;
  handle: string;
  name: string;
  description: string;
  avatarUrl: string;
  bannerUrl: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  listed: boolean;
  /** Who may write here, by last location. Null: every member. */
  area: GroupArea | null;
  memberCount: number;
  /** Sequence number of the newest post. */
  postSeq: number;
  createdAt: number;
}

export interface RoleView {
  roleId: string;
  name: string;
  description: string;
  /** Null when the role has no flair. */
  color: FlairColor | null;
  emoji: string;
  powers: Power[];
  /** Raw atproto permission strings. */
  permissions: string[];
  /** Role IDs holders may assign, or `['*']` for all. */
  canAssign: string[];
  isDefault: boolean;
  /** The indexer's own role. UIs hide it. */
  isBot: boolean;
  position: number;
}

export interface MemberView {
  did: string;
  person: Person;
  /** The member's roles in display order, bot role excluded. */
  roles: RoleView[];
  joinedAt: number;
  confirmed: boolean;
}

/** What the signed-in person is, and may do, in one group. */
export interface GroupViewer {
  status: ViewerGroupStatus;
  roleIds: string[];
  powers: Power[];
  can: Record<Power, boolean>;
  /** Role IDs the viewer may give to or take from members. */
  assignableRoles: string[];
  /**
   * Whether the viewer may write here (posts, comments, channel messages), and why not: not a
   * member, or the group's area and the viewer's last location. `manageGroup` is exempt from the area.
   */
  posting: { allowed: boolean; reason: Exclude<AreaDecision, { allowed: true }>['reason'] | 'notMember' | null; message: string | null };
}

export interface GroupDetail {
  /** Null when the group does not exist or is not visible to the viewer. */
  group: GroupView | null;
  roles: RoleView[];
  /**
   * The head of the member list, live: the first `MEMBER_LIST_HEAD` in list order (admins, then
   * other powers, then other roles, then everyone else, each by name), plus the viewer's own row
   * wherever it falls. Never the whole group: `memberList` pages the rest.
   */
  members: MemberView[];
  /** The DID the next page of members starts after, or null when `members` is the whole group. */
  moreMembersAfter: string | null;
  viewer: GroupViewer;
}

/** How many members a group's live view holds. */
export const MEMBER_LIST_HEAD = 50;

export interface MyGroup {
  group: GroupView;
  roleIds: string[];
  joinedAt: number;
}

export interface InviteView {
  groupDid: string;
  group: GroupView | null;
  invitedBy: Person;
  message: string;
  createdAt: number;
  expiresAt: number;
}

export interface JoinRequestView {
  groupDid: string;
  member: Person;
  message: string;
  createdAt: number;
}

export function groupView(row: GroupRow): GroupView {
  return {
    did: row.did,
    handle: row.handle,
    name: row.name || row.handle,
    description: row.description,
    avatarUrl: row.avatarUrl,
    bannerUrl: row.bannerUrl,
    visibility: row.visibility === 'public' ? 'public' : 'private',
    joinPolicy: row.joinPolicy === 'open' || row.joinPolicy === 'invite' ? row.joinPolicy : 'approval',
    listed: row.listed,
    area: parseAreaColumn(row.area),
    memberCount: row.memberCount,
    postSeq: row.postSeq,
    createdAt: row.createdAt,
  };
}

export function roleView(row: RoleRow): RoleView {
  return {
    roleId: row.roleId,
    name: row.name || row.roleId,
    description: row.description,
    color: parseFlairColor(row.color),
    emoji: row.emoji,
    // The bot role's permissions are the service account's tool, never powers shown on a role.
    powers: row.isBot ? [] : parsePowers(row.powers, row.permissions),
    permissions: parseStringArray(row.permissions),
    canAssign: parseStringArray(row.canAssign),
    isDefault: row.isDefault,
    isBot: row.isBot,
    position: row.position,
  };
}

function sortRoles(roles: RoleView[]): RoleView[] {
  return roles.sort((a, b) => a.position - b.position || a.roleId.localeCompare(b.roleId));
}

/**
 * The viewer's standing in a group. Pure, so it is tested directly: powers are the union of the
 * powers of the viewer's roles; assignable roles are the union of those roles' `canAssign`.
 */
export function computeViewer(input: {
  group: GroupView | null;
  roles: readonly RoleView[];
  membership: { roleIds: string[] } | null;
  invited: boolean;
  requested: boolean;
  /** The viewer's last location. */
  location: LatLng | null;
}): GroupViewer {
  const status: ViewerGroupStatus = input.membership ? 'member' : input.requested ? 'pending' : input.invited ? 'invited' : 'none';
  const roleIds = input.membership?.roleIds ?? [];
  const byId = new Map(input.roles.map((r) => [r.roleId, r]));
  const held = new Set<Power>();
  const assignable = new Set<string>();
  for (const id of roleIds) {
    const role = byId.get(id);
    if (!role) continue;
    for (const p of role.powers) held.add(p);
    for (const a of role.canAssign) {
      if (a === '*') for (const r of input.roles) assignable.add(r.roleId);
      else assignable.add(a);
    }
  }
  const powers = POWERS.filter((p) => held.has(p));
  const can = Object.fromEntries(POWERS.map((p) => [p, held.has(p)])) as Record<Power, boolean>;
  for (const r of input.roles) if (r.isBot) assignable.delete(r.roleId);
  let posting: GroupViewer['posting'];
  if (status !== 'member') {
    posting = { allowed: false, reason: 'notMember', message: 'Join this group to post in it.' };
  } else {
    const area = input.group?.area ?? null;
    const decision = checkArea(area, input.location, held.has('manageGroup'));
    posting = decision.allowed
      ? { allowed: true, reason: null, message: null }
      : { allowed: false, reason: decision.reason, message: areaDecisionMessage(decision, area) };
  }
  return { status, roleIds, powers, can, assignableRoles: [...assignable].sort(), posting };
}

export class Groups {
  /** The groups I am a member of, sorted by name, with my role IDs. */
  readonly mine: Readable<Loadable<MyGroup[]>>;
  /** Invites waiting for me. */
  readonly invites: Readable<Loadable<InviteView[]>>;
  /** My own join requests still waiting, by group DID. */
  readonly myJoinRequests: Readable<Loadable<JoinRequestRow[]>>;
  readonly memberships: Readable<Loadable<MembershipRow[]>>;
  private readonly meLoadable: Readable<Loadable<MeResponse | null>>;

  constructor(
    private readonly hub: RealtimeHub,
    private readonly session: Session,
    private readonly people: People,
  ) {
    this.memberships = hub.view('my_memberships', []);
    this.meLoadable = derived(session.me, (me) => ready(me));
    this.mine = combine([hub.view('my_groups', []), this.memberships] as const, ([groups, memberships]) => {
      const byGroup = new Map(memberships.map((m) => [m.groupDid, m]));
      return groups
        .filter((g) => byGroup.has(g.did))
        .map((g) => {
          const m = byGroup.get(g.did)!;
          return { group: groupView(g), roleIds: parseStringArray(m.roles), joinedAt: m.joinedAt };
        })
        .sort((a, b) => a.group.name.localeCompare(b.group.name) || a.group.did.localeCompare(b.group.did));
    });
    this.myJoinRequests = hub.view('my_join_requests', []);
    const invitesRows = hub.view('my_invites', []);
    const inviteGroups = fanOut(
      stableKeys(invitesRows, (st) => st.data.map((i) => i.groupDid)),
      (groupDid) => hub.view('group_by_did', [groupDid]),
    );
    const invitesRaw = derived([invitesRows, inviteGroups], ([st, groups]) => ({ st, groups }));
    this.invites = people.attach(
      invitesRaw,
      ({ st }) => st.data.map((i) => i.invitedBy),
      ({ st, groups }, users) => ({
        ...st,
        data: st.data
          .map((i: GroupInviteRow) => {
            const row = groups.get(i.groupDid)?.data.find((g) => g.did === i.groupDid);
            return inviteView(i, row ? groupView(row) : null, personFrom(i.invitedBy, users.get(i.invitedBy)));
          })
          .sort((a, b) => b.createdAt - a.createdAt),
      }),
    );
  }

  /**
   * One group: its row, roles (with flairs), members and the viewer's standing. Works for a group
   * the viewer is not in, as far as the group's visibility allows.
   */
  group(did: string): Readable<Loadable<GroupDetail>> {
    const raw = combine(
      [
        this.hub.view('group_by_did', [did]),
        this.hub.view('group_roles', [did]),
        this.hub.view('group_members', [did, MEMBER_LIST_HEAD]),
        this.memberships,
        this.hub.view('my_invites', []),
        this.myJoinRequests,
        this.meLoadable,
      ] as const,
      ([groupRows, roleRows, memberRows, myMemberships, myInvites, myRequests, me]) => ({
        groupRows,
        roleRows,
        memberRows,
        membership: myMemberships.find((m) => m.groupDid === did) ?? null,
        invited: myInvites.some((i) => i.groupDid === did),
        requested: myRequests.some((r) => r.groupDid === did),
        location: me?.location ?? null,
      }),
    );
    return this.people.attach(
      raw,
      (s) => s.data.memberRows.map((m) => m.memberDid),
      (s, users) => {
        const d = s.data;
        const groupRow = d.groupRows.find((g) => g.did === did);
        const group = groupRow ? groupView(groupRow) : null;
        const roles = sortRoles(d.roleRows.filter((r) => r.groupDid === did).map(roleView));
        const byId = new Map(roles.map((r) => [r.roleId, r]));
        const botIds = new Set(roles.filter((r) => r.isBot).map((r) => r.roleId));
        const rowsById = new Map(d.roleRows.filter((r) => r.groupDid === did).map((r) => [r.roleId, r]));
        const listed = d.memberRows
          .filter((m) => m.groupDid === did && !parseStringArray(m.roles).some((id) => botIds.has(id)))
          .map((m) => ({ row: m, key: listKey(m, rowsById, users.get(m.memberDid)) }))
          .sort((a, b) => compareListKeys(a.key, b.key));
        const members = listed.map(({ row: m }) => memberView(m, byId, users.get(m.memberDid)));
        // Fewer listed than asked for: the head is the whole group. Otherwise the head's last row
        // (my own row, when it is the extra one, sorts after it) is where the next page starts.
        const moreMembersAfter = listed.length < MEMBER_LIST_HEAD ? null : listed[MEMBER_LIST_HEAD - 1]!.row.memberDid;
        const viewer = computeViewer({
          group,
          roles,
          membership: d.membership ? { roleIds: parseStringArray(d.membership.roles) } : null,
          invited: d.invited,
          requested: d.requested,
          location: d.location,
        });
        return { status: s.status, error: s.error, data: { group, roles: roles.filter((r) => !r.isBot), members, moreMembersAfter, viewer } };
      },
    );
  }

  /** A group's whole member list, paged after its live head, with search. One per screen. */
  memberList(did: string): MemberList {
    return new MemberList(this.session, did, this.group(did), () => peek(this.session.me)?.did ?? null);
  }

  /** People to invite to a group: matches for `q` in this community who are not members of it yet. */
  async searchToInvite(groupDid: string, q: string, limit = 20): Promise<UserSummary[]> {
    const query = q.trim().replace(/^@/, '');
    if (!query) return [];
    return (await this.session.api.call('GET /api/users/search', { query: { q: query, notMemberOf: groupDid, limit } })).users;
  }

  /** Waiting join requests of a group, for holders of `manageMembers`. */
  joinRequests(groupDid: string): Readable<Loadable<JoinRequestView[]>> {
    return this.people.attach(
      this.hub.view('group_join_requests', [groupDid]),
      (s) => s.data.map((r) => r.memberDid),
      (s, users) => ({
        ...s,
        data: s.data
          .map((r) => ({ groupDid: r.groupDid, member: personFrom(r.memberDid, users.get(r.memberDid)), message: r.message, createdAt: r.createdAt }))
          .sort((a, b) => a.createdAt - b.createdAt),
      }),
    );
  }

  /** Invites a group has sent and that are still open, for holders of `manageMembers`. */
  sentInvites(groupDid: string): Readable<Loadable<{ member: Person; invitedBy: Person; message: string; createdAt: number; expiresAt: number }[]>> {
    return this.people.attach(
      this.hub.view('group_invites', [groupDid]),
      (s) => s.data.flatMap((i) => [i.memberDid, i.invitedBy]),
      (s, users) => ({
        ...s,
        data: s.data
          .map((i) => ({
            member: personFrom(i.memberDid, users.get(i.memberDid)),
            invitedBy: personFrom(i.invitedBy, users.get(i.invitedBy)),
            message: i.message,
            createdAt: i.createdAt,
            expiresAt: i.expiresAt,
          }))
          .sort((a, b) => b.createdAt - a.createdAt),
      }),
    );
  }

  /** What anyone signed in may see of a group before joining: summary and viewer status. Takes a DID or a handle. */
  preview(didOrHandle: string): Promise<GroupPreview> {
    return this.session.api.call('GET /api/groups/:did', { params: { did: didOrHandle } });
  }

  async search(q: string, limit = 25): Promise<GroupSummary[]> {
    const query: { q?: string; limit?: number } = { limit };
    if (q.trim()) query.q = q.trim();
    return (await this.session.api.call('GET /api/groups/search', { query })).groups;
  }

  checkAddress(address: string): Promise<{ available: boolean; handle: string }> {
    return this.session.api.call('GET /api/groups/check-address', { query: { address } });
  }

  async create(input: CreateGroupRequest): Promise<GroupSummary> {
    const name = input.name.trim();
    if (!name) throw invalid('Give the group a name.');
    if (name.length > LIMITS.groupNameMax) throw invalid(`Group names can be at most ${LIMITS.groupNameMax} characters.`);
    if (!isGroupAddress(input.address)) throw invalid('The address can use lowercase letters, digits and dashes, 3 to 63 characters.');
    if ((input.description ?? '').length > LIMITS.groupDescriptionMax) throw invalid(`Descriptions can be at most ${LIMITS.groupDescriptionMax} characters.`);
    return (await this.session.api.call('POST /api/groups', { body: { ...input, name } })).group;
  }

  async update(did: string, input: UpdateGroupRequest): Promise<void> {
    const body = { ...input };
    if (body.name !== undefined) {
      body.name = body.name.trim();
      if (!body.name) throw invalid('Give the group a name.');
    }
    if (body.area) {
      try {
        body.area = normalizeArea(body.area);
      } catch (error) {
        throw invalid(error instanceof Error ? `${error.message}.` : 'That area is not valid.');
      }
    }
    await this.session.api.call('PATCH /api/groups/:did', { params: { did }, body });
  }

  async remove(did: string): Promise<void> {
    await this.session.api.call('DELETE /api/groups/:did', { params: { did } });
  }

  async join(did: string, message?: string): Promise<'admitted' | 'pending'> {
    if (message && message.length > LIMITS.joinMessageMax) throw invalid(`The message can be at most ${LIMITS.joinMessageMax} characters.`);
    const body: { message?: string } = {};
    if (message?.trim()) body.message = message.trim();
    return (await this.session.api.call('POST /api/groups/:did/join', { params: { did }, body })).status;
  }

  async leave(did: string): Promise<void> {
    await this.session.api.call('POST /api/groups/:did/leave', { params: { did } });
  }

  async decideJoinRequest(groupDid: string, memberDid: string, approve: boolean): Promise<void> {
    await this.session.api.call('POST /api/groups/:did/join-requests/decide', { params: { did: groupDid }, body: { memberDid, approve } });
  }

  async invite(groupDid: string, memberDid: string, message?: string): Promise<void> {
    const body: { did: string; message?: string } = { did: memberDid };
    if (message?.trim()) body.message = message.trim();
    await this.session.api.call('POST /api/groups/:did/invites', { params: { did: groupDid }, body });
  }

  async revokeInvite(groupDid: string, memberDid: string): Promise<void> {
    await this.session.api.call('DELETE /api/groups/:did/invites', { params: { did: groupDid }, query: { did: memberDid } });
  }

  async respondToInvite(groupDid: string, accept: boolean): Promise<'admitted' | 'declined'> {
    return (await this.session.api.call('POST /api/invites/respond', { body: { groupDid, accept } })).status;
  }

  /** Creates (no `roleId`) or updates a role, flair included. Answers the role ID. */
  async saveRole(groupDid: string, role: RoleInput): Promise<string> {
    const name = role.name.trim();
    if (!name) throw invalid('Give the role a name.');
    if (name.length > LIMITS.roleNameMax) throw invalid(`Role names can be at most ${LIMITS.roleNameMax} characters.`);
    if (role.roleId !== undefined && !isRoleId(role.roleId)) throw invalid('That role cannot be edited.');
    const powers = role.powers.filter((p, i, all) => (POWERS as readonly string[]).includes(p) && all.indexOf(p) === i);
    return (await this.session.api.call('PUT /api/groups/:did/roles', { params: { did: groupDid }, body: { ...role, name, powers } })).roleId;
  }

  async deleteRole(groupDid: string, roleId: string): Promise<void> {
    await this.session.api.call('DELETE /api/groups/:did/roles', { params: { did: groupDid }, query: { roleId } });
  }

  /** Replaces a member's roles. */
  async setMemberRoles(groupDid: string, memberDid: string, roles: string[]): Promise<void> {
    await this.session.api.call('PUT /api/groups/:did/members/roles', { params: { did: groupDid }, body: { memberDid, roles: [...new Set(roles)] } });
  }

  async removeMember(groupDid: string, memberDid: string): Promise<void> {
    await this.session.api.call('DELETE /api/groups/:did/members', { params: { did: groupDid }, query: { memberDid } });
  }
}

type ListKey = [rank: number, name: string, did: string];

/**
 * Where a member sorts in a member list, the same order the server pages in (migration 0180's
 * `social_member_rank` and `social_sort_name`): admins and `manageGroup`, other powers, other
 * non-default roles, everyone else; then lower-cased name, then DID, compared by code unit.
 */
export function listKey(row: { memberDid: string; roles: string }, rowsById: ReadonlyMap<string, RoleRow>, user: UserRow | undefined): ListKey {
  // The role rows' own `powers`, as the server ranks by, not powers read from permissions.
  const held = parseStringArray(row.roles).map((id) => rowsById.get(id)).filter((r): r is RoleRow => !!r);
  const rank = held.some((r) => r.roleId === BUILTIN_ROLES.admin || parseStringArray(r.powers).includes('manageGroup'))
    ? 0
    : held.some((r) => parseStringArray(r.powers).length > 0)
      ? 1
      : held.some((r) => !r.isDefault)
        ? 2
        : 3;
  return [rank, user ? (user.displayName || user.handle).toLowerCase() : '', row.memberDid];
}

export function compareListKeys(a: ListKey, b: ListKey): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

export function memberView(row: { memberDid: string; roles: string; joinedAt: number; confirmed: boolean }, byId: ReadonlyMap<string, RoleView>, user: UserRow | undefined): MemberView {
  return {
    did: row.memberDid,
    person: personFrom(row.memberDid, user),
    roles: sortRoles(parseStringArray(row.roles).map((id) => byId.get(id)).filter((r): r is RoleView => !!r && !r.isBot)),
    joinedAt: row.joinedAt,
    confirmed: row.confirmed,
  };
}

function inviteView(row: GroupInviteRow, group: GroupView | null, invitedBy: Person): InviteView {
  return { groupDid: row.groupDid, group, invitedBy, message: row.message, createdAt: row.createdAt, expiresAt: row.expiresAt };
}
