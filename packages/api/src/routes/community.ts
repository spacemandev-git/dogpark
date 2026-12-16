/**
 * The community a request is for: the outside groups a person added to its app, and the
 * community's own group settings. A community is its home group, so its settings live on that
 * group's settings record and are changed by those who run it (`manageGroup` there).
 */

import { BUILTIN_ROLES, COMMUNITY_GROUP_ADMINS, type CommunityGroupInfo, type CommunityGroupSettings, type GroupDeletionInfo, type Visibility } from '@dogpark/shared';
import type { GroupRow } from '@dogpark/index';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { conflict, forbidden, notFound } from '../errors.ts';
import { canReadGroup, isMember, requireGroup, requirePower } from '../domain/access.ts';
import { requestCommunity } from '../domain/community.ts';
import { settingsRecordOf } from '../domain/groups.ts';
import { groupSummary, userSummary } from '../domain/views.ts';
import { readJson, readQuery } from '../http/validate.ts';

/** How many outside groups one person may add to one community's app: the list must stay one screen. */
export const ADDED_GROUPS_MAX = 200;

export function communityRoutes(deps: Deps, auth: AuthMiddleware): Hono<AppEnv> {
  const { index, gateway, communities, now } = deps;
  const app = new Hono<AppEnv>();

  const here = (c: Parameters<typeof requestCommunity>[0]) => {
    const community = requestCommunity(c);
    if (!community) throw notFound('That community');
    return community;
  };

  // Only those the person may still read: one made private since, or that removed them, drops out
  // (it stays added, and shows again if they may read it again).
  app.get('/api/community/added-groups', auth.requireOnboarded, (c) => {
    const community = here(c);
    const viewer = c.var.viewer.did;
    const groups = communities
      .addedGroups(community.id, viewer)
      .map((did) => index.getGroup(did))
      .filter((g): g is GroupRow => g !== undefined && canReadGroup(index, g, viewer))
      .map((g) => groupSummary(deps, g));
    return c.json({ groups });
  });

  app.post('/api/community/added-groups', auth.requireOnboarded, async (c) => {
    const community = here(c);
    const groupDid = (await readJson(c)).did('groupDid');
    const viewer = c.var.viewer.did;
    const group = requireGroup(index, groupDid);
    // Only a group the person may read: adding must not be a way to see one they cannot.
    if (!isMember(index, group.did, viewer) && !canReadGroup(index, group, viewer)) throw notFound('That group');
    if (communities.communityOf(group.did)?.id === community.id) throw conflict('That group is already part of this community.');
    const added = communities.addedGroups(community.id, viewer);
    if (added.includes(group.did)) return c.json({ ok: true as const });
    if (added.length >= ADDED_GROUPS_MAX) throw conflict(`You have added ${ADDED_GROUPS_MAX} groups here. Remove one to add another.`);
    await communities.addGroup(community.id, viewer, group.did);
    return c.json({ ok: true as const });
  });

  app.delete('/api/community/added-groups', auth.requireOnboarded, async (c) => {
    const community = here(c);
    const groupDid = readQuery(c).did('groupDid');
    await communities.removeAddedGroup(community.id, c.var.viewer.did, groupDid);
    return c.json({ ok: true as const });
  });

  const homeOf = (communityId: string): GroupRow => {
    const did = communities.byId(communityId)?.homeGroupDid;
    const home = did ? index.getGroup(did) : undefined;
    if (!home) throw notFound('This community’s home group');
    return home;
  };

  // For those who run the community: every one of its groups, private ones too, with what the
  // group shows to anyone (name, picture, size, admins) and nothing from inside it.
  app.get('/api/community/groups', auth.requireOnboarded, async (c) => {
    const community = here(c);
    const home = homeOf(community.id);
    requirePower(index, home.did, c.var.viewer.did, 'manageGroup');
    const query = readQuery(c);
    const after = query.optString('after', { max: 600 }) ?? '';
    const limit = query.optInt('limit', { min: 1, max: 100 }) ?? 50;
    const key = (g: GroupRow) => `${g.name.toLowerCase()}\u0000${g.did}`;
    const all = communities
      .groupsOf(community.id)
      .map((did) => index.getGroup(did))
      .filter((g): g is GroupRow => g !== undefined)
      .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
      .filter((g) => !after || key(g) > after);
    const page = all.slice(0, limit);
    const groups: CommunityGroupInfo[] = await Promise.all(
      page.map(async (g) => ({
        did: g.did,
        handle: g.handle,
        name: g.name,
        avatarUrl: g.avatarUrl,
        visibility: (g.visibility === 'public' ? 'public' : 'private') as Visibility,
        listed: g.listed,
        memberCount: g.memberCount,
        createdAt: g.createdAt,
        admins: (await index.listRoleHolders(g.did, [BUILTIN_ROLES.admin], COMMUNITY_GROUP_ADMINS)).map((m) => userSummary(index, m.memberDid)),
        home: g.did === home.did,
      })),
    );
    return c.json({ groups, next: all.length > limit ? key(page[page.length - 1]!) : null });
  });

  app.get('/api/community/deletions', auth.requireOnboarded, async (c) => {
    const community = here(c);
    requirePower(index, homeOf(community.id).did, c.var.viewer.did, 'manageGroup');
    const rows = await index.listGroupDeletions(community.id, 200);
    const deletions: GroupDeletionInfo[] = rows.map((r) => ({
      groupDid: r.groupDid,
      name: r.name,
      by: userSummary(index, r.deletedBy),
      as: r.right === 'communityAdmin' ? 'communityAdmin' : 'groupAdmin',
      reason: r.reason,
      deletedAt: r.deletedAt,
    }));
    return c.json({ deletions });
  });

  app.get('/api/community/settings', auth.requireOnboarded, (c) => {
    const home = homeOf(here(c).id);
    const settings: CommunityGroupSettings = { whoCreatesGroups: home.createGroups === 'managers' ? 'managers' : 'members' };
    return c.json(settings);
  });

  app.put('/api/community/settings', auth.requireOnboarded, async (c) => {
    const home = homeOf(here(c).id);
    const actor = c.var.viewer.did;
    requirePower(index, home.did, actor, 'manageGroup');
    const body = await readJson(c);
    const who = body.optOneOf('whoCreatesGroups', ['members', 'managers'] as const);
    if (who === undefined) return c.json({ ok: true as const });
    const createGroups = who === 'managers' ? 'managers' : '';
    if (createGroups === home.createGroups) return c.json({ ok: true as const });
    if (!isMember(index, home.did, actor)) throw forbidden();
    await gateway.putSettings({ actor, groupDid: home.did, record: settingsRecordOf(deps, { ...home, createGroups }, now()) });
    // Only this setting: the home group read above is never written back whole.
    await index.updateGroup(home.did, { createGroups, updatedAt: now() });
    return c.json({ ok: true as const });
  });

  return app;
}
