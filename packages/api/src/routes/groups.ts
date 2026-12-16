/**
 * Groups: search, create, preview, settings, delete; joining, leaving, join requests and invites;
 * member roles, removal, and role editing.
 */

import {
  BUILTIN_ROLES,
  FLAIR_COLORS,
  isDid,
  isGroupAddress,
  isRoleId,
  JOIN_POLICIES,
  LIMITS,
  mergePowerPermissions,
  permissionsToPowers,
  normalizeArea,
  NSID,
  POWERS,
  roleIdFromName,
  VISIBILITIES,
  type FlairRecord,
  type GroupMemberInfo,
  type GroupPreview,
  type MediaRef,
  type Power,
  type ViewerGroupStatus,
  type GroupArea,
} from '@dogpark/shared';
import type { GroupRow, NotificationInput } from '@dogpark/index';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { ApiError, conflict, forbidden, invalid, notFound } from '../errors.ts';
import {
  assignableRoles,
  canReadGroup,
  holdersOf,
  isAdmin,
  isMember,
  jsonStrings,
  powersNow,
  powersOf,
  requireGroup,
  requirePower,
  rolesOf,
} from '../domain/access.ts';
import { excerpt } from '../domain/content.ts';
import { defaultRoleId, indexGroupState, roleInput, settingsRecordOf } from '../domain/groups.ts';
import { groupSummary, userSummary } from '../domain/views.ts';
import { notifyMany } from '../domain/background.ts';
import { isHomeGroup, listedGroups, requestCommunity, requireRoom } from '../domain/community.ts';
import { readJson, readQuery, type Fields } from '../http/validate.ts';
import { siteDidFor } from '../atproto/admission.ts';
import { publishGroupHome } from '../federation/home/home-record.ts';

const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** The largest page of a member list one request reads. */
export const MEMBER_PAGE_MAX = 100;
/**
 * Groups one person may start in a day, across every community. A community's groups have no limit;
 * this stops someone filling the group host with them by script.
 */
export const GROUPS_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest reason a community's admin may give for deleting a group. */
export const DELETE_REASON_MAX = 200;
const HOME_GROUP_DELETE = 'This group is the community itself. To remove it, delete the community.';

/** Ranks groups for a search: every word must match the name, handle or description somewhere. */
export function rankGroups(groups: Iterable<GroupRow>, q: string): GroupRow[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const scored: { row: GroupRow; score: number }[] = [];
  for (const row of groups) {
    if (!row.listed) continue;
    const name = row.name.toLowerCase();
    const handle = row.handle.toLowerCase();
    const description = row.description.toLowerCase();
    let score = 0;
    let all = true;
    for (const word of words) {
      let best = 0;
      if (name === word) best = 100;
      else if (name.startsWith(word)) best = 60;
      else if (name.split(/[^a-z0-9]+/).some((part) => part.startsWith(word))) best = 45;
      else if (handle.startsWith(word)) best = 40;
      else if (name.includes(word)) best = 30;
      else if (handle.includes(word)) best = 20;
      else if (description.includes(word)) best = 10;
      if (best === 0) {
        all = false;
        break;
      }
      score += best;
    }
    if (!all) continue;
    if (words.length > 1 && name === words.join(' ')) score += 100;
    scored.push({ row, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.row.memberCount - a.row.memberCount || a.row.name.localeCompare(b.row.name))
    .map((s) => s.row);
}

function readArea(raw: unknown): GroupArea {
  try {
    return normalizeArea(raw);
  } catch (error) {
    throw invalid(error instanceof Error ? `${error.message}.` : 'That area is not valid.');
  }
}

export function groupRoutes(deps: Deps, auth: AuthMiddleware): Hono<AppEnv> {
  const { index, gateway, media, log, now, communities } = deps;
  const app = new Hono<AppEnv>();
  const summary = (row: GroupRow) => groupSummary(deps, row);
  /** When each person started their groups of the last day. One process, so memory is the truth. */
  const started = new Map<string, number[]>();
  const requireDailyRoom = (did: string) => {
    const since = now() - DAY_MS;
    const mine = (started.get(did) ?? []).filter((t) => t > since);
    if (mine.length === 0) started.delete(did);
    else started.set(did, mine);
    if (mine.length >= GROUPS_PER_DAY) throw new ApiError('RateLimited', `You have started ${GROUPS_PER_DAY} groups today. Try again tomorrow.`);
  };
  const noteStarted = (did: string) => started.set(did, [...(started.get(did) ?? []), now()]);
  /** Groups whose home record this process has put, so an older group gets one at its next save. */
  const homed = new Set<string>();
  const publishHome = async (actor: string, groupDid: string) => {
    if (homed.has(groupDid)) return;
    if (await publishGroupHome(deps, { actor, groupDid, service: siteDidFor(deps.config.publicUrl), at: now() })) homed.add(groupDid);
  };

  /**
   * Refuses a new member of a home group, which is a new member of its community, when the
   * community has no room. Any other group's members count for nothing.
   */
  const requireMemberRoom = async (groupDid: string) => {
    if (isHomeGroup(deps, groupDid)) await requireRoom(deps, communities.communityOf(groupDid)?.id ?? null, 'members');
  };

  const groupParam = (did: string | undefined): GroupRow => {
    if (!isDid(did)) throw notFound('That group');
    return requireGroup(index, did);
  };

  /**
   * Under which right `did` may delete a group from the app of `communityId`: as its admin, or as
   * one who runs (`manageGroup` in the home group of) the community it belongs to, in that
   * community's app. Never for a home group, and never for a group only added to the community.
   */
  const deleteRight = (groupDid: string, did: string, communityId: string | null): 'groupAdmin' | 'communityAdmin' | null => {
    if (isHomeGroup(deps, groupDid)) return null;
    if (isAdmin(index, groupDid, did) && powersOf(index, groupDid, did).includes('manageGroup')) return 'groupAdmin';
    const owner = communities.communityOf(groupDid);
    if (!owner || !communityId || owner.id !== communityId || !owner.homeGroupDid) return null;
    return powersOf(index, owner.homeGroupDid, did).includes('manageGroup') ? 'communityAdmin' : null;
  };

  /**
   * An invite `did` can still accept. The group host may keep an invite past its time; the app
   * refuses it either way.
   */
  const liveInvite = (groupDid: string, did: string) => {
    const invite = index.getInvite(groupDid, did);
    return invite && !(invite.expiresAt > 0 && invite.expiresAt <= now()) ? invite : undefined;
  };

  /** Whether the group is any business of `did`: a member, invited, or asked to join. */
  const canSee = (group: GroupRow, did: string) =>
    isMember(index, group.did, did) || !!liveInvite(group.did, did) || !!index.getJoinRequest(group.did, did);

  const groupByHandle = (handle: string): GroupRow => {
    const wanted = handle.toLowerCase();
    if (wanted && wanted.length <= 253) {
      for (const group of index.allGroups()) if (group.handle.toLowerCase() === wanted) return group;
    }
    throw notFound('That group');
  };

  /** An image upload, in the group's scope when it exists, else in the uploader's profile scope. */
  const readImage = (id: string, owner: string, groupDid: string | null): { ref: MediaRef; url: string } => {
    let refs: MediaRef[] | undefined;
    if (groupDid) {
      try {
        refs = media.refsFor([id], owner, { kind: 'group', id: groupDid });
      } catch {
        refs = undefined;
      }
    }
    refs ??= media.refsFor([id], owner, { kind: 'profile', id: '' });
    const ref = refs[0];
    if (!ref || ref.kind !== 'image') throw invalid('Choose an image.');
    return { ref, url: media.url(id) };
  };

  const notify = (items: NotificationInput[]) => index.notify(items);

  const admitIntoIndex = async (groupDid: string, memberDid: string) => {
    await index.putMembership({
      groupDid,
      memberDid,
      roles: JSON.stringify([defaultRoleId(index, groupDid)]),
      joinedAt: now(),
      confirmed: true,
    });
  };

  // ----- Discovery -------------------------------------------------------------------------------

  // Search lists the community's own groups and the outside ones this person added; any other
  // group is found by `lookup` below, by its handle or link.
  app.get('/api/groups/search', auth.requireOnboarded, (c) => {
    const query = readQuery(c);
    const q = query.optString('q', { max: 100 }) ?? '';
    const limit = query.optInt('limit', { min: 1, max: 50 }) ?? 20;
    const listed = listedGroups(deps, requestCommunity(c)?.id ?? null, c.var.viewer.did);
    const candidates = [...listed].map((did) => index.getGroup(did)).filter((g): g is GroupRow => g !== undefined);
    const rows = q ? rankGroups(candidates, q) : candidates.filter((g) => g.listed).sort((a, b) => b.memberCount - a.memberCount);
    return c.json({ groups: rows.slice(0, limit).map(summary) });
  });

  // Across communities: a listed group by its handle, its link, or its community's address; an
  // unlisted one only by its exact handle, as a link to it names it.
  app.get('/api/groups/lookup', auth.requireOnboarded, (c) => {
    const q = readQuery(c).string('q', { max: 2048 }).trim();
    const viewer = c.var.viewer.did;
    let group: GroupRow | undefined;
    let exact = false;
    const byHandle = (handle: string) => {
      const wanted = handle.toLowerCase().replace(/^@/, '');
      if (!wanted || wanted.length > 253) return undefined;
      for (const row of index.allGroups()) if (row.handle.toLowerCase() === wanted) return row;
      return undefined;
    };
    const home = (host: string) => {
      const site = communities.siteFor(host);
      const did = site.kind === 'community' ? site.community.homeGroupDid : null;
      return did ? index.getGroup(did) : undefined;
    };
    if (q.startsWith('did:')) {
      group = isDid(q) ? index.getGroup(q) : undefined;
      exact = true;
    } else if (/^https?:\/\//i.test(q)) {
      let url: URL | null = null;
      try {
        url = new URL(q);
      } catch {
        url = null;
      }
      const path = url?.pathname.match(/^\/g\/([^/]+)/);
      if (path) {
        group = byHandle(decodeURIComponent(path[1]!));
        exact = true;
      } else if (url) group = home(url.hostname);
    } else {
      group = byHandle(q);
      exact = group !== undefined;
      group ??= home(q.toLowerCase()) ?? (communities.bySlug(q.toLowerCase())?.homeGroupDid ? index.getGroup(communities.bySlug(q.toLowerCase())!.homeGroupDid!) : undefined);
    }
    if (group && !group.listed && !(exact || canSee(group, viewer))) group = undefined;
    // An unlisted private group is invisible to people it has no business with, as below.
    if (group && !group.listed && group.visibility !== 'public' && !canSee(group, viewer)) group = undefined;
    return c.json({ group: group ? summary(group) : null });
  });

  app.get('/api/groups/check-address', auth.requireOnboarded, async (c) => {
    const address = readQuery(c).string('address', { max: 63 }).toLowerCase();
    if (!isGroupAddress(address)) throw invalid('Use 3 to 63 lowercase letters, digits and dashes, starting and ending with a letter or digit.');
    return c.json(await gateway.checkGroupAddress(address));
  });

  // ----- Create, read, update, delete -------------------------------------------------------------

  app.post('/api/groups', auth.requireOnboarded, async (c) => {
    const community = requestCommunity(c);
    if (!community) throw forbidden('Groups are started in a community’s app.');
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const home = communities.byId(community.id)?.homeGroupDid ?? null;
    if (home) {
      if (!isMember(index, home, actor)) throw forbidden('Join this community to start a group in it.');
      if (index.getGroup(home)?.createGroups === 'managers' && !powersOf(index, home, actor).includes('manageGroup')) {
        throw forbidden('In this community, only the people who run it can start groups.');
      }
    }
    const name = body.string('name', { max: LIMITS.groupNameMax });
    const address = body.string('address', { max: 63 }).toLowerCase();
    if (!isGroupAddress(address)) throw invalid('Use 3 to 63 lowercase letters, digits and dashes for the address.');
    const description = body.optString('description', { max: LIMITS.groupDescriptionMax }) ?? '';
    const visibility = body.oneOf('visibility', VISIBILITIES);
    const joinPolicy = body.oneOf('joinPolicy', JOIN_POLICIES);
    const listed = body.bool('listed');
    const avatarId = body.optString('avatarMediaId', { max: 128 });
    const bannerId = body.optString('bannerMediaId', { max: 128 });
    const avatar = avatarId ? readImage(avatarId, actor, null) : null;
    const banner = bannerId ? readImage(bannerId, actor, null) : null;
    requireDailyRoom(actor);
    await requireRoom(deps, community.id, 'groups');
    const at = now();
    const settings = {
      $type: NSID.settings,
      visibility,
      listed,
      updatedAt: new Date(at).toISOString(),
      ...(avatar ? { avatar: avatar.ref } : {}),
      ...(banner ? { banner: banner.ref } : {}),
    };
    const state = await gateway.createGroup({ actor, name, address, description, joinPolicy, isPublic: visibility === 'public', settings });
    noteStarted(actor);
    await indexGroupState(
      deps,
      state,
      { avatarUrl: avatar?.url ?? '', bannerUrl: banner?.url ?? '', visibility, listed, area: '', createGroups: '' },
      at,
    );
    await communities.claimGroup(community.id, state.did);
    await publishHome(actor, state.did);
    return c.json({ group: summary(index.getGroup(state.did)!) });
  });

  // A page of the member list. Someone who cannot read the group gets an empty one, as the live
  // view answers them, so a hidden group's members cannot be found by name here either.
  app.get('/api/groups/:did/members', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const query = readQuery(c);
    const q = (query.optString('q', { max: 100 }) ?? '').replace(/^@/, '');
    const after = query.optDid('after');
    const limit = query.optInt('limit', { min: 1, max: MEMBER_PAGE_MAX }) ?? 50;
    if (!canReadGroup(index, group, c.var.viewer.did)) return c.json({ members: [], next: null });
    const page = await index.pageMembers(group.did, { query: q, limit, ...(after ? { after } : {}) });
    if (!page) throw conflict('That member has left the group. Continue after the one before them.');
    const members: GroupMemberInfo[] = page.members.map((m) => ({
      user: userSummary(index, m.memberDid),
      roles: jsonStrings(m.roles),
      joinedAt: m.joinedAt,
      confirmed: m.confirmed,
    }));
    return c.json({ members, next: page.next });
  });

  app.get('/api/groups/:did', auth.requireOnboarded, (c) => {
    // A link to a group is written with its handle, and search only finds listed groups, so this
    // one route takes either. Who may see the group is decided below, the same for both.
    const named: string = c.req.param('did') ?? '';
    const group = named.startsWith('did:') ? groupParam(named) : groupByHandle(named);
    const did = c.var.viewer.did;
    const member = isMember(index, group.did, did);
    const status: ViewerGroupStatus = member
      ? 'member'
      : liveInvite(group.did, did)
        ? 'invited'
        : index.getJoinRequest(group.did, did)
          ? 'pending'
          : 'none';
    // An unlisted private group is invisible to people it has no business with.
    if (status === 'none' && !group.listed && group.visibility !== 'public') throw notFound('That group');
    const community = requestCommunity(c);
    const owner = communities.communityOf(group.did);
    const inCommunity: GroupPreview['viewer']['inCommunity'] = !community
      ? 'none'
      : owner?.id === community.id
        ? 'own'
        : communities.addedGroups(community.id, did).includes(group.did)
          ? 'added'
          : 'outside';
    const preview: GroupPreview = {
      group: summary(group),
      viewer: {
        status,
        roles: rolesOf(index, group.did, did) ?? [],
        powers: powersOf(index, group.did, did),
        inCommunity,
        canDelete: deleteRight(group.did, did, community?.id ?? null) !== null,
      },
      home: owner?.homeGroupDid === group.did,
    };
    return c.json(preview);
  });

  app.patch('/api/groups/:did', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageGroup');
    const body = await readJson(c);
    const name = body.optString('name', { max: LIMITS.groupNameMax, min: 1 });
    const description = body.has('description') ? (body.optString('description', { max: LIMITS.groupDescriptionMax }) ?? '') : undefined;
    const visibility = body.optOneOf('visibility', VISIBILITIES);
    const joinPolicy = body.optOneOf('joinPolicy', JOIN_POLICIES);
    const listed = body.optBool('listed');
    // Undefined leaves the area as it is; null removes it.
    const area = body.isNull('area') ? null : body.has('area') ? readArea(body.raw('area')) : undefined;

    // Only what this request changes: the row read above is never written back whole, so another
    // admin's change made while the host answers (making the group private, say) is not undone.
    const changes: Partial<GroupRow> = {};
    if (name !== undefined) changes.name = name;
    if (description !== undefined) changes.description = description;
    if (visibility !== undefined) changes.visibility = visibility;
    if (joinPolicy !== undefined) changes.joinPolicy = joinPolicy;
    if (listed !== undefined) changes.listed = listed;
    if (area !== undefined) changes.area = area ? JSON.stringify(area) : '';
    let avatarChanged = false;
    if (body.isNull('avatarMediaId')) {
      changes.avatarUrl = '';
      avatarChanged = true;
    } else if (body.has('avatarMediaId')) {
      changes.avatarUrl = readImage(body.string('avatarMediaId', { max: 128 }), actor, group.did).url;
      avatarChanged = true;
    }
    let bannerChanged = false;
    if (body.isNull('bannerMediaId')) {
      changes.bannerUrl = '';
      bannerChanged = true;
    } else if (body.has('bannerMediaId')) {
      changes.bannerUrl = readImage(body.string('bannerMediaId', { max: 128 }), actor, group.did).url;
      bannerChanged = true;
    }

    if (name !== undefined || description !== undefined || joinPolicy !== undefined || visibility !== undefined) {
      await gateway.updateGroup({
        actor,
        groupDid: group.did,
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(joinPolicy !== undefined ? { joinPolicy } : {}),
        ...(visibility !== undefined ? { isPublic: visibility === 'public' } : {}),
      });
    }
    if (visibility !== undefined || listed !== undefined || area !== undefined || avatarChanged || bannerChanged) {
      // The settings record is one record, so it is built from the group as it stands now.
      const current = index.getGroup(group.did) ?? group;
      await gateway.putSettings({ actor, groupDid: group.did, record: settingsRecordOf(deps, { ...current, ...changes }, now()) });
    }
    await index.updateGroup(group.did, { ...changes, updatedAt: now() });
    await publishHome(actor, group.did);
    return c.json({ ok: true as const });
  });

  // Its own admins may delete a group anywhere; the admins of the community it belongs to, in
  // that community's app. A home group is the community itself and is deleted with it, never here.
  app.delete('/api/groups/:did', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    const reason = (readQuery(c).optString('reason', { max: DELETE_REASON_MAX }) ?? '').trim();
    if (isHomeGroup(deps, group.did)) throw forbidden(HOME_GROUP_DELETE);
    const right = deleteRight(group.did, actor, requestCommunity(c)?.id ?? null);
    if (!right) {
      // Someone who cannot read the group is not told it exists.
      if (!isMember(index, group.did, actor) && !canSee(group, actor) && group.visibility !== 'public') throw notFound('That group');
      throw forbidden('Only an admin of the group, or of its community, can delete it.');
    }
    // Noted first: once the group's rows are gone nothing else says which files were its own, or who was in it.
    const files = index.listMediaIn('group', group.did).map((row) => row.id);
    const members = index.listMembers(group.did).map((m) => m.memberDid);
    const owner = communities.communityOf(group.did);
    try {
      if (right === 'groupAdmin') await gateway.deleteGroup({ actor, groupDid: group.did });
      else {
        // The host only sees our service account here, so whether they still run the community is
        // asked of the host first, not of the index.
        const home = await gateway.readGroup(owner!.homeGroupDid!);
        if (!home || !powersNow(home, actor).includes('manageGroup')) throw forbidden('Only an admin of the group, or of its community, can delete it.');
        await gateway.deleteGroupForCommunity({ groupDid: group.did });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) throw error;
      throw new ApiError('UpstreamFailure', 'The group could not be deleted just now. Nothing was removed. Try again in a moment.', { cause: error });
    }
    // The host has deleted it. What follows is ours; if any of it fails, the reconciler finds the
    // group gone and finishes (`reconcileGroup`).
    const at = now();
    await index.recordGroupDeletion({
      groupDid: group.did,
      name: group.name,
      communityId: owner?.id ?? '',
      deletedBy: actor,
      right,
      reason: right === 'communityAdmin' ? reason : '',
      deletedAt: at,
    });
    await index.deleteGroup(group.did);
    await communities.forgetGroup(group.did);
    const told = right === 'communityAdmin' && reason ? `${group.name}: ${reason}` : group.name;
    await notifyMany(
      deps,
      members
        .filter((did) => did !== actor && index.getUser(did))
        .map((recipientDid) => ({ recipientDid, kind: 'groupDeleted', actorDid: actor, groupDid: '', subjectUri: group.did, preview: excerpt(told), createdAt: at })),
    );
    // Everything uploaded to the group: attachments, event banners, its avatar and banner.
    await media.remove(files).catch((error: unknown) => log.warn('media: could not remove the files of a deleted group', { error: String(error) }));
    return c.json({ ok: true as const });
  });

  // ----- Joining and leaving ----------------------------------------------------------------------

  app.post('/api/groups/:did/join', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    if (isMember(index, group.did, actor)) throw conflict('You are already a member of this group.');
    // An unlisted private group is invisible to people it has no business with: asking to join it
    // must not tell them it exists, or what it is called.
    if (!group.listed && group.visibility !== 'public' && !canSee(group, actor)) throw notFound('That group');
    const message = (await readJson(c)).optString('message', { max: LIMITS.joinMessageMax }) ?? '';
    // An open home group admits at once, so that is a new member; a request waits for approval, which checks then.
    if (group.joinPolicy === 'open') await requireMemberRoom(group.did);
    const status = await gateway.requestJoin({ actor, groupDid: group.did, ...(message ? { message } : {}) });
    if (status === 'admitted') {
      await admitIntoIndex(group.did, actor);
    } else {
      await index.putJoinRequest({ groupDid: group.did, memberDid: actor, message, createdAt: now() });
      await notify(
        (await holdersOf(index, group.did, 'manageMembers')).map((recipientDid) => ({
          recipientDid,
          kind: 'joinRequest',
          actorDid: actor,
          groupDid: group.did,
          subjectUri: group.did,
          preview: excerpt(message),
          createdAt: now(),
        })),
      );
    }
    return c.json({ status });
  });

  app.post('/api/groups/:did/leave', auth.requireOnboarded, async (c) => {
    // Leaving is never refused, not even from a group closed with its community, so neither
    // `groupParam` nor `isMember` (both of which a closed group fails) decides here.
    const did = c.req.param('did');
    const group = isDid(did) ? index.getGroup(did) : undefined;
    if (!group) throw notFound('That group');
    const actor = c.var.viewer.did;
    if (!index.getMembership(group.did, actor)) {
      // Leaving a group you only asked to join withdraws the request.
      if (index.getJoinRequest(group.did, actor)) {
        await gateway.cancelJoinRequest({ actor, groupDid: group.did });
        await index.deleteJoinRequest(group.did, actor);
        return c.json({ ok: true as const });
      }
      throw notFound('Your membership');
    }
    await gateway.leaveGroup({ actor, groupDid: group.did });
    await index.deleteMembership(group.did, actor);
    return c.json({ ok: true as const });
  });

  app.get('/api/groups/:did/join-requests', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageMembers');
    const requests = await gateway.listJoinRequests({ actor, groupDid: group.did });
    return c.json({
      requests: requests
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((r) => ({ member: userSummary(index, r.memberDid), message: r.message, createdAt: r.createdAt })),
    });
  });

  app.post('/api/groups/:did/join-requests/decide', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageMembers');
    const body = await readJson(c);
    const memberDid = body.did('memberDid');
    const approve = body.bool('approve');
    if (approve) await requireMemberRoom(group.did);
    await gateway.decideJoinRequest({ actor, groupDid: group.did, memberDid, approve });
    if (approve) {
      await admitIntoIndex(group.did, memberDid);
      await notify([{ recipientDid: memberDid, kind: 'joinApproved', actorDid: actor, groupDid: group.did, subjectUri: group.did, preview: excerpt(group.name), createdAt: now() }]);
    } else {
      await index.deleteJoinRequest(group.did, memberDid);
    }
    return c.json({ ok: true as const });
  });

  // ----- Invites ----------------------------------------------------------------------------------

  app.post('/api/groups/:did/invites', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageMembers');
    const body = await readJson(c);
    const memberDid = body.did('did');
    const message = body.optString('message', { max: LIMITS.joinMessageMax }) ?? '';
    if (!index.getUser(memberDid)) throw notFound('That person');
    if (isMember(index, group.did, memberDid)) throw conflict('They are already a member.');
    await gateway.invite({ actor, groupDid: group.did, memberDid, ...(message ? { message } : {}) });
    const at = now();
    await index.putInvite({ groupDid: group.did, memberDid, invitedBy: actor, message, createdAt: at, expiresAt: at + INVITE_TTL_MS });
    await notify([{ recipientDid: memberDid, kind: 'invite', actorDid: actor, groupDid: group.did, subjectUri: group.did, preview: excerpt(message || group.name), createdAt: at }]);
    return c.json({ ok: true as const });
  });

  app.delete('/api/groups/:did/invites', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageMembers');
    const memberDid = readQuery(c).did('did');
    await gateway.revokeInvite({ actor, groupDid: group.did, memberDid });
    await index.deleteInvite(group.did, memberDid);
    return c.json({ ok: true as const });
  });

  app.post('/api/invites/respond', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const groupDid = body.did('groupDid');
    const accept = body.bool('accept');
    const actor = c.var.viewer.did;
    requireGroup(index, groupDid);
    // An invite past its time can still be declined, never accepted.
    if (!(accept ? liveInvite(groupDid, actor) : index.getInvite(groupDid, actor))) throw notFound('That invite');
    if (accept) await requireMemberRoom(groupDid);
    const status = await gateway.respondToInvite({ actor, groupDid, accept });
    if (status === 'admitted') await admitIntoIndex(groupDid, actor);
    else await index.deleteInvite(groupDid, actor);
    return c.json({ status });
  });

  // ----- Members and roles ------------------------------------------------------------------------

  app.put('/api/groups/:did/members/roles', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageMembers');
    const body = await readJson(c);
    const memberDid = body.did('memberDid');
    const requested = body.stringArray('roles', { maxItems: 50, maxLength: 64 });
    const membership = index.getMembership(group.did, memberDid);
    if (!membership) throw notFound('That member');
    for (const roleId of requested) if (!index.getRole(group.did, roleId)) throw invalid(`There is no role "${roleId}" in this group.`);
    const next = new Set(requested);
    next.add(defaultRoleId(index, group.did));
    const current = jsonStrings(membership.roles);
    const changed = [...next].filter((r) => !current.includes(r)).concat(current.filter((r) => !next.has(r)));
    const assignable = assignableRoles(index, group.did, actor);
    for (const roleId of changed) {
      if (roleId === BUILTIN_ROLES.app || index.getRole(group.did, roleId)?.isBot) throw forbidden('That role belongs to the app itself.');
      if (assignable !== '*' && !assignable.has(roleId)) throw forbidden('Your roles do not let you assign or remove that role.');
    }
    if (changed.length === 0) return c.json({ ok: true as const });
    // A group always keeps an admin: leaving is refused in the same position.
    if (current.includes(BUILTIN_ROLES.admin) && !next.has(BUILTIN_ROLES.admin)) {
      const admins = await index.listRoleHolders(group.did, [BUILTIN_ROLES.admin], 2);
      if (admins.every((m) => m.memberDid === memberDid)) {
        throw conflict(`${memberDid === actor ? 'You are' : 'They are'} the only admin. Make someone else an admin first.`);
      }
    }
    const roles = [...next];
    await gateway.setMemberRoles({ actor, groupDid: group.did, memberDid, roles });
    // Only the roles, and only while they are still a member: a removal meanwhile stays.
    await index.updateMembership(group.did, memberDid, { roles: JSON.stringify(roles) });
    if (!isMember(index, group.did, memberDid)) return c.json({ ok: true as const });
    const names = roles.map((r) => index.getRole(group.did, r)?.name ?? r).join(', ');
    await notify([{ recipientDid: memberDid, kind: 'roleChanged', actorDid: actor, groupDid: group.did, subjectUri: group.did, preview: excerpt(names), createdAt: now() }]);
    return c.json({ ok: true as const });
  });

  app.delete('/api/groups/:did/members', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageMembers', 'moderate');
    const memberDid = readQuery(c).did('memberDid');
    if (memberDid === actor) throw invalid('To leave the group, use Leave group.');
    const target = rolesOf(index, group.did, memberDid);
    if (!target) throw notFound('That member');
    if (target.includes(BUILTIN_ROLES.app)) throw forbidden('The app needs to stay in the group to keep it in sync.');
    if (target.includes(BUILTIN_ROLES.admin) && !isAdmin(index, group.did, actor)) throw forbidden('Only an admin can remove an admin.');
    await gateway.removeMember({ actor, groupDid: group.did, memberDid });
    await index.deleteMembership(group.did, memberDid);
    // As a member they could read every shared event's link, and a link lets its holder in as a
    // guest: the group's shared events get new ones. Guests who already answered keep their place.
    for (const event of index.listEvents(group.did)) {
      if (event.shareable && event.shareToken) await index.updateEvent(event.uri, { shareToken: deps.secrets.randomToken(18) });
    }
    return c.json({ ok: true as const });
  });

  app.put('/api/groups/:did/roles', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageGroup');
    const body = await readJson(c);
    const name = body.string('name', { max: LIMITS.roleNameMax });
    const description = body.optString('description', { max: LIMITS.roleDescriptionMax }) ?? '';
    const color = body.oneOf('color', FLAIR_COLORS);
    const emoji = body.optString('emoji', { max: 16 }) ?? '';
    const powers = body.stringArray('powers', { maxItems: POWERS.length, maxLength: 32 });
    for (const power of powers) if (!(POWERS as readonly string[]).includes(power)) throw invalid(`"${power}" is not a power.`);
    const canAssign = body.stringArray('canAssign', { maxItems: 50, maxLength: 64 });

    const givenId = body.optString('roleId', { max: 64 });
    let roleId: string;
    const existing = givenId ? index.getRole(group.did, givenId) : undefined;
    if (givenId) {
      if (!existing) throw notFound('That role');
      roleId = givenId;
    } else {
      const derived = roleIdFromName(name);
      if (!derived) throw invalid('Give the role a name with some letters in it.');
      if (index.getRole(group.did, derived)) throw conflict('A role with that name already exists.');
      roleId = derived;
    }
    if (existing?.isBot || roleId === BUILTIN_ROLES.app) throw forbidden('That role belongs to the app itself.');

    const flair: FlairRecord = { $type: NSID.flair, color, ...(emoji ? { emoji } : {}) };
    if (roleId === BUILTIN_ROLES.admin) {
      // The admin role always holds every power; only how it looks can change.
      await gateway.putFlair({ actor, groupDid: group.did, roleId, record: flair });
      await index.putRole({ ...existing!, color, emoji });
      return c.json({ roleId });
    }

    const held = powersOf(index, group.did, actor);
    const wanted = powers as Power[];
    const previous = existing ? (jsonStrings(existing.powers) as Power[]) : [];
    // Only powers that change need to be held: an editor may keep powers they cannot grant.
    for (const power of POWERS) {
      if (wanted.includes(power) !== previous.includes(power) && !held.includes(power)) {
        throw forbidden('You cannot give or take away powers you do not have.');
      }
    }
    const assignable = assignableRoles(index, group.did, actor);
    for (const id of canAssign) {
      if (id === '*') {
        if (assignable !== '*') throw forbidden('You cannot let a role assign every role.');
        continue;
      }
      if (!isRoleId(id) || (id !== roleId && !index.getRole(group.did, id))) throw invalid(`There is no role "${id}" in this group.`);
      if (id === BUILTIN_ROLES.app) throw forbidden('That role belongs to the app itself.');
      if (assignable !== '*' && !assignable.has(id)) throw forbidden('You cannot let a role assign roles you cannot assign.');
    }

    const permissions = mergePowerPermissions(existing ? jsonStrings(existing.permissions) : [], wanted);
    await gateway.putRole({ actor, groupDid: group.did, role: { roleId, displayName: name, description, permissions, canAssign } });
    await gateway.putFlair({ actor, groupDid: group.did, roleId, record: flair });
    const input = roleInput(
      group.did,
      { roleId, displayName: name, description, permissions, canAssign, isDefault: existing?.isDefault ?? false, isBot: false },
      existing ? { color, emoji, position: existing.position } : undefined,
      index.listRoles(group.did).map((r) => r.position),
    );
    await index.putRole({ ...input, color, emoji });
    return c.json({ roleId });
  });

  app.delete('/api/groups/:did/roles', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageGroup');
    const roleId = readQuery(c).string('roleId', { max: 64 });
    const role = index.getRole(group.did, roleId);
    if (!role) throw notFound('That role');
    if (role.isDefault || role.isBot || roleId === BUILTIN_ROLES.admin) throw forbidden('That role is built in and cannot be deleted.');
    // Deleting a role takes its powers from its holders, so it needs what editing them away needs.
    const held = powersOf(index, group.did, actor);
    const carried = new Set([...jsonStrings(role.powers), ...permissionsToPowers(jsonStrings(role.permissions))]);
    if ([...carried].some((power) => (POWERS as readonly string[]).includes(power) && !held.includes(power as Power))) {
      throw forbidden('You cannot delete a role with powers you do not have.');
    }
    await gateway.deleteRole({ actor, groupDid: group.did, roleId });
    await gateway.deleteFlair({ actor, groupDid: group.did, roleId }).catch((error: unknown) => {
      if (!(error instanceof ApiError && error.code === 'NotFound')) throw error;
    });
    await index.deleteRole(group.did, roleId);
    // The group host drops the role from its holders; mirror that so powers stop at once.
    for (const { memberDid } of await index.listRoleHolders(group.did, [roleId], Number.MAX_SAFE_INTEGER)) {
      // Read again now, and only the roles written: a member removed or changed meanwhile stays so.
      const roles = rolesOf(index, group.did, memberDid);
      if (roles?.includes(roleId)) await index.updateMembership(group.did, memberDid, { roles: JSON.stringify(roles.filter((r) => r !== roleId)) });
    }
    for (const channel of index.listChannels(group.did)) {
      const readRoles = jsonStrings(channel.readRoles);
      if (readRoles.includes(roleId)) {
        // A channel only that role could read must not open up to everyone: it falls back to admins.
        const remaining = readRoles.filter((r) => r !== roleId);
        await index.updateChannel(channel.id, { readRoles: JSON.stringify(remaining.length > 0 ? remaining : [BUILTIN_ROLES.admin]) });
      }
    }
    return c.json({ ok: true as const });
  });

  return app;
}
