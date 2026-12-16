/**
 * What a session made on a community's own domain may reach: that community's groups, and nothing
 * else of the person's (docs/custom-domains.md, "Sessions on a community's own domain"). The domain
 * is its owner's, who can point it at a server of their own and replay the cookie a browser sends
 * there, so the server decides this, from the request's community (`RequestCommunity.ownDomain`,
 * which the site sets from the host's verified domain row), never from anything the client says.
 *
 * Everything on such a request passes through here, and anything not named here is refused:
 *
 * - **Routes** (`OWN_DOMAIN_ROUTES`): each API route by method and path, allowed or refused. A
 *   route added later is refused on an own-domain session until it is named (a test fails until
 *   then). Every group an allowed request names (a path's `:did`, a query's or a JSON body's
 *   group, post, event, channel or share token, `REF_KEYS`) must be the community's.
 * - **Who counts as a member**: while an allowed request runs, a group outside the community is
 *   closed to it (`outsideLimit`, which `domain/access.ts` consults as it does for a suspended
 *   community). That only ever narrows: who may read what is still decided by membership.
 * - **Live views and calls** (`OWN_DOMAIN_VIEWS`, `OWN_DOMAIN_CALLS`), by name, with the rows of
 *   an allowed view kept to the community's groups (`withinRows`), on every run of the view.
 *
 * Chats, the chat key and its backup, groups added from other communities or other deployments
 * (`/remote`, `/api/federation`), and account-wide settings that would reach past this community
 * (location, push devices, profile files) stay at the community's address on the platform.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, MiddlewareHandler } from 'hono';
import { FEDERATION_NSID, parseSpaceUri, REMOTE_PREFIX } from '@dogpark/shared';
import { REALTIME_PATHS, type ClientReducerName, type ViewName } from '@dogpark/index';
import type { AppEnv, Deps, RequestCommunity } from '../context.ts';
import { ApiError } from '../errors.ts';

/** The limit a request runs under: inside this community's groups only. */
export interface OwnDomainLimit {
  communityId: string;
  /** Whether a group belongs to the community, read now (a group may join or leave it). */
  inside(groupDid: string): boolean;
}

const current = new AsyncLocalStorage<OwnDomainLimit>();

/** The limit of the request this code runs for, or null for any other (the platform, a dogpark.space address). */
export function currentLimit(): OwnDomainLimit | null {
  return current.getStore() ?? null;
}

/** Whether the running request is limited to a community this group is not in. Never true otherwise. */
export function outsideLimit(groupDid: string): boolean {
  const limit = current.getStore();
  return limit !== undefined && !limit.inside(groupDid);
}

/** The group a reference names: a group DID itself, or the authority of a space URI (a post, an event, a channel). */
export function groupOfRef(ref: string): string | null {
  if (ref.startsWith('did:')) return ref;
  return parseSpaceUri(ref)?.authority ?? null;
}

/** What a person reads when something is not here: where it is instead. */
export function elsewhereMessage(community: Pick<RequestCommunity, 'ownDomain'>): string {
  const at = community.ownDomain?.platformOrigin;
  return `That is not available at this address. Your chats, and groups from outside this community, are at ${at ?? 'this community’s Dog Park address'}.`;
}

// ----- Routes -----------------------------------------------------------------------------------

type Rule =
  /** Allowed; the groups it names must be the community's. */
  | 'allow'
  /** Refused: something outside the community, or account-wide. */
  | 'refuse'
  /** Allowed, then its JSON answer is changed before it leaves (what it may not show). */
  | { allow: true; answer?: (body: Record<string, unknown>, limit: OwnDomainLimit) => Record<string, unknown>; check?: (c: Context<AppEnv>, deps: Deps, limit: OwnDomainLimit) => Promise<boolean> | boolean };

/** Hides the person's last location: it is theirs everywhere, not this community's. */
const withoutLocation = (body: Record<string, unknown>) => ('location' in body ? { ...body, location: null } : body);

/** A file of the community's groups, or a public profile picture; never a chat's. */
const mediaInside = (c: Context<AppEnv>, deps: Deps, limit: OwnDomainLimit) => {
  const row = deps.index.getMedia(c.req.param('id') ?? pathParam(c, 2));
  if (!row) return true; // answered as not found by the route itself
  if (row.scopeKind === 'group') return limit.inside(row.scopeId);
  return row.scopeKind === 'profile';
};

/** The `n`th path segment, for checks that run before the route has parsed its params. */
function pathParam(c: Context<AppEnv>, n: number): string {
  return decodeURIComponent(c.req.path.split('/')[n] ?? '');
}

const xrpc = (nsid: string) => `/xrpc/${nsid}`;

/**
 * Every route of the composed app (`src/lib/server/social/compose.ts`), by `METHOD path` as Hono
 * lists it. A route missing from here is refused on an own-domain session, and
 * `src/lib/server/social/own-domain.test.ts` fails until it is named.
 */
export const OWN_DOMAIN_ROUTES: Readonly<Record<string, Rule>> = {
  // The person
  'GET /api/me': { allow: true, answer: withoutLocation },
  // A first visit may finish onboarding here, without sharing a location; later it changes nothing.
  'POST /api/me/onboarding': {
    allow: true,
    answer: withoutLocation,
    check: async (c, deps) => {
      const viewer = c.env?.identity?.did;
      if (viewer && deps.index.getUserPrivate(viewer)?.onboarded) return false;
      const body = await jsonOf(c);
      return body?.location === undefined || body.location === null;
    },
  },
  'PUT /api/me/location': 'refuse',
  'DELETE /api/me/location': 'refuse',
  'PUT /api/me/e2ee': 'refuse',
  'GET /api/me/e2ee/backup': 'refuse',
  'PUT /api/notify-settings': {
    allow: true,
    // A chat's settings are the chat's; a group's or an event's must be the community's (`REF_KEYS`).
    check: async (c) => (await jsonOf(c))?.scope !== 'chat',
  },
  'GET /api/users/search': 'allow',
  'GET /api/users/:did/profile': 'allow',

  // Groups: each request's group is checked against the community (`:did`, `groupDid`).
  'GET /api/groups/search': 'allow',
  'GET /api/groups/lookup': {
    allow: true,
    answer: (body, limit) => {
      const group = body.group as { did?: string } | null;
      return group?.did && !limit.inside(group.did) ? { ...body, group: null } : body;
    },
  },
  'GET /api/groups/check-address': 'allow',
  'POST /api/groups': 'allow',
  'GET /api/groups/:did/members': 'allow',
  'GET /api/groups/:did': 'allow',
  'PATCH /api/groups/:did': 'allow',
  'DELETE /api/groups/:did': 'allow',
  'POST /api/groups/:did/join': 'allow',
  'POST /api/groups/:did/leave': 'allow',
  'GET /api/groups/:did/join-requests': 'allow',
  'POST /api/groups/:did/join-requests/decide': 'allow',
  'POST /api/groups/:did/invites': 'allow',
  'DELETE /api/groups/:did/invites': 'allow',
  'POST /api/invites/respond': 'allow',
  'PUT /api/groups/:did/members/roles': 'allow',
  'DELETE /api/groups/:did/members': 'allow',
  'PUT /api/groups/:did/roles': 'allow',
  'DELETE /api/groups/:did/roles': 'allow',
  'GET /api/groups/:did/moderation/queue': 'allow',

  // The community: its own groups and settings; groups added from elsewhere stay elsewhere.
  'GET /api/community/groups': 'allow',
  'GET /api/community/deletions': 'allow',
  'GET /api/community/settings': 'allow',
  'PUT /api/community/settings': 'allow',
  'GET /api/community/added-groups': 'refuse',
  'POST /api/community/added-groups': 'refuse',
  'DELETE /api/community/added-groups': 'refuse',

  // Posts, comments, channels, events, moderation: by the group each names.
  'POST /api/posts': 'allow',
  'PATCH /api/posts': 'allow',
  'DELETE /api/posts': 'allow',
  'POST /api/posts/vote': 'allow',
  'POST /api/comments': 'allow',
  'PATCH /api/comments': 'allow',
  'DELETE /api/comments': 'allow',
  'POST /api/channels': 'allow',
  'PATCH /api/channels': 'allow',
  'DELETE /api/channels': 'allow',
  'POST /api/channels/messages': 'allow',
  'DELETE /api/channels/messages': 'allow',
  'POST /api/events': 'allow',
  'PATCH /api/events': 'allow',
  'DELETE /api/events': 'allow',
  'GET /api/events/share-link': 'allow',
  'GET /api/events/shared/:token': 'allow',
  'POST /api/events/rsvp': 'allow',
  'POST /api/events/rsvp/decide': 'allow',
  'POST /api/events/rsvp/remove': 'allow',
  'POST /api/events/checkin': 'allow',
  'POST /api/events/checkin/undo': 'allow',
  'POST /api/reports': 'allow',
  'POST /api/moderation/hide': 'allow',
  'POST /api/moderation/resolve': 'allow',

  // Files: the community's groups' (uploads to a profile are refused by the media service here).
  'POST /api/media': 'allow',
  'POST /api/media/encrypted': 'refuse',
  'GET /api/media/:id': { allow: true, check: (c, deps, limit) => mediaInside(c, deps, limit) },
  'DELETE /api/media/:id': 'refuse',
  'GET /media/:id': { allow: true, check: (c, deps, limit) => mediaInside(c, deps, limit) },
  'GET /media/:id/thumb': { allow: true, check: (c, deps, limit) => mediaInside(c, deps, limit) },

  // Push: a device registered here would be told of everything, chats included.
  'GET /api/push/config': 'allow',
  'POST /api/push/devices': 'refuse',
  'DELETE /api/push/devices': 'refuse',

  // Link previews and map tiles carry nothing of the person's.
  'GET /api/embed': 'allow',
  'GET /api/embed/image': 'allow',
  'GET /map/tiles/:z/:x/:file': 'allow',

  // The live hub: its views and calls are checked by name below.
  [`GET ${REALTIME_PATHS.stream}`]: 'allow',
  [`POST ${REALTIME_PATHS.subscriptions}`]: 'allow',
  [`POST ${REALTIME_PATHS.call}`]: 'allow',

  // Other deployments' groups, and what this app does there for its members.
  'GET /api/federation/groups': 'refuse',
  'GET /api/federation/lookup': 'refuse',
  'GET /api/federation/directory': 'refuse',
  'POST /api/federation/groups': 'refuse',
  'DELETE /api/federation/groups': 'refuse',
  [`ALL ${REMOTE_PREFIX}/*`]: 'refuse',

  // Servers calling servers: the group host's, and another deployment's. None acts as the cookie's person.
  'POST /xrpc/com.atproto.space.confirmRegistration': 'allow',
  'POST /xrpc/com.atproto.space.notifySpaceUpdate': 'allow',
  [`GET ${xrpc(FEDERATION_NSID.describe)}`]: 'allow',
  [`GET ${xrpc(FEDERATION_NSID.listCommunities)}`]: 'allow',
  [`GET ${xrpc(FEDERATION_NSID.getCommunity)}`]: 'allow',
  [`GET ${xrpc(FEDERATION_NSID.getGroup)}`]: 'allow',
  // Another deployment asks the platform's own host for these, never a community's domain.
  [`POST ${xrpc(FEDERATION_NSID.createSession)}`]: 'refuse',
  [`POST ${xrpc(FEDERATION_NSID.deleteSession)}`]: 'refuse',
  [`POST ${xrpc(FEDERATION_NSID.completeWrite)}`]: 'refuse',
};

interface Pattern {
  key: string;
  method: string;
  segments: string[];
  wildcard: boolean;
  params: number;
}

const PATTERNS: Pattern[] = Object.keys(OWN_DOMAIN_ROUTES).map((key) => {
  const [method, path] = key.split(' ') as [string, string];
  const wildcard = path.endsWith('/*');
  const segments = (wildcard ? path.slice(0, -2) : path).split('/');
  return { key, method, segments, wildcard, params: segments.filter((s) => s.startsWith(':')).length + (wildcard ? 100 : 0) };
});

/** The table's entry for a request, the most specific one when several match (`/api/groups/search` over `/:did`). */
export function routeKeyOf(method: string, path: string): string | null {
  const wanted = path.split('/');
  let best: Pattern | null = null;
  for (const p of PATTERNS) {
    if (p.method !== 'ALL' && p.method !== method && !(p.method === 'GET' && method === 'HEAD')) continue;
    if (p.wildcard ? wanted.length <= p.segments.length : wanted.length !== p.segments.length) continue;
    if (!p.segments.every((s, i) => s.startsWith(':') ? wanted[i] !== '' : s === wanted[i])) continue;
    if (!best || p.params < best.params) best = p;
  }
  return best?.key ?? null;
}

/** Keys of a query or JSON body whose value names a group, or something in one (`groupOfRef`). */
const REF_KEYS = ['groupDid', 'uri', 'postUri', 'eventUri', 'commentUri', 'channelId', 'subjectUri', 'scopeId', 'target'] as const;

const JSON_PEEK_MAX = 256 * 1024;

/** The request's JSON body, read from a copy so the route still reads its own; null for none or not JSON. */
async function jsonOf(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  const cached = (c as unknown as { ownDomainBody?: Record<string, unknown> | null }).ownDomainBody;
  if (cached !== undefined) return cached;
  let out: Record<string, unknown> | null = null;
  const type = c.req.header('content-type') ?? '';
  const length = Number(c.req.header('content-length') ?? '0');
  if (type.toLowerCase().includes('application/json') && c.req.raw.body && !(length > JSON_PEEK_MAX)) {
    try {
      const text = await c.req.raw.clone().text();
      const value: unknown = text.length <= JSON_PEEK_MAX && text.trim() ? JSON.parse(text) : null;
      if (value && typeof value === 'object' && !Array.isArray(value)) out = value as Record<string, unknown>;
    } catch {
      out = null; // the route answers a body it cannot read itself
    }
  }
  (c as unknown as { ownDomainBody?: Record<string, unknown> | null }).ownDomainBody = out;
  return out;
}

/** Every group a request names, by its path, its query and its JSON body. A share token names its event's group. */
async function groupsNamed(c: Context<AppEnv>, deps: Deps, key: string): Promise<string[]> {
  const out: string[] = [];
  const add = (value: unknown) => {
    if (typeof value !== 'string' || value.length > 2048) return;
    const group = groupOfRef(value);
    if (group) out.push(group);
  };
  // `:did` in a group route's path is the group.
  if (/\/:did(\/|$)/.test(key) && key.includes('/api/groups/')) add(pathParam(c, 3));
  const query = new URL(c.req.url).searchParams;
  for (const k of REF_KEYS) for (const v of query.getAll(k)) add(v);
  const body = await jsonOf(c);
  if (body) for (const k of REF_KEYS) add(body[k]);
  const tokens = [...query.getAll('shareToken'), ...(typeof body?.shareToken === 'string' ? [body.shareToken] : [])];
  if (key === 'GET /api/events/shared/:token') tokens.push(pathParam(c, 4));
  for (const token of tokens) {
    const event = token && token.length <= 128 ? deps.index.getEventByShareToken(token) : undefined;
    if (event) out.push(event.groupDid);
  }
  return out;
}

/**
 * The one check every request to the API passes (`createApp`): on an own-domain request, refuses
 * any route not allowed by name or naming a group outside the community, and runs the rest with
 * the community's limit in force. Anything else goes through untouched.
 */
export function ownDomainGate(deps: Deps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const community = c.env?.community;
    if (!community?.ownDomain) return next();
    const refuse = () => {
      throw new ApiError('Forbidden', elsewhereMessage(community));
    };
    const key = routeKeyOf(c.req.method, c.req.path);
    const rule = key ? OWN_DOMAIN_ROUTES[key] : undefined;
    if (!key || rule === undefined || rule === 'refuse') return refuse();
    const limit: OwnDomainLimit = {
      communityId: community.id,
      inside: (groupDid) => deps.communities.communityOf(groupDid)?.id === community.id,
    };
    if (typeof rule === 'object' && rule.check && !(await rule.check(c, deps, limit))) return refuse();
    for (const group of await groupsNamed(c, deps, key)) if (!limit.inside(group)) return refuse();
    await current.run(limit, () => next());
    if (typeof rule === 'object' && rule.answer && c.res.headers.get('content-type')?.includes('application/json') && c.res.ok) {
      const body = (await c.res.clone().json()) as Record<string, unknown>;
      const headers = new Headers(c.res.headers);
      headers.delete('content-length');
      c.res = new Response(JSON.stringify(rule.answer(body, limit)), { status: c.res.status, headers });
    }
  };
}

// ----- Live views and calls ---------------------------------------------------------------------

type RowRule =
  /** Not here at all. */
  | 'refuse'
  /** Rows kept to the community's groups, by the group each row names. */
  | 'rows'
  /** The first argument names the group; rows kept as for `rows` too. */
  | 'arg';

/** Each live view on an own-domain stream. A view missing here does not compile. */
export const OWN_DOMAIN_VIEWS: { readonly [V in ViewName]: RowRule } = {
  my_profile: 'rows',
  my_memberships: 'rows',
  my_groups: 'rows',
  my_invites: 'rows',
  my_join_requests: 'rows',
  group_by_did: 'arg',
  group_roles: 'arg',
  group_members: 'arg',
  group_join_requests: 'arg',
  group_invites: 'arg',
  home_posts: 'rows',
  group_posts: 'arg',
  post_by_uri: 'arg',
  post_comments: 'arg',
  my_poll_votes: 'rows',
  my_channels: 'rows',
  channel_messages: 'arg',
  my_channel_reads: 'rows',
  my_events: 'rows',
  event_rsvps: 'arg',
  my_rsvps: 'rows',
  my_tickets: 'rows',
  my_notifications: 'rows',
  my_notify_settings: 'rows',
  my_chats: 'refuse',
  my_chat_members: 'refuse',
  my_chat_keys: 'refuse',
  chat_messages: 'refuse',
};

/** Why an own-domain stream may not watch this view with these arguments, or null. */
export function viewRefusal(view: string, args: readonly unknown[], inside: (groupDid: string) => boolean): string | null {
  const rule = (OWN_DOMAIN_VIEWS as Record<string, RowRule | undefined>)[view];
  if (rule === undefined || rule === 'refuse') return 'That is not shown at this address.';
  if (rule === 'arg') {
    const group = typeof args[0] === 'string' ? groupOfRef(args[0]) : null;
    if (!group || !inside(group)) return 'That is not shown at this address.';
  }
  return null;
}

/** Views whose rows are groups (`GroupRow`), named by `did`; in every other row `did` is a person. */
const GROUP_ROW_VIEWS: ReadonlySet<ViewName> = new Set<ViewName>(['my_groups', 'group_by_did']);

/** The group a row of a live view is about, or null when it is about none (a chat's, the person's own). */
function groupOfRow(view: ViewName, row: Record<string, unknown>): string | null {
  if (GROUP_ROW_VIEWS.has(view)) return typeof row.did === 'string' && row.did ? row.did : null;
  if (typeof row.groupDid === 'string') return row.groupDid || null;
  for (const k of ['eventUri', 'channelId', 'postUri'] as const) if (typeof row[k] === 'string') return groupOfRef(row[k]);
  // A notification setting names its group or event in `target`, a chat by its ID.
  if (typeof row.scope === 'string' && typeof row.target === 'string') return row.scope === 'chat' ? null : groupOfRef(row.target);
  return null;
}

/**
 * The rows of a view an own-domain stream may have: those of the community's groups. The person's
 * own settings row keeps only whether they finished onboarding: their key backup and their
 * location are theirs everywhere.
 */
export function withinRows(view: ViewName, rows: readonly unknown[], inside: (groupDid: string) => boolean): unknown[] {
  if (OWN_DOMAIN_VIEWS[view] === 'refuse') return [];
  if (view === 'my_profile') return rows.map((r) => ({ ...(r as object), keyBackup: '', location: '' }));
  return rows.filter((r) => {
    const group = groupOfRow(view, r as Record<string, unknown>);
    return group !== null && inside(group);
  });
}

/** Each client call on an own-domain session: allowed, by the group it names, or refused. */
export const OWN_DOMAIN_CALLS: { readonly [R in ClientReducerName]: 'own' | 'channel' | 'refuse' } = {
  // Marks only the community's notifications read (`within`).
  mark_notifications_read: 'own',
  mark_channel_read: 'channel',
  create_chat: 'refuse',
  send_chat_message: 'refuse',
  delete_chat_message: 'refuse',
  add_chat_members: 'refuse',
  remove_chat_member: 'refuse',
  leave_chat: 'refuse',
  rekey_chat: 'refuse',
  rename_chat: 'refuse',
  set_chat_member_role: 'refuse',
  mark_chat_read: 'refuse',
  set_chat_muted: 'refuse',
};

/** Why an own-domain session may not make this call, or null. */
export function callRefusal(reducer: string, args: unknown, inside: (groupDid: string) => boolean): string | null {
  const rule = (OWN_DOMAIN_CALLS as Record<string, string | undefined>)[reducer];
  if (rule === 'own') return null;
  if (rule === 'channel') {
    const channelId = (args as { channelId?: unknown } | null)?.channelId;
    const group = typeof channelId === 'string' ? groupOfRef(channelId) : null;
    if (group && inside(group)) return null;
  }
  return 'That is not available at this address.';
}
