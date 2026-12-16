/**
 * Groups of other deployments that this person added here: the list, finding and adding them, and
 * one social client per home they live on. A home's API is this app's own API under
 * `/remote/<home host>`, so the same client code serves it; the client is made the first time one
 * of its groups is opened and dropped when none has been on screen for a while, since each holds a
 * live stream. Pages of a group find the right client with `clientFor(did)` (data modules) or
 * `groupHome()` (components, from the context `GroupGate` sets).
 */

import { getContext, setContext } from 'svelte';
import { ApiClientError, createSocialClient, encodeQuery, isApiError, type ClientErrorCode, type SocialClient } from '@dogpark/client';
import { connectRealtime } from '@dogpark/index';
import {
  API_ERROR_CODES,
  FEDERATION_ERRORS,
  REMOTE_PREFIX,
  type AddRemoteGroupRequest,
  type ApiErrorCode,
  type RemoteCommunity,
  type RemoteDirectoryResponse,
  type RemoteGroup,
  type RemoteGroupsResponse,
  type RemoteLookup,
} from '@dogpark/shared';
import { messageOf } from '../errors.ts';
import { setProfileHomeReader } from '../paths.ts';
import { live, platform, social } from './client.ts';

type Status = 'idle' | 'loading' | 'ready' | 'error';

// ----- Calls to this app's own federation routes --------------------------------------------------

/** These routes are the app's, beside the social API, so they are called here rather than through its typed client. */
async function call<T>(method: string, path: string, init: { query?: Record<string, unknown>; body?: unknown } = {}): Promise<T> {
  const qs = encodeQuery(init.query);
  let response: Response;
  try {
    response = await fetch(qs ? `${path}?${qs}` : path, {
      method,
      credentials: 'same-origin',
      headers: { accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new ApiClientError('NetworkError', 'Could not reach the server. Check your connection.', 0);
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return body as T;
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const raw = typeof record.error === 'string' ? record.error : '';
  const code: ClientErrorCode =
    raw === FEDERATION_ERRORS.terms ? FEDERATION_ERRORS.terms : (API_ERROR_CODES as readonly string[]).includes(raw) ? (raw as ApiErrorCode) : response.status === 404 ? 'NotFound' : 'InternalError';
  const message = typeof record.message === 'string' && record.message.trim() ? record.message.slice(0, 500) : 'That did not work. Please try again.';
  // The app's own session decides these, as for any other route.
  if (response.status === 401) void social.session.refreshMe().catch(() => {});
  if (code === 'SocialConsentNeeded') social.session.block('consent', message);
  throw new ApiClientError(code, message, response.status);
}

// ----- The person's remote groups -----------------------------------------------------------------

const added = $state<{ status: Status; groups: RemoteGroup[]; error: string }>({ status: 'idle', groups: [], error: '' });

export async function loadRemoteGroups(): Promise<void> {
  if (added.status !== 'ready') added.status = 'loading';
  try {
    added.groups = (await call<RemoteGroupsResponse>('GET', '/api/federation/groups')).groups;
    added.status = 'ready';
  } catch (error) {
    // An app that does not serve these routes (turned off) simply has none.
    if (isApiError(error, 'NotFound')) {
      added.groups = [];
      added.status = 'ready';
      return;
    }
    added.error = messageOf(error);
    added.status = 'error';
  }
}

/** The remote groups, loaded the first time anything reads them. Reactive. */
export const remoteGroups = {
  get status(): Status {
    if (added.status === 'idle') queueMicrotask(() => void (added.status === 'idle' && loadRemoteGroups()));
    return added.status === 'idle' ? 'loading' : added.status;
  },
  get groups(): readonly RemoteGroup[] {
    void this.status;
    return added.groups;
  },
  get error() {
    return added.error;
  },
  byDid(did: string): RemoteGroup | null {
    return added.groups.find((g) => g.did === did) ?? null;
  },
  byHandle(handle: string): RemoteGroup | null {
    const h = handle.toLowerCase();
    return added.groups.find((g) => g.handle.toLowerCase() === h) ?? null;
  },
};

export function remoteDirectory(): Promise<RemoteCommunity[]> {
  return call<RemoteDirectoryResponse>('GET', '/api/federation/directory').then((r) => r.communities);
}

/** A community's address, a link to a group, or a group's handle. */
export function lookupRemote(q: string): Promise<RemoteLookup> {
  return call<RemoteLookup>('GET', '/api/federation/lookup', { query: { q } });
}

export async function addRemoteGroup(request: AddRemoteGroupRequest): Promise<void> {
  await call<unknown>('POST', '/api/federation/groups', { body: request });
  await loadRemoteGroups();
}

/** Takes a group off this app's lists. The person stays whatever they were there. */
export async function removeRemoteGroup(did: string): Promise<void> {
  await call<unknown>('DELETE', '/api/federation/groups', { query: { did } });
  added.groups = added.groups.filter((g) => g.did !== did);
}

/** What a group's line says about where it lives: "On oniondao.dev", or "Bonfire, on dogpark.space". */
export function whereItLives(group: Pick<RemoteGroup, 'home' | 'community'>): string {
  return group.community ? `${group.community.name}, on ${group.home}` : `On ${group.home}`;
}

/** The group's page in its own app, for what is done there (settings, roles, requests, moderation). */
export function manageUrl(group: RemoteGroup): string {
  return `https://${group.community?.host ?? group.home}/g/${encodeURIComponent(group.handle)}`;
}

// ----- One client per home ------------------------------------------------------------------------

/** How long a home's client and its live stream are kept once none of its groups is on screen. */
const IDLE_MS = 2 * 60_000;

interface Held {
  client: SocialClient;
  refs: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const homes = new Map<string, Held>();
// Bumped after a client is made: one made while a `$derived` runs is not tracked by it, so the bump
// makes that derived run again and read the new client's stores.
const made = $state({ n: 0 });

/** Read it in a `$derived` that may make a client. */
export function clientsMade(): number {
  return made.n;
}

function dropLater(home: string, held: Held): void {
  clearTimeout(held.timer);
  held.timer = setTimeout(() => {
    if (held.refs > 0 || homes.get(home) !== held) return;
    homes.delete(home);
    held.client.dispose();
  }, IDLE_MS);
}

function heldFor(home: string): Held {
  let held = homes.get(home);
  if (!held) {
    const prefix = `${REMOTE_PREFIX}/${home}`;
    const client = createSocialClient({
      platform,
      apiBaseUrl: `${location.origin}${prefix}`,
      connectRealtime,
      elsewhere: {
        prefix,
        onUnauthorized: () => void social.session.refreshMe().catch(() => {}),
        onBlocked: (reason, message) => social.session.block(reason, message),
      },
    });
    held = { client, refs: 0, timer: undefined };
    homes.set(home, held);
    void client.init();
    dropLater(home, held);
    queueMicrotask(() => made.n++);
  }
  return held;
}

/** The client of a home, made if needed. */
export function remoteClient(home: string): SocialClient {
  return heldFor(home).client;
}

/** Keeps a home's client while a page of it is on screen. Answers the release. */
export function holdHome(home: string): () => void {
  const held = heldFor(home);
  held.refs++;
  clearTimeout(held.timer);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.refs--;
    if (held.refs <= 0) dropLater(home, held);
  };
}

/**
 * Unread notifications of one group elsewhere, while its home's client is held (the Groups screen
 * holds every home's while it is open). Zero for a home not on screen: its feed and notifications
 * are not merged into this app's, so this mark is where they show.
 */
export function remoteUnread(group: RemoteGroup): number {
  void clientsMade();
  const held = homes.get(group.home);
  if (!held) return 0;
  const client = held.client;
  const list = perClient(client, 'notifications', () => live(client.notifications.list));
  return list.current.data.items.filter((n) => !n.read && n.groupDid === group.did).length;
}

/**
 * An image of a home shown before any of its groups is added. Only the home's own pictures, and only
 * through this app, so the browser asks nobody else; anything else is not shown.
 */
export function imageThroughApp(url: string, home: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.host !== home || !/^\/(?:avatars|media)\/[^/]+(?:\/thumb)?$/.test(u.pathname)) return '';
    return `${REMOTE_PREFIX}/${home}${u.pathname}${u.search}`;
  } catch {
    return '';
  }
}

/** The client a group's pages use: its home's for a group added from elsewhere, this app's otherwise. */
export function clientFor(groupDid: string): SocialClient {
  const remote = remoteGroups.byDid(groupDid);
  return remote ? remoteClient(remote.home) : social;
}

// Nothing of a person's may outlive their sign-out.
social.session.onSignOut(() => {
  for (const [home, held] of homes) {
    clearTimeout(held.timer);
    held.client.dispose();
    homes.delete(home);
  }
  added.groups = [];
  added.status = 'idle';
});

/** One store per client, kept for as long as the client is: a new client after a drop gets its own. */
const perClientCache = new WeakMap<SocialClient, Map<string, unknown>>();
export function perClient<T>(client: SocialClient, key: string, make: () => T): T {
  let map = perClientCache.get(client);
  if (!map) perClientCache.set(client, (map = new Map()));
  if (!map.has(key)) map.set(key, make());
  return map.get(key) as T;
}

// ----- The group on screen ------------------------------------------------------------------------

export interface GroupHome {
  /** The group's entry when it lives elsewhere, else null. */
  readonly remote: RemoteGroup | null;
  readonly client: SocialClient;
}

const KEY = Symbol('group-home');

/** Called by `GroupGate`: everything inside a group page asks `groupHome()` for its client. */
export function setGroupHome(home: GroupHome): void {
  setContext(KEY, home);
}

/** The group page's home, or this app's when there is no group page around. */
export function groupHome(): GroupHome {
  return getContext<GroupHome | undefined>(KEY) ?? { remote: null, client: social };
}

/**
 * The home whose people the links on screen lead to. Profile links are built in many places from a
 * handle alone, so the group page on screen says, here, that they stay within its home.
 */
let profileHome: { home: string | null; token: object } = { home: null, token: {} };

export function setProfileHome(home: string | null): () => void {
  const token = {};
  profileHome = { home, token };
  return () => {
    if (profileHome.token === token) profileHome = { home: null, token: {} };
  };
}

export function currentProfileHome(): string | null {
  return profileHome.home;
}
setProfileHomeReader(currentProfileHome);
