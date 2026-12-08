/**
 * Parses the URLs that open the app (sign-in callbacks, shared event links, debug links) and the
 * payloads of notification taps into one `AppTarget` the navigator understands. Pure: no NativeScript.
 */

import { NSID, isDid, parseSpaceUri, recordUri, spaceUri, type NotificationKind } from '@dogpark/shared';

export const APP_SCHEME = 'dogpark';
export const WEB_HOST = 'dogpark.space';

export type AppTarget =
  | { screen: 'auth'; code: string }
  | { screen: 'sharedEvent'; token: string }
  | { screen: 'post'; uri: string }
  | { screen: 'channel'; id: string }
  | { screen: 'chat'; id: string }
  | { screen: 'event'; uri: string }
  | { screen: 'group'; did: string }
  | { screen: 'joinRequests'; groupDid: string }
  | { screen: 'invites' }
  | { screen: 'notifications' }
  /** Debug builds only: jump to a named screen, used for screenshots and manual testing. */
  | { screen: 'dev'; path: string[]; query: Record<string, string> };

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;
const CODE_RE = /^[A-Za-z0-9._~-]{8,512}$/;
// A group chat's ID is a UUID; a direct message's is derived from its two people (`dmChatId`).
const CHAT_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|dm-[0-9a-f]{40})$/i;

function splitUrl(url: string): { scheme: string; host: string; path: string[]; query: Record<string, string> } | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(url.trim());
  if (!match) return null;
  const query: Record<string, string> = {};
  for (const pair of (match[4] ?? '').split('&')) {
    if (!pair) continue;
    const [k, v = ''] = pair.split('=');
    try {
      query[decodeURIComponent(k!)] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      // A malformed escape: ignore that one parameter.
    }
  }
  return {
    scheme: match[1]!.toLowerCase(),
    host: match[2]!.toLowerCase(),
    path: match[3]!.split('/').filter(Boolean),
    query,
  };
}

/**
 * `dogpark://auth?code=…`, `dogpark://e/<token>` and `https://dogpark.space/e/<token>`.
 * Returns null for anything else, so a stray link never navigates.
 */
export function parseAppUrl(url: string, allowDev = false): AppTarget | null {
  const parts = splitUrl(url);
  if (!parts) return null;
  if (parts.scheme === APP_SCHEME) {
    if (parts.host === 'auth') {
      const code = parts.query.code ?? '';
      return CODE_RE.test(code) ? { screen: 'auth', code } : null;
    }
    if (parts.host === 'e' && parts.path.length === 1 && TOKEN_RE.test(parts.path[0]!)) {
      return { screen: 'sharedEvent', token: parts.path[0]! };
    }
    if (parts.host === 'dev' && allowDev) return { screen: 'dev', path: parts.path, query: parts.query };
    return null;
  }
  if (parts.scheme === 'https' && (parts.host === WEB_HOST || parts.host === `www.${WEB_HOST}`)) {
    if (parts.path[0] === 'e' && parts.path.length === 2 && TOKEN_RE.test(parts.path[1]!)) {
      return { screen: 'sharedEvent', token: parts.path[1]! };
    }
  }
  return null;
}

/**
 * What a push notification carries in its data payload (strings only, as FCM delivers them). The
 * API sends `url`, a website path (`apps/api/src/push/payload.ts`); the other fields are what the
 * in-app notification list has.
 */
export interface PushData {
  url?: string;
  kind?: string;
  subjectUri?: string;
  groupDid?: string;
  /** For comment and reply notifications: the post the comment belongs to. */
  postUri?: string;
}

/** Where tapping a notification (in the list or as a push) takes the person. */
export function targetForNotification(data: PushData): AppTarget {
  const kind = data.kind as NotificationKind | undefined;
  const subject = data.subjectUri ?? '';
  const groupDid = isDid(data.groupDid) ? data.groupDid : null;
  switch (kind) {
    case 'chatMessage':
    case 'chatAdded':
      return CHAT_ID_RE.test(subject) ? { screen: 'chat', id: subject } : { screen: 'notifications' };
    case 'joinRequest':
      return groupDid ? { screen: 'joinRequests', groupDid } : { screen: 'notifications' };
    case 'invite':
      return { screen: 'invites' };
    case 'joinApproved':
    case 'roleChanged':
      return groupDid ? { screen: 'group', did: groupDid } : { screen: 'notifications' };
    default:
      break;
  }
  const ref = parseSpaceUri(subject);
  if (ref && 'rkey' in ref) {
    if (ref.collection === NSID.post) return { screen: 'post', uri: subject };
    if (ref.collection === NSID.comment) {
      const post = data.postUri && parseSpaceUri(data.postUri);
      if (post && 'rkey' in post && post.collection === NSID.post) return { screen: 'post', uri: data.postUri! };
    }
    if (ref.collection === NSID.event) return { screen: 'event', uri: subject };
    if (ref.collection === NSID.message) {
      return { screen: 'channel', id: `at:space/${ref.authority}/${ref.type}/${ref.skey}` };
    }
  } else if (ref && ref.type === NSID.channelSpace) {
    return { screen: 'channel', id: subject };
  }
  return groupDid ? { screen: 'group', did: groupDid } : { screen: 'notifications' };
}

/**
 * Where a push's website path leads. Group paths name the group by handle, so those come back as a
 * handle and a function that builds the target once the handle is resolved to the group's DID.
 */
export type PushPath = { target: AppTarget } | { groupHandle: string; target: (groupDid: string) => AppTarget };

const RKEY_RE = /^[A-Za-z0-9._~:-]{1,512}$/;

function segment(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** Parses `/g/<handle>/…`, `/chats/<id>`, `/chats` and `/notifications`. Anything else goes to the notifications tab. */
export function parsePushPath(url: string): PushPath {
  const fallback: PushPath = { target: { screen: 'notifications' } };
  const path = url.replace(/^https?:\/\/[^/]+/i, '').split(/[?#]/)[0]!.split('/').filter(Boolean).map(segment);
  if (path.some((p) => p === null)) return fallback;
  const [head, handle, section, a, b] = path as string[];
  if (head === 'chats') return handle && CHAT_ID_RE.test(handle) ? { target: { screen: 'chat', id: handle } } : fallback;
  if (head !== 'g' || !handle) return fallback;
  if (!section) return { groupHandle: handle, target: (did) => ({ screen: 'group', did }) };
  if (section === 'posts' && a && b && isDid(a) && RKEY_RE.test(b)) {
    return { groupHandle: handle, target: (did) => ({ screen: 'post', uri: recordUri({ authority: did, type: NSID.boardSpace, skey: 'self', repo: a, collection: NSID.post, rkey: b }) }) };
  }
  if (section === 'channels' && a && RKEY_RE.test(a)) {
    return { groupHandle: handle, target: (did) => ({ screen: 'channel', id: spaceUri({ authority: did, type: NSID.channelSpace, skey: a }) }) };
  }
  if (section === 'events' && a && RKEY_RE.test(a)) {
    return { groupHandle: handle, target: (did) => ({ screen: 'event', uri: recordUri({ authority: did, type: NSID.eventsSpace, skey: 'self', repo: did, collection: NSID.event, rkey: a }) }) };
  }
  if (section === 'admin' && a === 'requests') return { groupHandle: handle, target: (groupDid) => ({ screen: 'joinRequests', groupDid }) };
  return { groupHandle: handle, target: (did) => ({ screen: 'group', did }) };
}
