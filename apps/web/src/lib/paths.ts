/** URL builders for the app's routes, so links are written one way everywhere. */

import { parseRecordUri, parseSpaceUri } from '@dogpark/shared';

export const groupPath = (handle: string, section = '') => `/g/${encodeURIComponent(handle)}${section ? `/${section}` : ''}`;

export function postPath(groupHandle: string, postUri: string): string {
  const ref = parseRecordUri(postUri);
  if (!ref) return groupPath(groupHandle);
  return `${groupPath(groupHandle)}/posts/${encodeURIComponent(ref.repo)}/${encodeURIComponent(ref.rkey)}`;
}

export function channelPath(groupHandle: string, channelId: string): string {
  const ref = parseSpaceUri(channelId);
  return ref ? `${groupPath(groupHandle)}/channels/${encodeURIComponent(ref.skey)}` : groupPath(groupHandle, 'channels');
}

export function eventPath(groupHandle: string, eventUri: string, section = ''): string {
  const ref = parseRecordUri(eventUri);
  if (!ref) return groupPath(groupHandle, 'events');
  return `${groupPath(groupHandle)}/events/${encodeURIComponent(ref.rkey)}${section ? `/${section}` : ''}`;
}

export const chatPath = (chatId: string, section = '') => `/chats/${encodeURIComponent(chatId)}${section ? `/${section}` : ''}`;

/** A person's profile, named by handle so the link reads well; the API also takes a DID. */
export const profilePath = (handle: string) => `/u/${encodeURIComponent(handle)}`;
