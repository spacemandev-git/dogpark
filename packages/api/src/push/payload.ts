/**
 * What a push says. Built from the notification row plus names from the index; the paths mirror
 * the social UI's `paths.ts` (in the webapp's `src/lib/social/`) and must change with it. A chat push names the
 * sender and nothing else (not even that, when the recipient's chat setting says so): the message
 * itself is end-to-end encrypted and never leaves the device that can read it.
 */

import { NSID, parseRecordUri, parseSpaceUri } from '@dogpark/shared';
import type { NotificationRow, ServiceIndex } from '@dogpark/index';
import type { PushMessage } from './transports.ts';

const BODY_MAX = 180;
const NAME_MAX = 60;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const groupPath = (handle: string, section = '') => `/g/${encodeURIComponent(handle)}${section ? `/${section}` : ''}`;

export const chatPath = (chatId: string) => `/chats/${encodeURIComponent(chatId)}`;

/** How a person is named in a push: display name, else handle, else "Someone". */
export function personName(index: ServiceIndex, did: string): string {
  const user = did ? index.getUser(did) : undefined;
  if (user?.displayName) return clip(user.displayName, NAME_MAX);
  if (user?.handle) return clip(`@${user.handle}`, NAME_MAX);
  return 'Someone';
}

/** The path of a post, comment or channel message, looking up the post a comment belongs to. */
async function contentPath(index: ServiceIndex, handle: string, uri: string): Promise<string> {
  const ref = parseRecordUri(uri);
  if (!ref) return groupPath(handle);
  if (ref.collection === NSID.message) return `${groupPath(handle)}/channels/${encodeURIComponent(ref.skey)}`;
  let postUri = uri;
  if (ref.collection === NSID.comment) {
    const comment = await index.getComment(uri).catch(() => undefined);
    if (!comment) return groupPath(handle);
    postUri = comment.postUri;
  }
  const post = parseRecordUri(postUri);
  if (!post) return groupPath(handle);
  return `${groupPath(handle)}/posts/${encodeURIComponent(post.repo)}/${encodeURIComponent(post.rkey)}`;
}

function eventPath(handle: string, uri: string): string {
  const ref = parseRecordUri(uri);
  return ref ? `${groupPath(handle)}/events/${encodeURIComponent(ref.rkey)}` : groupPath(handle, 'events');
}

/** The push for a notification, or null for kinds that are pushed another way (chat messages). */
export async function notificationMessage(index: ServiceIndex, row: NotificationRow): Promise<PushMessage | null> {
  if (row.kind === 'chatMessage') return null;
  const actor = personName(index, row.actorDid);
  const group = row.groupDid ? index.getGroup(row.groupDid) : undefined;
  const groupName = group?.name ? clip(group.name, NAME_MAX) : 'a group';
  const handle = group?.handle || row.groupDid;
  const preview = clip(row.preview, BODY_MAX);
  const tag = `n:${row.kind}:${row.subjectUri || row.groupDid}`;
  const base = { tag };
  const inGroup = group ? groupPath(handle) : '/notifications';

  switch (row.kind) {
    case 'mention':
      return { ...base, title: `${actor} mentioned you`, body: preview || `In ${groupName}`, url: group ? await contentPath(index, handle, row.subjectUri) : '/notifications' };
    case 'comment':
      return { ...base, title: `${actor} commented on your post`, body: preview || `In ${groupName}`, url: group ? await contentPath(index, handle, row.subjectUri) : '/notifications' };
    case 'reply':
      return { ...base, title: `${actor} replied to your comment`, body: preview || `In ${groupName}`, url: group ? await contentPath(index, handle, row.subjectUri) : '/notifications' };
    case 'joinRequest':
      return { ...base, title: `${actor} asked to join ${groupName}`, body: preview || 'Open the group to review the request.', url: group ? groupPath(handle, 'admin/requests') : '/notifications' };
    case 'joinApproved':
      return { ...base, title: `You're in ${groupName}`, body: 'Your request to join was approved.', url: inGroup };
    case 'invite':
      return { ...base, title: `${actor} invited you to ${groupName}`, body: preview || 'Open the invite to join or decline.', url: inGroup };
    case 'roleChanged':
      return { ...base, title: `Your role in ${groupName} changed`, body: preview, url: inGroup };
    case 'eventCreated':
      return { ...base, title: `New event in ${groupName}`, body: preview, url: group ? eventPath(handle, row.subjectUri) : '/notifications' };
    case 'post':
      return { ...base, title: `${actor} posted in ${groupName}`, body: preview, url: group ? await contentPath(index, handle, row.subjectUri) : '/notifications' };
    case 'eventUpdated':
      return { ...base, title: `An event in ${groupName} changed`, body: preview, url: group ? eventPath(handle, row.subjectUri) : '/notifications' };
    case 'eventCancelled':
      return { ...base, title: `Cancelled: an event in ${groupName}`, body: preview, url: group ? eventPath(handle, row.subjectUri) : '/notifications' };
    case 'eventRsvp':
      return { ...base, title: `${actor} replied to your event`, body: preview, url: group ? eventPath(handle, row.subjectUri) : '/notifications' };
    case 'eventRsvpDecision':
      return { ...base, title: `Update on your RSVP in ${groupName}`, body: preview, url: group ? eventPath(handle, row.subjectUri) : '/notifications' };
    case 'eventReminder':
      return { ...base, title: `Coming up in ${groupName}`, body: preview, url: group ? eventPath(handle, row.subjectUri) : '/notifications' };
    case 'groupDeleted':
      // The group is gone, so its name and the community's reason come in the preview.
      return { ...base, title: 'A group you were in was deleted', body: preview, url: '/notifications' };
    case 'accountRequest':
      // Answered on the platform's site, which a push cannot open: the notification there links to it.
      return { ...base, title: `Someone asked for an account in ${groupName}`, body: preview, url: '/notifications' };
    case 'chatAdded':
      // The chat's title is encrypted, so the push cannot name it.
      return { ...base, title: `${actor} added you to a chat`, body: '', url: row.subjectUri && !parseSpaceUri(row.subjectUri) ? chatPath(row.subjectUri) : '/chats' };
    default:
      return { ...base, title: 'New notification', body: preview, url: '/notifications' };
  }
}

/**
 * The push for one or more new chat messages. Never any content: only who sent them, and with no
 * `senders` (the recipient turned `showSender` off) not even that.
 */
export function chatMessage(chatId: string, senders: readonly string[], count: number): PushMessage {
  const [first] = senders;
  const from = !first ? '' : senders.length > 1 ? ` from ${first} and others` : ` from ${first}`;
  return {
    title: count > 1 ? `${count} new messages${from}` : `New message${from}`,
    body: '',
    url: chatPath(chatId),
    tag: `chat:${chatId}`,
  };
}
