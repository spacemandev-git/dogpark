/**
 * Groups as the web app addresses them. Pages are at `/g/<handle>`, but the social client works by DID, so
 * a handle is resolved from the person's own groups and invites, else by asking the server for the
 * group's preview, which takes a handle and finds unlisted public groups too. Groups the person added
 * from other deployments are looked for after their own, before the server is asked. A DID also works in
 * place of a handle. One live group detail is kept per DID and shared by every
 * page that shows the group.
 */

import { isApiError, type GroupDetail, type Loadable } from '@dogpark/client';
import type { RoleRow } from '@dogpark/index';
import { messageOf } from '../errors.ts';
import { flairsFor } from '../rows.ts';
import type { GroupView } from '../types.ts';
import { groupViewOf, roleRow } from './adapt.ts';
import { social, live } from './client.ts';
import { clientFor, remoteGroups } from './remote.svelte.ts';

const mine = live(social.groups.mine);
const invites = live(social.groups.invites);

export type Resolution = { status: 'resolving' } | { status: 'found'; did: string } | { status: 'notFound' } | { status: 'error'; message: string };

// Answers from the server by handle. Module-level state, so the page that asks (from inside a `$derived`)
// re-renders when the answer arrives; state created inside the reading derived would not be tracked.
const searched = $state<Record<string, Resolution>>({});
// Handles a lookup has been started for; plain, because it is written while a page renders.
const asked = new Set<string>();

function fromKnown(handle: string): string | null {
  const h = handle.toLowerCase();
  return mine.current.data.find((g) => g.group.handle.toLowerCase() === h)?.group.did ?? invites.current.data.find((i) => i.group?.handle.toLowerCase() === h)?.groupDid ?? null;
}

/** Records a handle the app just learned (a group it created), before the index reports it. */
export function rememberGroup(handle: string, did: string): void {
  searched[handle] = { status: 'found', did };
  asked.add(handle);
}

/**
 * Marks a group being deleted as gone, so the page still open on it does not ask the server for it
 * (and get a 404) between the group leaving the person's lists and the app navigating away. The
 * returned function undoes it, for a delete that failed.
 */
export function forgetGroup(handle: string): () => void {
  const before = searched[handle];
  const wasAsked = asked.has(handle);
  searched[handle] = { status: 'notFound' };
  asked.add(handle);
  return () => {
    if (before) searched[handle] = before;
    else delete searched[handle];
    if (!wasAsked) asked.delete(handle);
  };
}

/** The DID behind a `/g/<handle>` segment. Reactive: read it in a template or `$derived`. */
export function resolveGroup(handle: string): Resolution {
  if (handle.startsWith('did:')) return { status: 'found', did: handle };
  const known = fromKnown(handle);
  if (known) return { status: 'found', did: known };
  // Wait for the person's own groups before asking the server about a group they are likely in.
  if (mine.current.status === 'loading') return { status: 'resolving' };
  if (remoteGroups.status === 'loading') return { status: 'resolving' };
  const remote = remoteGroups.byHandle(handle);
  if (remote) return { status: 'found', did: remote.did };
  const answer = searched[handle];
  if (answer) return answer;
  if (!asked.has(handle)) {
    asked.add(handle);
    social.groups.preview(handle).then(
      (preview) => {
        searched[handle] = { status: 'found', did: preview.group.did };
      },
      (error: unknown) => {
        // A group that does not exist, or that the person may not see, is "not found"; anything
        // else is shown with a Retry button, which reloads the page and asks again.
        searched[handle] = isApiError(error, 'NotFound') || isApiError(error, 'Forbidden') ? { status: 'notFound' } : { status: 'error', message: messageOf(error) };
      },
    );
  }
  return { status: 'resolving' };
}

const details = new Map<string, { client: unknown; entry: { readonly current: Loadable<GroupDetail> } }>();
// Bumped once after a detail store is created. A store made while a `$derived` runs is not tracked
// by that derived, so the bump makes it run again and pick the store up.
const created = $state({ n: 0 });

/** The live detail of one group: its row, roles, members and the viewer's standing. */
export function groupDetail(did: string): Loadable<GroupDetail> {
  void created.n;
  const client = clientFor(did);
  let kept = details.get(did);
  // A group's home client is made anew after it was dropped, and its stores with it.
  if (!kept || kept.client !== client) {
    kept = { client, entry: live(client.groups.group(did)) };
    details.set(did, kept);
    queueMicrotask(() => created.n++);
  }
  return kept.entry.current;
}

/** The web's view of a group, or null while it loads or when it is not visible. */
export function groupViewFor(did: string): GroupView | null {
  const detail = groupDetail(did).data;
  return detail.group ? groupViewOf({ ...detail, group: detail.group }) : null;
}

/**
 * The flairs to show next to a member's name in one group. The live member list is only its head
 * (docs/scale.md), but holders of any role but the default sort first, so this misses someone's
 * flair only when more people hold roles than the head has rows.
 */
export function flairsIn(did: string): (memberDid: string) => RoleRow[] {
  const detail = groupDetail(did).data;
  const roles = detail.roles.map((r) => roleRow(did, r));
  const byMember = new Map(detail.members.map((m) => [m.did, m.roles.map((r) => r.roleId)]));
  return (memberDid) => flairsFor(byMember.get(memberDid) ?? [], roles);
}

/** The handle to put in a link to a group, falling back to its DID (which `/g/` also accepts). */
export function handleOf(did: string): string {
  return mine.current.data.find((g) => g.group.did === did)?.group.handle ?? remoteGroups.byDid(did)?.handle ?? did;
}
