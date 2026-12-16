/**
 * Small in-memory stand-ins for the index, secrets, config and auth middleware, used by the media,
 * push and embed tests. Only what those parts call is implemented; anything else throws, so a test
 * that strays outside it fails loudly instead of passing by accident.
 */

import { createFakeCommunities } from '../testing/fake-communities.ts';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  ChatMemberRow,
  ChatMessageRow,
  EventRow,
  GroupRow,
  MediaRow,
  MembershipRow,
  NotificationRow,
  PushDeviceRow,
  RsvpRow,
  ServiceIndex,
  UserRow,
} from '@dogpark/index';
import { Hono } from 'hono';
import { loadConfig, type Config } from '../config.ts';
import type { AppEnv, AuthMiddleware, Deps, Logger, Secrets } from '../context.ts';
import { ApiError } from '../errors.ts';

export interface FakeIndex extends ServiceIndex {
  users: Map<string, UserRow>;
  groups: Map<string, GroupRow>;
  members: Map<string, MembershipRow>;
  chatMembers: Map<string, ChatMemberRow>;
  media: Map<string, MediaRow>;
  devices: Map<string, PushDeviceRow>;
  events: Map<string, EventRow>;
  rsvps: Map<string, RsvpRow>;
  /** Notification settings JSON by `notifySettingId`. */
  notifySettings: Map<string, string>;
  addUser(did: string, displayName?: string): void;
  addGroup(did: string, name: string, visibility: 'public' | 'private'): void;
  addMember(groupDid: string, memberDid: string): void;
  addChatMember(chatId: string, memberDid: string, muted?: boolean): void;
  emitNotification(row: NotificationRow): void;
  emitChatMessage(row: ChatMessageRow): void;
}

export function fakeIndex(): FakeIndex {
  const users = new Map<string, UserRow>();
  const groups = new Map<string, GroupRow>();
  const members = new Map<string, MembershipRow>();
  const chatMembers = new Map<string, ChatMemberRow>();
  const media = new Map<string, MediaRow>();
  const devices = new Map<string, PushDeviceRow>();
  const events = new Map<string, EventRow>();
  const rsvps = new Map<string, RsvpRow>();
  const notifySettings = new Map<string, string>();
  const notificationListeners = new Set<(row: NotificationRow) => void>();
  const chatListeners = new Set<(row: ChatMessageRow) => void>();

  const impl: Partial<FakeIndex> = {
    users,
    groups,
    members,
    chatMembers,
    media,
    devices,
    events,
    rsvps,
    notifySettings,
    getNotifySetting: (did, scope, target) => {
      const id = `${did}#${scope}#${target}`;
      const settings = notifySettings.get(id);
      return settings ? { id, did, scope, target, settings, updatedAt: 0 } : undefined;
    },
    listEvents: (groupDid) => [...events.values()].filter((e) => e.groupDid === groupDid),
    getEventByShareToken: (token) => [...events.values()].find((e) => e.shareToken !== '' && e.shareToken === token),
    getRsvp: (eventUri, did) => rsvps.get(`${eventUri}#${did}`),
    addUser(did, displayName = '') {
      users.set(did, { did, handle: `${did.slice(-6)}.test`, displayName, avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 0, updatedAt: 0 });
    },
    addGroup(did, name, visibility) {
      groups.set(did, {
        did, handle: '', name, description: '', avatarUrl: '', bannerUrl: '', visibility, joinPolicy: 'open', listed: true,
        area: '', createGroups: '', memberCount: 0, postSeq: 0, createdAt: 0, updatedAt: 0,
      });
    },
    addMember(groupDid, memberDid) {
      members.set(`${groupDid}#${memberDid}`, { id: `${groupDid}#${memberDid}`, groupDid, memberDid, roles: '[]', joinedAt: 0, confirmed: true });
    },
    addChatMember(chatId, memberDid, muted = false) {
      chatMembers.set(`${chatId}#${memberDid}`, {
        id: `${chatId}#${memberDid}`, chatId, memberDid, role: 'member', addedBy: '', joinedAt: 0, joinedSeq: 0, lastReadSeq: 0, muted,
      });
    },
    emitNotification: (row) => notificationListeners.forEach((l) => l(row)),
    emitChatMessage: (row) => chatListeners.forEach((l) => l(row)),

    getUser: (did) => users.get(did),
    getGroup: (did) => groups.get(did),
    getMembership: (g, m) => members.get(`${g}#${m}`),
    getChatMember: (c, m) => chatMembers.get(`${c}#${m}`),
    listChatMembers: (c) => [...chatMembers.values()].filter((m) => m.chatId === c),
    getMedia: (id) => media.get(id),
    // No posts here: a group's file is carried by nothing, and its scope alone decides.
    findMediaCarrier: async () => undefined,
    listMediaOf: (did) => [...media.values()].filter((m) => m.ownerDid === did),
    async putMedia(row) {
      media.set(row.id, { ...row });
    },
    async deleteMedia(id) {
      media.delete(id);
    },
    listPushDevices: (did) => [...devices.values()].filter((d) => d.did === did),
    async putPushDevice(row) {
      devices.set(row.id, { ...row });
    },
    async deletePushDevice(id) {
      devices.delete(id);
    },
    onNotification(listener) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onChatMessage(listener) {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
  };
  return new Proxy(impl, {
    get(target, prop) {
      if (prop in target) return target[prop as keyof typeof target];
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return () => {
        throw new Error(`fakeIndex.${prop} is not implemented`);
      };
    },
  }) as FakeIndex;
}

export function fakeSecrets(key = 'test-secret'): Secrets {
  const sign = (purpose: string, payload: string) => createHmac('sha256', `${key}:${purpose}`).update(payload).digest('base64url');
  const verify = (purpose: string, payload: string, signature: string) => {
    const a = Buffer.from(sign(purpose, payload));
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
  };
  return {
    sign,
    verify,
    async seal(purpose, plaintext) {
      return `${purpose}:${plaintext}`;
    },
    async open(purpose, sealed) {
      return sealed.startsWith(`${purpose}:`) ? sealed.slice(purpose.length + 1) : null;
    },
    randomToken: (bytes = 32) => randomBytes(bytes).toString('base64url'),
    hash: (value) => createHash('sha256').update(value).digest('hex'),
    issueToken(purpose, claims, ttlMs) {
      const payload = Buffer.from(JSON.stringify({ ...claims, exp: Date.now() + ttlMs })).toString('base64url');
      return `${payload}.${sign(purpose, payload)}`;
    },
    readToken<T>(purpose: string, token: string): T | null {
      const [payload, signature] = token.split('.');
      if (!payload || !signature || !verify(purpose, payload, signature)) return null;
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp: number };
      return claims.exp > Date.now() ? (claims as T) : null;
    },
  };
}

export const silentLog: Logger = { info() {}, warn() {}, error() {} };

export function testConfig(patch: (config: Config) => void = () => {}): Config {
  const config = loadConfig({ NODE_ENV: 'test', DEV_AUTH: '1', PUBLIC_URL: 'https://dogpark.test' });
  patch(config);
  return config;
}

export function testDeps(index: FakeIndex, config: Config = testConfig()): Omit<Deps, 'media'> {
  const communities = createFakeCommunities();
  return {
    communities,
    limits: communities.limits,
    config,
    index,
    gateway: {} as Deps['gateway'],
    secrets: fakeSecrets(),
    log: silentLog,
    directory: { findable: () => true },
    now: () => Date.now(),
  };
}

/** Auth that trusts an `x-test-did` header (and `x-test-session`). Missing header: 401, as the real middleware answers. */
export const fakeAuth: AuthMiddleware = {
  async requireViewer(c, next) {
    const did = c.req.header('x-test-did');
    if (!did) throw new ApiError('AuthRequired', 'Sign in first.');
    c.set('viewer', { did, handle: 'x.test', onboarded: true, sessionId: c.req.header('x-test-session') ?? 'test-session' });
    await next();
  },
  async requireOnboarded(c, next) {
    return fakeAuth.requireViewer(c, next);
  },
  async optionalViewer(c, next) {
    if (c.req.header('x-test-did')) return fakeAuth.requireViewer(c, next);
    await next();
  },
};

/** Mounts a part with the error mapping the real app uses. */
export function mount(part: Hono<AppEnv>): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.code, message: error.message }, error.status as 400);
    return c.json({ error: 'InternalError', message: String(error) }, 500);
  });
  app.route('/', part);
  return app;
}
