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

/** Unlocking chats on this device, then back to the chat it was asked from (or the chat list). */
export const unlockPath = (from = '') => `/chats/unlock${from ? `?from=${encodeURIComponent(from)}` : ''}`;

/**
 * Where unlocking goes afterwards: the chat named by `from` when it is one (a path built by
 * `chatPath`, nothing else, so the link cannot send anyone elsewhere), otherwise the chat list.
 */
export function afterUnlockPath(from: string | null): string {
  return from && /^\/chats\/[^/?#\\]+$/.test(from) && from !== '/chats/unlock' && from !== '/chats/new' ? from : '/chats';
}

/**
 * A person's profile, named by handle so the link reads well; the API also takes a DID. On the page
 * of a group elsewhere, its people are looked up at that group's home (`?home=`), which knows them.
 */
export const profilePath = (handle: string, home: string | null = profileHome()) => `/u/${encodeURIComponent(handle)}${home ? `?home=${encodeURIComponent(home)}` : ''}`;

let profileHome: () => string | null = () => null;
/** Set once by the app's data layer, so this file stays free of it (the server imports it too). */
export function setProfileHomeReader(read: () => string | null): void {
  profileHome = read;
}

/** The app's front page for members (the feed). `/` on a community's host leads here. */
export const HOME_PATH = '/home';

/** The community's public front page, for visitors who are not signed in. */
export const WELCOME_PATH = '/welcome';

/** The site's sign-in page, coming back to `returnTo` (a path on this site) afterwards. */
export const loginPath = (returnTo: string) => `/login?returnTo=${encodeURIComponent(returnTo)}`;

/**
 * Social pages anyone may open signed out: the community's front page, an event's share link (the
 * link is the permission) and, in development, the fixture gallery. Pure, so the server layout and
 * the client gate share it.
 */
export function isPublicSocialPath(path: string): boolean {
  return path === WELCOME_PATH || path.startsWith('/e/') || path.startsWith('/events/shared/') || path === '/dev/gallery' || path.startsWith('/dev/gallery/');
}
