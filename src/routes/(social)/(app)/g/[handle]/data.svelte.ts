// Data seam shared by every page under /g/[handle]: the group, the viewer's standing in it, and join actions.
import type { GroupNotifySettings } from '@dogpark/shared';
import { act } from '#lib/social/data/act.ts';
import { social, live } from '#lib/social/data/client.ts';
import { groupDetail, groupViewFor, resolveGroup } from '#lib/social/data/groups.svelte.ts';
import { notifySettingsOf, saveNotifySettings } from '#lib/social/data/notify.svelte.ts';
import type { GroupView } from '#lib/social/types.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';

export type GroupPage =
  | { state: 'loading' }
  | { state: 'notFound' }
  | { state: 'error'; message: string }
  | { state: 'ready'; did: string; view: GroupView };

/** The group a page is about, by the handle (or DID) in its URL. Reactive. */
export function groupPage(handle: string): GroupPage {
  const resolved = resolveGroup(handle);
  if (resolved.status === 'resolving') return { state: 'loading' };
  if (resolved.status === 'notFound') return { state: 'notFound' };
  if (resolved.status === 'error') return { state: 'error', message: resolved.message };
  const detail = groupDetail(resolved.did);
  const view = groupViewFor(resolved.did);
  if (view) return { state: 'ready', did: resolved.did, view };
  if (detail.status === 'loading') return { state: 'loading' };
  if (detail.status === 'error') return { state: 'error', message: detail.error ?? 'This group could not be loaded.' };
  return { state: 'notFound' };
}

export function groupFrameData(getDid: () => string) {
  const invites = live(social.groups.invites);
  let busy = $state(false);
  const run = async (work: () => Promise<unknown>, done?: string) => {
    busy = true;
    await act(work, done);
    busy = false;
  };
  return {
    get invitedBy() {
      const invite = invites.current.data.find((i) => i.groupDid === getDid());
      return invite ? invite.invitedBy.displayName : undefined;
    },
    get busy() {
      return busy;
    },
    onjoin: (message: string) =>
      run(async () => {
        const status = await social.groups.join(getDid(), message);
        toasts.show(status === 'admitted' ? 'You joined the group.' : 'Request sent. An admin will look at it.', 'success');
      }),
    oncancelrequest: () => run(() => social.groups.leave(getDid()), 'Request cancelled.'),
    onrespondinvite: (accept: boolean) => run(() => social.groups.respondToInvite(getDid(), accept), accept ? 'You joined the group.' : 'Invite declined.'),
    onleave: () => run(() => social.groups.leave(getDid()), 'You left the group.'),
    get notifySettings() {
      return notifySettingsOf('group', getDid());
    },
    onnotifychange: (change: Partial<GroupNotifySettings>) => saveNotifySettings('group', getDid(), change),
  };
}
