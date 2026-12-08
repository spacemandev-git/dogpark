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
  normalizeArea,
  NSID,
  POWERS,
  roleIdFromName,
  VISIBILITIES,
  type FlairRecord,
  type GroupPreview,
  type MediaRef,
  type Power,
  type ViewerGroupStatus,
  type GroupArea,
} from '@dogpark/shared';
import type { GroupRow, NotificationInput } from '@dogpark/stdb';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { ApiError, conflict, forbidden, invalid, notFound } from '../errors.ts';
import {
  assignableRoles,
  holdersOf,
  isAdmin,
  isMember,
  jsonStrings,
  powersOf,
  requireGroup,
  requirePower,
  rolesOf,
} from '../domain/access.ts';
import { excerpt } from '../domain/content.ts';
import { defaultRoleId, indexGroupState, roleInput, settingsRecordOf } from '../domain/groups.ts';
import { groupSummary, userSummary } from '../domain/views.ts';
import { readJson, readQuery, type Fields } from '../http/validate.ts';

const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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
  const { index, gateway, media, log, now } = deps;
  const app = new Hono<AppEnv>();

  const groupParam = (did: string | undefined): GroupRow => {
    if (!isDid(did)) throw notFound('That group');
    return requireGroup(index, did);
  };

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

  app.get('/api/groups/search', auth.requireOnboarded, (c) => {
    const query = readQuery(c);
    const q = query.optString('q', { max: 100 }) ?? '';
    const limit = query.optInt('limit', { min: 1, max: 50 }) ?? 20;
    const rows = q ? rankGroups(index.allGroups(), q) : [...index.allGroups()].filter((g) => g.listed).sort((a, b) => b.memberCount - a.memberCount);
    return c.json({ groups: rows.slice(0, limit).map(groupSummary) });
  });

  app.get('/api/groups/check-address', auth.requireOnboarded, async (c) => {
    const address = readQuery(c).string('address', { max: 63 }).toLowerCase();
    if (!isGroupAddress(address)) throw invalid('Use 3 to 63 lowercase letters, digits and dashes, starting and ending with a letter or digit.');
    return c.json(await gateway.checkGroupAddress(address));
  });

  // ----- Create, read, update, delete -------------------------------------------------------------

  app.post('/api/groups', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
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
    await indexGroupState(
      deps,
      state,
      { avatarUrl: avatar?.url ?? '', bannerUrl: banner?.url ?? '', visibility, listed, area: '' },
      at,
    );
    return c.json({ group: groupSummary(index.getGroup(state.did)!) });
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
      : index.getInvite(group.did, did)
        ? 'invited'
        : index.getJoinRequest(group.did, did)
          ? 'pending'
          : 'none';
    // An unlisted private group is invisible to people it has no business with.
    if (status === 'none' && !group.listed && group.visibility !== 'public') throw notFound('That group');
    const preview: GroupPreview = {
      group: groupSummary(group),
      viewer: { status, roles: rolesOf(index, group.did, did) ?? [], powers: powersOf(index, group.did, did) },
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

    const next: GroupRow = { ...group, updatedAt: now() };
    if (name !== undefined) next.name = name;
    if (description !== undefined) next.description = description;
    if (visibility !== undefined) next.visibility = visibility;
    if (joinPolicy !== undefined) next.joinPolicy = joinPolicy;
    if (listed !== undefined) next.listed = listed;
    if (area !== undefined) next.area = area ? JSON.stringify(area) : '';
    let avatarChanged = false;
    if (body.isNull('avatarMediaId')) {
      next.avatarUrl = '';
      avatarChanged = true;
    } else if (body.has('avatarMediaId')) {
      next.avatarUrl = readImage(body.string('avatarMediaId', { max: 128 }), actor, group.did).url;
      avatarChanged = true;
    }
    let bannerChanged = false;
    if (body.isNull('bannerMediaId')) {
      next.bannerUrl = '';
      bannerChanged = true;
    } else if (body.has('bannerMediaId')) {
      next.bannerUrl = readImage(body.string('bannerMediaId', { max: 128 }), actor, group.did).url;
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
      await gateway.putSettings({ actor, groupDid: group.did, record: settingsRecordOf(deps, next, now()) });
    }
    const { memberCount: _m, postSeq: _p, ...input } = next;
    await index.putGroup(input);
    return c.json({ ok: true as const });
  });

  app.delete('/api/groups/:did', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    requirePower(index, group.did, actor, 'manageGroup');
    if (!isAdmin(index, group.did, actor)) throw forbidden('Only an admin can delete the group.');
    // Noted first: once the group's rows are gone nothing else says which files were its own.
    const files = index.listMediaIn('group', group.did).map((row) => row.id);
    await gateway.deleteGroup({ actor, groupDid: group.did });
    await index.deleteGroup(group.did);
    // Everything uploaded to the group: attachments, event banners, its avatar and banner.
    await media.remove(files).catch((error: unknown) => log.warn('media: could not remove the files of a deleted group', { error: String(error) }));
    return c.json({ ok: true as const });
  });

  // ----- Joining and leaving ----------------------------------------------------------------------

  app.post('/api/groups/:did/join', auth.requireOnboarded, async (c) => {
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    if (isMember(index, group.did, actor)) throw conflict('You are already a member of this group.');
    const message = (await readJson(c)).optString('message', { max: LIMITS.joinMessageMax }) ?? '';
    const status = await gateway.requestJoin({ actor, groupDid: group.did, ...(message ? { message } : {}) });
    if (status === 'admitted') {
      await admitIntoIndex(group.did, actor);
    } else {
      await index.putJoinRequest({ groupDid: group.did, memberDid: actor, message, createdAt: now() });
      await notify(
        holdersOf(index, group.did, 'manageMembers').map((recipientDid) => ({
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
    const group = groupParam(c.req.param('did'));
    const actor = c.var.viewer.did;
    if (!isMember(index, group.did, actor)) {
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
    if (!index.getInvite(groupDid, actor)) throw notFound('That invite');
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
      if (roleId === BUILTIN_ROLES.app || index.getRole(group.did, roleId)?.isBot) throw forbidden('That role belongs to Dog Park itself.');
      if (assignable !== '*' && !assignable.has(roleId)) throw forbidden('Your roles do not let you assign or remove that role.');
    }
    if (changed.length === 0) return c.json({ ok: true as const });
    const roles = [...next];
    await gateway.setMemberRoles({ actor, groupDid: group.did, memberDid, roles });
    await index.putMembership({ ...membership, roles: JSON.stringify(roles) });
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
    if (target.includes(BUILTIN_ROLES.app)) throw forbidden('Dog Park needs to stay in the group to keep it in sync.');
    if (target.includes(BUILTIN_ROLES.admin) && !isAdmin(index, group.did, actor)) throw forbidden('Only an admin can remove an admin.');
    await gateway.removeMember({ actor, groupDid: group.did, memberDid });
    await index.deleteMembership(group.did, memberDid);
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
    if (existing?.isBot || roleId === BUILTIN_ROLES.app) throw forbidden('That role belongs to Dog Park itself.');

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
      if (id === BUILTIN_ROLES.app) throw forbidden('That role belongs to Dog Park itself.');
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
    await gateway.deleteRole({ actor, groupDid: group.did, roleId });
    await gateway.deleteFlair({ actor, groupDid: group.did, roleId }).catch((error: unknown) => {
      if (!(error instanceof ApiError && error.code === 'NotFound')) throw error;
    });
    await index.deleteRole(group.did, roleId);
    // The group host drops the role from its holders; mirror that so powers stop at once.
    for (const membership of index.listMembers(group.did)) {
      const roles = jsonStrings(membership.roles);
      if (roles.includes(roleId)) await index.putMembership({ ...membership, roles: JSON.stringify(roles.filter((r) => r !== roleId)) });
    }
    for (const channel of index.listChannels(group.did)) {
      const readRoles = jsonStrings(channel.readRoles);
      if (readRoles.includes(roleId)) {
        const { messageSeq: _s, lastMessageAt: _l, ...input } = channel;
        // A channel only that role could read must not open up to everyone: it falls back to admins.
        const remaining = readRoles.filter((r) => r !== roleId);
        await index.putChannel({ ...input, readRoles: JSON.stringify(remaining.length > 0 ? remaining : [BUILTIN_ROLES.admin]) });
      }
    }
    return c.json({ ok: true as const });
  });

  return app;
}
