// Data for notifications, including where each kind of notification links to.
import type { NotificationView } from '@dogpark/client';
import { NSID, parseRecordUri, spaceUri } from '@dogpark/shared';
import type { NotificationRow, UserRow } from '@dogpark/index';
import { currentCommunity } from '#lib/social/community.svelte.ts';
import { act } from '#lib/social/data/act.ts';
import { userRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { handleOf } from '#lib/social/data/groups.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { channelPath, chatPath, eventPath, groupPath, postPath } from '#lib/social/paths.ts';
import type { LoadStatus } from '#lib/social/types.ts';

const mine = live(social.groups.mine);
const invites = live(social.groups.invites);

/**
 * Where a notification opens. Group pages accept a DID in place of a handle, so a group the app
 * does not know the handle of still opens. A comment's notification names the comment, and
 * carries the post it is under in `postUri`.
 */
export function hrefOf(n: Pick<NotificationRow, 'kind' | 'groupDid' | 'subjectUri'> & { postUri?: string }, handle = handleOf(n.groupDid)): string {
  switch (n.kind) {
    case 'chatMessage':
    case 'chatAdded':
      return chatPath(n.subjectUri);
    case 'joinRequest':
      return groupPath(handle, 'admin/requests');
    case 'accountRequest': {
      // Answered on the platform's site, by whoever runs that community.
      const origin = currentCommunity()?.platformOrigin;
      return origin ? `${origin}/manage/${encodeURIComponent(n.subjectUri)}#requests` : '/notifications';
    }
    case 'joinApproved':
    case 'invite':
    case 'roleChanged':
      return groupPath(handle);
    case 'post':
      return postPath(handle, n.subjectUri);
    case 'eventCreated':
    case 'eventReminder':
    case 'eventRsvpDecision':
    case 'eventUpdated':
    case 'eventCancelled':
      return eventPath(handle, n.subjectUri);
    case 'eventRsvp':
      // The host wants to see who is coming.
      return eventPath(handle, n.subjectUri, 'manage');
    default: {
      const ref = parseRecordUri(n.subjectUri);
      if (!ref) return n.groupDid ? groupPath(handle) : '/notifications';
      if (ref.collection === NSID.post) return postPath(handle, n.subjectUri);
      if (ref.collection === NSID.comment && n.postUri) return postPath(handle, n.postUri);
      if (ref.collection === NSID.message) return channelPath(handle, spaceUri({ authority: ref.authority, type: ref.type, skey: ref.skey }));
      return groupPath(handle);
    }
  }
}

function row(n: NotificationView): NotificationRow {
  return { id: n.id, recipientDid: '', kind: n.kind, actorDid: n.actor?.did ?? '', groupDid: n.groupDid, subjectUri: n.subjectUri, preview: n.preview, createdAt: n.createdAt, readAt: n.read ? 1 : 0, postUri: n.postUri };
}

export function notificationsData() {
  const list = live(social.notifications.list);
  return {
    get notifications() {
      return list.current.data.items.map(row);
    },
    get status(): LoadStatus {
      return list.current.status;
    },
    get people() {
      const map = new Map<string, UserRow>();
      for (const n of list.current.data.items) if (n.actor) map.set(n.actor.did, userRow(n.actor));
      return map;
    },
    groupName(did: string) {
      return mine.current.data.find((g) => g.group.did === did)?.group.name ?? invites.current.data.find((i) => i.groupDid === did)?.group?.name ?? 'a group';
    },
    hrefOf: (n: NotificationRow) => hrefOf(n),
    get hasMore() {
      return list.current.data.hasMore;
    },
    get loadingMore() {
      return list.current.loadingMore;
    },
    get now() {
      return clock.now;
    },
    onmarkallread() {
      void act(() => social.notifications.markRead());
    },
    onloadmore: () => social.notifications.loadMore(),
    onretry: retry,
  };
}
