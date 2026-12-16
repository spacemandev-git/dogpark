// Data seam shared by every page under /g/[handle]: the group, the viewer's standing in it, and join actions.
// A group added from another deployment is read from its home, through that home's client.
import { FEDERATION_ERRORS, type GroupNotifySettings, type RemoteGroup } from '@dogpark/shared';
import type { SessionState, ConnectionStatus } from '@dogpark/client';
import { act } from '#lib/social/data/act.ts';
import { live } from '#lib/social/data/client.ts';
import { groupDetail, groupViewFor, resolveGroup } from '#lib/social/data/groups.svelte.ts';
import { clientFor, clientsMade, perClient, remoteClient, remoteGroups } from '#lib/social/data/remote.svelte.ts';
import { notifySettingsOf, saveNotifySettings } from '#lib/social/data/notify.svelte.ts';
import type { GroupView } from '#lib/social/types.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';

export type GroupPage =
  | { state: 'loading' }
  | { state: 'notFound' }
  | { state: 'error'; message: string }
  /** A group elsewhere whose home did not answer. */
  | { state: 'unreachable'; group: RemoteGroup }
  /** A group elsewhere whose home's terms changed since the person agreed. */
  | { state: 'terms'; group: RemoteGroup }
  /**
   * `remote` is the group's entry when it lives elsewhere. Its `view` then has no powers: running a
   * group is done in its own app, and `managesThere` says whether the person may.
   */
  | { state: 'ready'; did: string; view: GroupView; remote: RemoteGroup | null; managesThere: boolean };

/** The group a page is about, by the handle (or DID) in its URL. Reactive. */
export function groupPage(handle: string): GroupPage {
  const resolved = resolveGroup(handle);
  if (resolved.status === 'resolving') return { state: 'loading' };
  if (resolved.status === 'notFound') return { state: 'notFound' };
  if (resolved.status === 'error') return { state: 'error', message: resolved.message };
  const remote = remoteGroups.byDid(resolved.did);
  if (remote) {
    const standing = homeStanding(remote);
    if (standing) return standing;
  }
  const detail = groupDetail(resolved.did);
  const view = groupViewFor(resolved.did);
  if (view) {
    if (!remote) return { state: 'ready', did: resolved.did, view, remote: null, managesThere: false };
    return { state: 'ready', did: resolved.did, view: { ...view, powers: [] }, remote, managesThere: view.powers.length > 0 };
  }
  if (remote && detail.status === 'loading' && homeConnection(remote) === 'disconnected') return { state: 'unreachable', group: remote };
  if (detail.status === 'loading') return { state: 'loading' };
  if (detail.status === 'error') return { state: 'error', message: detail.error ?? 'This group could not be loaded.' };
  return { state: 'notFound' };
}

const sessionOf = (home: string) => {
  const client = remoteClient(home);
  return perClient(client, 'session', () => live(client.session.session));
};

function homeConnection(group: RemoteGroup): ConnectionStatus {
  void clientsMade();
  const client = remoteClient(group.home);
  return perClient(client, 'connection', () => live(client.connection)).current;
}

/** Where the person stands with a group's home, when that keeps its page from showing; null when it does not. */
function homeStanding(group: RemoteGroup): GroupPage | null {
  void clientsMade();
  const s: SessionState = sessionOf(group.home).current;
  if (s.status === 'unknown') return { state: 'loading' };
  if (s.status === 'unavailable') return s.code === FEDERATION_ERRORS.terms ? { state: 'terms', group } : { state: 'unreachable', group };
  // The app's own session was told and shows why (the layout's consent screen, or signing in again).
  if (s.status === 'blocked') return { state: 'error', message: s.message };
  if (s.status === 'signedOut') return { state: 'loading' };
  return null;
}

/** Asks a group's home again, after it could not be reached or its terms were agreed to. */
export function retryHome(home: string): Promise<void> {
  return remoteClient(home).init();
}

export function groupFrameData(getDid: () => string) {
  // The client follows the group, which a layout keeps while its handle changes.
  const client = () => clientFor(getDid());
  const invitesOf = () => {
    const c = client();
    return perClient(c, 'invites', () => live(c.groups.invites));
  };
  let busy = $state(false);
  const run = async (work: () => Promise<unknown>, done?: string) => {
    busy = true;
    await act(work, done);
    busy = false;
  };
  return {
    get invitedBy() {
      const invite = invitesOf().current.data.find((i) => i.groupDid === getDid());
      return invite ? invite.invitedBy.displayName : undefined;
    },
    get busy() {
      return busy;
    },
    onjoin: (message: string) =>
      run(async () => {
        const status = await client().groups.join(getDid(), message);
        toasts.show(status === 'admitted' ? 'You joined the group.' : 'Request sent. An admin will look at it.', 'success');
      }),
    oncancelrequest: () => run(() => client().groups.leave(getDid()), 'Request canceled.'),
    onrespondinvite: (accept: boolean) => run(() => client().groups.respondToInvite(getDid(), accept), accept ? 'You joined the group.' : 'Invite declined.'),
    onleave: () => run(() => client().groups.leave(getDid()), 'You left the group.'),
    get notifySettings() {
      return notifySettingsOf('group', getDid(), client());
    },
    onnotifychange: (change: Partial<GroupNotifySettings>) => saveNotifySettings('group', getDid(), change, client()),
  };
}
