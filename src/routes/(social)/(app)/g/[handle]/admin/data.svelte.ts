// Data seam for a group's admin area: every section's rows and actions.
import type { ModerationQueue } from '@dogpark/client';
import { hasPower } from '@dogpark/shared';
import type { GroupInviteRow, UserRow } from '@dogpark/index';
import { goto } from '$app/navigation';
import { act } from '#lib/social/data/act.ts';
import { roleRow, userRow } from '#lib/social/data/adapt.ts';
import { memberListData } from '../(tabs)/data.svelte.ts';
import { social, live } from '#lib/social/data/client.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { forgetGroup, groupDetail } from '#lib/social/data/groups.svelte.ts';
import { uploadImage } from '#lib/social/data/images.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import { groupPath } from '#lib/social/paths.ts';
import type { GroupSettingsDraft, RoleDraft } from '#lib/social/screens/drafts.ts';
import type { GroupView } from '#lib/social/types.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';

/** Saving state and error for a form, with what to do after it saved. */
function form() {
  const state = $state({ saving: false, error: null as string | null });
  return {
    get saving() {
      return state.saving;
    },
    get error() {
      return state.error;
    },
    async run(work: () => Promise<unknown>): Promise<boolean> {
      state.saving = true;
      state.error = null;
      try {
        await work();
        return true;
      } catch (error) {
        state.error = messageOf(error);
        return false;
      } finally {
        state.saving = false;
      }
    },
  };
}

const queues = new Map<string, ModerationQueue>();

/**
 * A group's report queue, shared by the frame's count and the queue page. It comes from the API,
 * not a subscription, so it is fetched when the admin area opens and again after each action.
 */
function moderationQueue(did: string): ModerationQueue {
  let queue = queues.get(did);
  if (!queue) {
    queue = social.moderation.queue(did);
    queues.set(did, queue);
  }
  return queue;
}

/** The queue, fetched again if it was loaded before (a new one loads itself). */
function freshQueue(did: string): ModerationQueue {
  const existed = queues.has(did);
  const queue = moderationQueue(did);
  // Not now: this runs while a page renders, and the refresh updates a store the page is reading.
  if (existed) queueMicrotask(() => void queue.refresh());
  return queue;
}

export function adminFrameData(did: string, getView: () => GroupView) {
  const requests = live(social.groups.joinRequests(did));
  // Only moderators may read the queue; asking without the power would just fail.
  const queue = hasPower(getView().powers, 'moderate') ? live(freshQueue(did).queue) : null;
  return {
    get requestCount() {
      return hasPower(getView().powers, 'manageMembers') ? requests.current.data.length : 0;
    },
    get reportCount() {
      return queue ? queue.current.data.filter((s) => s.status === 'open').length : 0;
    },
  };
}

export function settingsData(did: string, getView: () => GroupView) {
  const f = form();
  return {
    get saving() {
      return f.saving;
    },
    get error() {
      return f.error;
    },
    onsave(draft: GroupSettingsDraft) {
      void f
        .run(async () => {
          const [avatarMediaId, bannerMediaId] = await Promise.all([
            draft.avatar ? uploadImage(draft.avatar, { kind: 'group', id: did }) : undefined,
            draft.banner ? uploadImage(draft.banner, { kind: 'group', id: did }) : undefined,
          ]);
          await social.groups.update(did, {
            name: draft.name,
            description: draft.description,
            visibility: draft.visibility,
            joinPolicy: draft.joinPolicy,
            listed: draft.listed,
            area: draft.area,
            ...(avatarMediaId ? { avatarMediaId } : {}),
            ...(bannerMediaId ? { bannerMediaId } : {}),
          });
        })
        .then((ok) => {
          if (ok) toasts.show('Group settings saved.', 'success');
        });
    },
    ondelete() {
      const { name, handle } = getView().group;
      const undo = forgetGroup(handle);
      // `act` answers undefined when the call failed; the call itself answers nothing, so say true.
      void act(async () => (await social.groups.remove(did), true), `${name} was deleted.`).then((done) => {
        if (done) void goto('/groups', { replaceState: true });
        else undo();
      });
    },
  };
}

export function rolesData(did: string) {
  return {
    // Everyone holds the default role, so the group's own count. Other roles count what the live head
    // holds: their holders sort first, so this is exact unless they are more than the head.
    holders: (roleId: string) => {
      const detail = groupDetail(did).data;
      if (detail.roles.find((r) => r.roleId === roleId)?.isDefault && detail.group) return detail.group.memberCount;
      return detail.members.filter((m) => m.roles.some((r) => r.roleId === roleId)).length;
    },
  };
}

export function roleEditorData(did: string, getHandle: () => string, roleId: string) {
  const f = form();
  const back = () => groupPath(getHandle(), 'admin/roles');
  return {
    get role() {
      const role = roleId === 'new' ? undefined : groupDetail(did).data.roles.find((r) => r.roleId === roleId);
      return role ? roleRow(did, role) : undefined;
    },
    get found() {
      return roleId === 'new' || this.role !== undefined || groupDetail(did).status === 'loading';
    },
    get saving() {
      return f.saving;
    },
    get error() {
      return f.error;
    },
    onsave(draft: RoleDraft) {
      void f
        .run(() =>
          social.groups.saveRole(did, {
            ...(draft.roleId ? { roleId: draft.roleId } : {}),
            name: draft.name,
            description: draft.description,
            color: draft.color,
            emoji: draft.emoji,
            powers: draft.powers,
            canAssign: draft.canAssign,
          }),
        )
        .then((ok) => {
          if (ok) void goto(back());
        });
    },
    ondelete() {
      void act(async () => (await social.groups.deleteRole(did, roleId), true), 'Role deleted.').then((done) => {
        if (done) void goto(back());
      });
    },
  };
}

export function membersData(did: string) {
  const list = memberListData(did);
  return {
    list,
    get viewerDid() {
      return session.me?.did ?? '';
    },
    get now() {
      return clock.now;
    },
    onsetroles(memberDid: string, roles: string[]) {
      // `act` answers undefined for a failure, and these resolve to nothing on success: hence `true`.
      void act(() => social.groups.setMemberRoles(did, memberDid, roles).then(() => true), 'Roles updated.').then((done) => {
        if (done) list.amend(memberDid, roles);
      });
    },
    onremove(memberDid: string) {
      void act(() => social.groups.removeMember(did, memberDid).then(() => true), 'Removed from the group.').then((done) => {
        if (done) list.amend(memberDid, null);
      });
    },
  };
}

export function requestsData(did: string) {
  const requests = live(social.groups.joinRequests(did));
  let deciding = $state<string[]>([]);
  return {
    get requests() {
      return requests.current.data.map((r) => ({ member: userRow(r.member), message: r.message, createdAt: r.createdAt }));
    },
    get status() {
      return requests.current.status;
    },
    get deciding() {
      return deciding;
    },
    get now() {
      return clock.now;
    },
    ondecide(memberDid: string, approve: boolean) {
      deciding = [...deciding, memberDid];
      void act(() => social.groups.decideJoinRequest(did, memberDid, approve), approve ? 'Approved. They are a member now.' : 'Request declined.').then(() => {
        deciding = deciding.filter((d) => d !== memberDid);
      });
    },
    onretry: retry,
  };
}

export function invitesData(did: string) {
  const sent = live(social.groups.sentInvites(did));
  const state = $state({ results: [] as Awaited<ReturnType<typeof social.composer.searchMentions>> });
  let seq = 0;
  return {
    get invites(): GroupInviteRow[] {
      return sent.current.data.map((i) => ({ id: `${did}#${i.member.did}`, groupDid: did, memberDid: i.member.did, invitedBy: i.invitedBy.did, message: i.message, createdAt: i.createdAt, expiresAt: i.expiresAt }));
    },
    get people() {
      const map = new Map<string, UserRow>();
      for (const i of sent.current.data) {
        map.set(i.member.did, userRow(i.member));
        map.set(i.invitedBy.did, userRow(i.invitedBy));
      }
      return map;
    },
    get searchResults() {
      return state.results;
    },
    // The search leaves members out already; this only marks someone who joined since it ran.
    get memberDids() {
      return new Set(groupDetail(did).data.members.map((m) => m.did));
    },
    get now() {
      return clock.now;
    },
    onsearch(query: string) {
      const mine = ++seq;
      if (!query.trim()) {
        state.results = [];
        return;
      }
      // People in this community who are not members yet: invites are for people outside the group.
      social.groups.searchToInvite(did, query, 10).then(
        (users) => {
          if (mine === seq) state.results = users;
        },
        () => {},
      );
    },
    oninvite(memberDid: string) {
      void act(() => social.groups.invite(did, memberDid), 'Invite sent.');
    },
    oncancel(memberDid: string) {
      void act(() => social.groups.revokeInvite(did, memberDid), 'Invite canceled.');
    },
  };
}

export function moderationData(did: string) {
  const q = moderationQueue(did);
  const queue = live(q.queue);
  const then = (work: () => Promise<unknown>, done: string) => void act(work, done).then(() => q.refresh());
  return {
    get subjects() {
      return queue.current.data;
    },
    get status() {
      return queue.current.status;
    },
    get now() {
      return clock.now;
    },
    onhide: (subject: string, hidden: boolean) => then(() => (hidden ? social.moderation.hide(subject) : social.moderation.restore(subject)), hidden ? 'Hidden.' : 'Shown again.'),
    onresolve: (subject: string) => then(() => social.moderation.resolve(did, subject), 'Marked as resolved.'),
    onremovemember: (memberDid: string) => then(() => social.groups.removeMember(did, memberDid), 'Removed from the group.'),
    onretry: () => void q.refresh(),
  };
}

