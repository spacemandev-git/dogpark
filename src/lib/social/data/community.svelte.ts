/**
 * The community's side of the app: its home group as the viewer stands in it (member or not, and
 * whether they run the community), the outside groups they added to this app, and, for those who
 * run it, every group of the community, the log of deletions and who may start groups. These
 * routes are not in the social client's stores, so they are called directly and kept here.
 */

import type { CommunityGroupInfo, CommunityGroupSettings, GroupDeletionInfo, GroupPreview, GroupSummary } from '@dogpark/shared';
import { messageOf, setRunsCommunity } from '../errors.ts';
import { currentCommunity } from '../community.svelte.ts';
import { social } from './client.ts';

type Status = 'idle' | 'loading' | 'ready' | 'error';

const home = $state<{ status: Status; preview: GroupPreview | null; error: string }>({ status: 'idle', preview: null, error: '' });
const added = $state<{ status: Status; groups: GroupSummary[]; error: string }>({ status: 'idle', groups: [], error: '' });

/** The home group's preview: whether the viewer is a member, and what they may do there. */
export async function loadHome(): Promise<void> {
  const did = currentCommunity()?.homeGroupDid;
  if (!did) return;
  if (home.status === 'idle') home.status = 'loading';
  try {
    home.preview = await social.groups.preview(did);
    home.status = 'ready';
  } catch (error) {
    home.error = messageOf(error);
    home.status = 'error';
  }
}

export const communityHome = {
  get status() {
    return home.status;
  },
  get preview() {
    return home.preview;
  },
  get error() {
    return home.error;
  },
  /** Holds `manageGroup` in the home group: runs the community. */
  get runs(): boolean {
    return home.preview?.viewer.powers.includes('manageGroup') ?? false;
  },
  get isMember(): boolean {
    return home.preview?.viewer.status === 'member';
  },
};

setRunsCommunity(() => communityHome.runs);

/** Joins the home group (or asks to). Answers what happened. */
export async function joinCommunity(message?: string): Promise<'admitted' | 'pending'> {
  const did = currentCommunity()?.homeGroupDid;
  if (!did) throw new Error('This community has no home group yet.');
  const result = await social.groups.join(did, message);
  // The API writes to atproto first and the index after, so a preview read straight away can
  // still say "not a member": the join's own answer is what counts.
  const preview = home.preview;
  if (preview) home.preview = { ...preview, viewer: { ...preview.viewer, status: result === 'admitted' ? 'member' : 'pending' } };
  return result;
}

// ----- Outside groups ----------------------------------------------------------------------------

export async function loadAddedGroups(): Promise<void> {
  if (added.status === 'idle') added.status = 'loading';
  try {
    added.groups = (await social.api.call('GET /api/community/added-groups')).groups;
    added.status = 'ready';
  } catch (error) {
    added.error = messageOf(error);
    added.status = 'error';
  }
}

export const addedGroups = {
  get status() {
    return added.status;
  },
  get groups() {
    return added.groups;
  },
  get error() {
    return added.error;
  },
  has(did: string): boolean {
    return added.groups.some((g) => g.did === did);
  },
};

/** A group of any community, by its address, link or the domain of its community. */
export async function lookupGroup(q: string): Promise<GroupSummary | null> {
  return (await social.api.call('GET /api/groups/lookup', { query: { q } })).group;
}

export async function addGroup(groupDid: string): Promise<void> {
  await social.api.call('POST /api/community/added-groups', { body: { groupDid } });
  await loadAddedGroups();
}

export async function removeAddedGroup(groupDid: string): Promise<void> {
  await social.api.call('DELETE /api/community/added-groups', { query: { groupDid } });
  added.groups = added.groups.filter((g) => g.did !== groupDid);
}

// ----- Running the community ---------------------------------------------------------------------

/** One page of the community's groups, by name. `after` is the last page's `next`. */
export function communityGroups(after?: string): Promise<{ groups: CommunityGroupInfo[]; next: string | null }> {
  return social.api.call('GET /api/community/groups', { query: after ? { after, limit: 50 } : { limit: 50 } });
}

export async function groupDeletions(): Promise<GroupDeletionInfo[]> {
  return (await social.api.call('GET /api/community/deletions')).deletions;
}

export function communitySettings(): Promise<CommunityGroupSettings> {
  return social.api.call('GET /api/community/settings');
}

export async function saveCommunitySettings(settings: Partial<CommunityGroupSettings>): Promise<void> {
  await social.api.call('PUT /api/community/settings', { body: settings });
}

/** Deletes a group: as its admin, or as one who runs its community (then `reason` is told to its members). */
export async function deleteGroup(groupDid: string, reason?: string): Promise<void> {
  await social.api.call('DELETE /api/groups/:did', { params: { did: groupDid }, query: reason ? { reason } : {} });
}
