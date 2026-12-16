/**
 * Groups across deployments: what one server running this software says to another. The protocol,
 * and why it is built this way, is docs/federation.md; this file is its names, shapes and lists,
 * shared by the home's side, the member's app and the browser so that they cannot drift.
 *
 * Two words are used everywhere: a group's **home** is the deployment that hosts it, and the
 * **app** is the deployment a member uses. The member's browser talks to the app only.
 */

import type { JoinPolicy, Visibility } from './constants.ts';

/** Goes up only for a change an older server could not live with. */
export const FEDERATION_VERSION = 1;

export const FEDERATION_NSID = {
  describe: 'space.dogpark.federation.describe',
  listCommunities: 'space.dogpark.federation.listCommunities',
  getCommunity: 'space.dogpark.federation.getCommunity',
  getGroup: 'space.dogpark.federation.getGroup',
  createSession: 'space.dogpark.federation.createSession',
  deleteSession: 'space.dogpark.federation.deleteSession',
  completeWrite: 'space.dogpark.federation.completeWrite',
} as const;

/** Where a home answers a member's requests: the app's own paths, under this prefix. */
export const FEDERATION_PREFIX = '/federation';
/** Where an app serves another deployment to its own members: `/remote/<home host>/api/…`. */
export const REMOTE_PREFIX = '/remote';

// ----- What anyone may ask a deployment ----------------------------------------------------------

export interface FederationTerms {
  /** Changes when everyone must accept again. Compared as a whole, never parsed. */
  version: string;
  url: string;
  privacyUrl: string;
}

/** `describe`, on any host of a deployment. */
export interface FederationService {
  version: number;
  /** `did:web:<host>`. Everything else is asked at `https://<that host>`. */
  service: string;
  name: string;
  /** Null when the deployment asks nobody to accept anything. */
  terms: FederationTerms | null;
  /** The community the asked host belongs to, as its address. Null on the deployment's own host. */
  community: string | null;
}

export interface FederationCommunity {
  /** Its address, such as `bonfire.dogpark.space`. */
  host: string;
  name: string;
  description: string;
  /** Absolute https URL, or empty. */
  iconUrl: string;
  /** `#rrggbb`. */
  accent: string;
  /** Its home group: joining it is joining the community. Null where communities are not groups. */
  homeGroupDid: string | null;
  memberCount: number | null;
}

export interface FederationGroup {
  did: string;
  handle: string;
  name: string;
  description: string;
  /** Absolute https URL, or empty. */
  avatarUrl: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  /** Null for a group its home does not list. */
  memberCount: number | null;
  /** The address of the community it belongs to, or null. */
  community: string | null;
}

export interface ListCommunitiesResponse {
  communities: FederationCommunity[];
  cursor: string | null;
}

export interface GetCommunityResponse {
  community: FederationCommunity;
  /** Its listed groups, the home group first. */
  groups: FederationGroup[];
}

// ----- A member's session at a home --------------------------------------------------------------

/** `createSession`. The caller is named by the service-auth token, never by the body. */
export interface CreateFederationSessionRequest {
  version: number;
  /** The member's app, `did:web:<host>`. Their word, shown as such; nothing is decided by it. */
  app: string;
  /** Random, 16 to 64 of `A-Za-z0-9_-`, kept for one sign-in: it keeps a live stream's identity across tokens. */
  client: string;
  displayName: string;
  /** Absolute https URL, or empty. */
  avatarUrl: string;
  /** The version of the home's terms the member accepted, when it has any. */
  terms: string | null;
}

export interface CreateFederationSessionResponse {
  token: string;
  /** ISO 8601. */
  expiresAt: string;
  did: string;
  handle: string;
}

// ----- Writes only the member's own account server can make --------------------------------------

/**
 * What a home may ask a member's app to do, in answer to a request the member made. The home sends
 * the arguments of its own gateway call without `actor`: the app acts only as the member it signed in.
 */
export const MEMBER_WRITES = [
  'putRecord',
  'deleteRecord',
  'requestJoin',
  'cancelJoinRequest',
  'leaveGroup',
  'respondToInvite',
  'submitReport',
] as const;
export type MemberWriteMethod = (typeof MEMBER_WRITES)[number];

/** The status of an answer that hands a write back. No route of the API uses it otherwise. */
export const WRITE_WANTED_STATUS = 202;

export interface WriteWanted {
  write: { id: string; method: MemberWriteMethod; input: Record<string, unknown> };
}

/** `completeWrite`: how it went. The answer is what the original request would have got, or another `WriteWanted`. */
export type CompleteWriteRequest =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string; message: string };

/** Writes one request may lead to. More is a home that is up to something. */
export const WRITES_PER_REQUEST = 3;

// ----- What a member may do at a home ------------------------------------------------------------

/**
 * The API routes a member of another deployment may use at a group's home, each with the writes it
 * may hand back. Held by both sides: a home refuses anything else, and an app neither forwards
 * anything else nor performs any other write. What runs a group (roles, admitting, moderation,
 * channels, events, settings) is left out on purpose: that is done in the group's own app.
 */
export const FEDERATED_ROUTES = {
  'GET /api/me': [],
  'PUT /api/me/location': [],
  'DELETE /api/me/location': [],
  'GET /api/users/search': [],
  'GET /api/users/:did/profile': [],
  'PUT /api/notify-settings': [],
  'GET /api/groups/:did': [],
  'GET /api/groups/:did/members': [],
  'POST /api/groups/:did/join': ['requestJoin'],
  'POST /api/groups/:did/leave': ['leaveGroup', 'cancelJoinRequest'],
  'POST /api/invites/respond': ['respondToInvite'],
  'POST /api/posts': ['putRecord'],
  'PATCH /api/posts': ['putRecord'],
  'DELETE /api/posts': ['deleteRecord'],
  'POST /api/posts/vote': [],
  'POST /api/comments': ['putRecord'],
  'PATCH /api/comments': ['putRecord'],
  'DELETE /api/comments': ['deleteRecord'],
  'POST /api/channels/messages': ['putRecord'],
  'DELETE /api/channels/messages': ['deleteRecord'],
  'GET /api/events/share-link': [],
  'POST /api/events/rsvp': [],
  'POST /api/reports': ['submitReport'],
  'POST /api/media': [],
  'GET /api/media/:id': [],
  'GET /api/embed': [],
  'GET /api/embed/image': [],
  'GET /api/realtime/stream': [],
  'POST /api/realtime/subscriptions': [],
  'POST /api/realtime/call': [],
  'GET /media/:id': [],
  'GET /media/:id/thumb': [],
  'GET /avatars/:id': [],
} as const satisfies Record<string, readonly MemberWriteMethod[]>;
export type FederatedRoute = keyof typeof FEDERATED_ROUTES;

/**
 * Live views (`Views` in `@dogpark/index`) a member of another deployment may watch. Encrypted chats
 * are left out: they belong to a person's own deployment.
 */
export const FEDERATED_VIEWS: ReadonlySet<string> = new Set([
  'my_profile',
  'my_memberships',
  'my_groups',
  'my_invites',
  'my_join_requests',
  'group_by_did',
  'group_roles',
  'group_members',
  'home_posts',
  'group_posts',
  'post_by_uri',
  'post_comments',
  'my_poll_votes',
  'my_channels',
  'channel_messages',
  'my_channel_reads',
  'my_events',
  'event_rsvps',
  'my_rsvps',
  'my_tickets',
  'my_notifications',
  'my_notify_settings',
]);

/** The live calls they may make. */
export const FEDERATED_CALLS: ReadonlySet<string> = new Set(['mark_notifications_read', 'mark_channel_read']);

export interface MatchedRoute {
  route: FederatedRoute;
  /** Decoded path parameters. */
  params: Record<string, string>;
}

const ROUTES = (Object.keys(FEDERATED_ROUTES) as FederatedRoute[]).map((route) => {
  const [method = '', path = ''] = route.split(' ');
  return { route, method, parts: path.split('/') };
});

/** The federated route `method` and `pathname` name, or null when a member of another deployment may not use it. */
export function matchFederatedRoute(method: string, pathname: string): MatchedRoute | null {
  const asked = pathname.split('/');
  const wanted = method === 'HEAD' ? 'GET' : method;
  next: for (const { route, method: m, parts } of ROUTES) {
    if (m !== wanted || parts.length !== asked.length) continue;
    const params: Record<string, string> = {};
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part.startsWith(':')) {
        if (part !== asked[i]) continue next;
        continue;
      }
      let value: string;
      try {
        value = decodeURIComponent(asked[i]!);
      } catch {
        return null;
      }
      // A parameter is one segment, also once decoded: nothing may climb out of its route.
      if (!value || value === '.' || value === '..' || /[/\\\u0000]/.test(value)) return null;
      params[part.slice(1)] = value;
    }
    return { route, params };
  }
  return null;
}

// ----- Names of deployments ----------------------------------------------------------------------

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOCAL_HOST_RE = /^(?:[a-z0-9-]+\.)*(?:localhost|test|internal)(?::\d{1,5})?$/;

/** A deployment's host, lowercased, or null. `local` also takes the names and ports of a development network. */
export function deploymentHost(value: string, local = false): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (local && LOCAL_HOST_RE.test(host)) return host;
  return HOST_RE.test(host) && !LOCAL_HOST_RE.test(host) ? host : null;
}

/** `dogpark.space` as `did:web:dogpark.space`; a port is written `%3A<port>`. */
export function serviceDidOf(host: string): string {
  return `did:web:${host.replace(':', '%3A')}`;
}

/** The host a deployment's DID names, or null for any DID that is not a bare `did:web`. */
export function hostOfService(did: string, local = false): string | null {
  if (!did.startsWith('did:web:')) return null;
  const rest = did.slice('did:web:'.length);
  if (rest.includes(':')) return null;
  return deploymentHost(rest.replace(/%3A/i, ':'), local);
}

// ----- Between a browser and its own app ---------------------------------------------------------

/** A group of another deployment that this person added here. */
export interface RemoteGroup {
  /** The home's host, for `/remote/<home>/…`. */
  home: string;
  /** What the home calls itself. */
  homeName: string;
  did: string;
  handle: string;
  name: string;
  /** A path on this app (`/remote/<home>/…`) or empty, so the browser asks nobody else. */
  avatarUrl: string;
  /** The community it belongs to there. */
  community: { host: string; name: string } | null;
  addedAt: number;
}

/** A community of another deployment, as this app lists it. */
export interface RemoteCommunity extends FederationCommunity {
  home: string;
  homeName: string;
}

/** `GET /api/federation/directory`: the communities of the deployments this app is set up to list. */
export interface RemoteDirectoryResponse {
  communities: RemoteCommunity[];
}

/** `GET /api/federation/groups`: what this person added to the app they are using. */
export interface RemoteGroupsResponse {
  groups: RemoteGroup[];
}

/** `POST /api/federation/groups`. Adding a group joins nothing: it puts the group in the person's lists. */
export interface AddRemoteGroupRequest {
  home: string;
  did: string;
  /** The version of the home's terms the person just agreed to, when the lookup gave any. */
  terms: string | null;
}

/** `DELETE /api/federation/groups?did=`: takes the group off this person's lists here; it leaves nothing there. */
export interface RemoveRemoteGroupQuery {
  did: string;
}

/** `GET /api/federation/lookup?q=`: `q` is a community's address, a link to a group, or a group's handle. */
export interface RemoteLookup {
  home: string;
  homeName: string;
  /** The home's terms, when this person has not accepted the version now in force. */
  terms: FederationTerms | null;
  community: FederationCommunity | null;
  groups: FederationGroup[];
}

/** Error codes of federation beyond the API's own: the home's terms changed, or it could not be reached. */
export const FEDERATION_ERRORS = { terms: 'TermsRequired', home: 'UpstreamFailure' } as const;

/** Remote groups one person may keep in one app, and the homes they may be spread over. */
export const REMOTE_GROUPS_MAX = 200;
export const REMOTE_HOMES_MAX = 20;
