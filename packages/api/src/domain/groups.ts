/** Mirroring what the group host answers into the index, and the group's settings record. */

import {
  BUILTIN_ROLES,
  NSID,
  permissionsToPowers,
  areaRecord,
  parseAreaColumn,
  type MediaKind,
  type MediaRef,
  type SettingsRecord,
} from '@dogpark/shared';
import type { GroupInput, GroupRow, RoleInput, ServiceIndexReads } from '@dogpark/index';
import type { GroupRoleState, GroupState } from '../atproto/gateway.ts';
import type { Deps } from '../context.ts';

/** Display order of roles: admin first, then custom roles, then the default and the bot role. */
export function rolePosition(role: Pick<GroupRoleState, 'roleId' | 'isDefault' | 'isBot'>, existing: number | undefined, others: number[]): number {
  if (existing !== undefined) return existing;
  if (role.roleId === BUILTIN_ROLES.admin) return 0;
  if (role.isBot) return 1000;
  if (role.isDefault) return 900;
  return Math.max(0, ...others.filter((p) => p < 900)) + 1;
}

export function roleInput(
  groupDid: string,
  role: GroupRoleState,
  existing: { color: string; emoji: string; position: number } | undefined,
  others: number[],
): RoleInput {
  return {
    groupDid,
    roleId: role.roleId,
    name: role.displayName,
    description: role.description,
    color: existing?.color ?? '',
    emoji: existing?.emoji ?? '',
    // The bot role's permission set is the service account's tool, never a power in the app.
    powers: JSON.stringify(role.isBot ? [] : permissionsToPowers(role.permissions)),
    permissions: JSON.stringify(role.permissions),
    canAssign: JSON.stringify(role.canAssign),
    isDefault: role.isDefault,
    isBot: role.isBot,
    position: rolePosition(role, existing?.position, others),
  };
}

/** A media reference rebuilt from the media row, for records that must keep an existing file. */
export function mediaRefFromRow(index: ServiceIndexReads, id: string): MediaRef | undefined {
  const row = index.getMedia(id);
  if (!row || row.status !== 'ready' || row.encrypted) return undefined;
  const ref: MediaRef = { id: row.id, kind: row.kind as MediaKind, mime: row.mime, size: row.size };
  if (row.sha256) ref.sha256 = row.sha256;
  if (row.width) ref.width = row.width;
  if (row.height) ref.height = row.height;
  if (row.durationMs) ref.durationMs = row.durationMs;
  if (row.name) ref.name = row.name;
  return ref;
}

/** The media ID behind a URL `media.url` made, if it is one. */
export function mediaIdFromUrl(deps: Pick<Deps, 'media'>, url: string): string | null {
  if (!url) return null;
  const id = decodeURIComponent(url.split('?')[0]!.split('/').pop() ?? '');
  return id && deps.media.url(id) === url ? id : null;
}

export function settingsRecordOf(deps: Pick<Deps, 'index' | 'media'>, row: GroupRow, at: number): SettingsRecord {
  const record: SettingsRecord = {
    $type: NSID.settings,
    visibility: row.visibility === 'public' ? 'public' : 'private',
    listed: row.listed,
    updatedAt: new Date(at).toISOString(),
  };
  const area = parseAreaColumn(row.area);
  if (area) record.area = areaRecord(area);
  if (row.createGroups === 'managers') record.createGroups = 'managers';
  // Only an upload to our media service becomes a reference; an avatar URL the group host reported is not ours to restate.
  const avatarId = mediaIdFromUrl(deps, row.avatarUrl);
  const avatar = avatarId ? mediaRefFromRow(deps.index, avatarId) : undefined;
  if (avatar) record.avatar = avatar;
  const bannerId = mediaIdFromUrl(deps, row.bannerUrl);
  const banner = bannerId ? mediaRefFromRow(deps.index, bannerId) : undefined;
  if (banner) record.banner = banner;
  return record;
}

/** Writes a group as the group host answered it: the group row, its roles and its members. */
export async function indexGroupState(
  deps: Pick<Deps, 'index'>,
  state: GroupState,
  extra: Pick<GroupInput, 'avatarUrl' | 'bannerUrl' | 'visibility' | 'listed' | 'area' | 'createGroups'>,
  at: number,
): Promise<void> {
  const { index } = deps;
  const existing = index.getGroup(state.did);
  await index.putGroup({
    did: state.did,
    handle: state.handle,
    name: state.displayName,
    description: state.description,
    joinPolicy: state.joinPolicy,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    ...extra,
    avatarUrl: extra.avatarUrl || state.avatarUrl,
  });
  const positions: number[] = [];
  for (const role of state.roles) {
    const input = roleInput(state.did, role, index.getRole(state.did, role.roleId), positions);
    positions.push(input.position);
    await index.putRole(input);
  }
  const unread = new Set(state.unreadWriters);
  for (const member of state.members) {
    await index.putMembership({
      groupDid: state.did,
      memberDid: member.did,
      roles: JSON.stringify(member.roles),
      joinedAt: member.joinedAt,
      // A confirmation that could not be read this time is not taken back (as in the reconciler).
      confirmed: member.confirmed || (unread.has(member.did) && (index.getMembership(state.did, member.did)?.confirmed ?? false)),
    });
  }
}

/** The default role new members get. */
export function defaultRoleId(index: ServiceIndexReads, groupDid: string): string {
  return index.listRoles(groupDid).find((r) => r.isDefault)?.roleId ?? BUILTIN_ROLES.member;
}
