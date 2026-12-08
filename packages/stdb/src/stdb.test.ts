/**
 * Integration tests: the module, `connectServiceIndex` and `connectRealtime` against a real
 * SpacetimeDB started by the test harness. Each person is a separate realtime connection with a
 * token for their DID; the API is the owner connection.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { STDB_AUDIENCE, stdbSubject } from '@dogpark/shared';
import type { RealtimeClient } from './client.ts';
import type { ViewArgs, ViewName, ViewRow } from './contract.ts';
import type { GroupInput, PostInput, ServiceIndex } from './service-index.ts';
import { DbConnection } from './generated/index.ts';
import { connectRealtime } from './realtime.ts';
import { connectServiceIndex } from './service.ts';
import { startTestDatabase, type TestDatabase } from './testing.ts';
import { createSigner, generatePrivateJwk, serveOidc } from './tooling.ts';
// The module's own working of a direct message's ID (held to the crypto package's by its own test).
import { dmChatId } from '../../../spacetime/src/dm-id.ts';

setDefaultTimeout(60_000);

let db: TestDatabase;
let index: ServiceIndex;
const clients: RealtimeClient[] = [];

beforeAll(async () => {
  db = await startTestDatabase();
  index = await connectServiceIndex({ uri: db.uri, database: db.database, token: () => db.serviceToken() });
  await index.ready();
});

afterAll(async () => {
  for (const c of clients) c.close();
  await index?.close();
  await db?.close();
});

// ---- Helpers ----------------------------------------------------------------------------

const now = () => Date.now();
let counter = 0;
const uniq = (prefix: string) => `${prefix}${++counter}${Math.random().toString(36).slice(2, 8)}`;

function client(did: string, extra: { WebSocket?: unknown; onToken?: () => void } = {}): RealtimeClient {
  const c = connectRealtime({
    uri: db.uri,
    database: db.database,
    token: () => {
      extra.onToken?.();
      return db.mintToken(did);
    },
    WebSocket: extra.WebSocket,
  });
  clients.push(c);
  return c;
}

async function until<T>(read: () => T | undefined, ok: (v: T) => boolean, what: string, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = read();
    if (v !== undefined && ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; last value: ${JSON.stringify(v, big)}`);
    await Bun.sleep(20);
  }
}

function big(_k: string, v: unknown) {
  return typeof v === 'bigint' ? `${v}n` : v;
}

interface Watch<V extends ViewName> {
  rows(): ViewRow<V>[] | undefined;
  calls: number;
  until(ok: (rows: ViewRow<V>[]) => boolean, what?: string): Promise<ViewRow<V>[]>;
  stop(): void;
}

function watch<V extends ViewName>(c: RealtimeClient, view: V, args: ViewArgs<V>): Watch<V> {
  let latest: ViewRow<V>[] | undefined;
  const w: Watch<V> = {
    rows: () => latest,
    calls: 0,
    until: (ok, what = `${view}(${args.join(',')})`) => until(() => latest, ok, what),
    stop: () => {},
  };
  w.stop = c.subscribe(view, args, (rows) => {
    latest = rows;
    w.calls++;
  });
  return w;
}

/** Waits until the view has delivered, then checks it stays at `expected` length. */
async function settled<V extends ViewName>(w: Watch<V>, length: number): Promise<ViewRow<V>[]> {
  const rows = await w.until((r) => r.length === length);
  await Bun.sleep(150);
  expect(w.rows()!.length).toBe(length);
  return rows;
}

async function user(did: string, withKey = true) {
  await index.putUser({
    did,
    handle: `${did.slice(8)}.test`,
    displayName: did,
    avatarUrl: '',
    bio: '',
    e2eePublicKey: withKey ? `pk-${did}` : '',
    createdAt: now(),
    updatedAt: now(),
  });
}

function groupInput(did: string, over: Partial<GroupInput> = {}): GroupInput {
  return {
    did,
    handle: `${did.slice(8)}.groups.test`,
    name: `Group ${did}`,
    description: '',
    avatarUrl: '',
    bannerUrl: '',
    visibility: 'private',
    joinPolicy: 'approval',
    listed: false,
    zipMode: 'off',
    zipList: '[]',
    createdAt: now(),
    updatedAt: now(),
    area: '',
    ...over,
  };
}

async function member(groupDid: string, memberDid: string, roles: string[] = ['member']) {
  await index.putMembership({ groupDid, memberDid, roles: JSON.stringify(roles), joinedAt: now(), confirmed: true });
}

async function role(groupDid: string, roleId: string, powers: string[], isBot = false) {
  await index.putRole({
    groupDid,
    roleId,
    name: roleId,
    description: '',
    color: '',
    emoji: '',
    powers: JSON.stringify(powers),
    permissions: '[]',
    canAssign: '[]',
    isDefault: false,
    isBot,
    position: 1,
  });
}

function postInput(groupDid: string, authorDid: string, over: Partial<PostInput> = {}): PostInput {
  return {
    uri: `at://${authorDid}/space.dogpark.post/${uniq('p')}`,
    groupDid,
    authorDid,
    text: 'hello',
    facets: '[]',
    media: '[]',
    embed: '',
    createdAt: now(),
    editedAt: 0,
    hidden: false,
    poll: '',
    ...over,
  };
}

async function post(groupDid: string, authorDid: string, over: Partial<PostInput> = {}) {
  const input = postInput(groupDid, authorDid, over);
  await index.putPost(input);
  return input.uri;
}

const attempts: DbConnection[] = [];

/** Connects with a raw token and reports whether the module accepted the connection. */
function tryConnect(token: string | undefined): Promise<'connected' | 'refused'> {
  return new Promise((resolve) => {
    let builder = DbConnection.builder().withUri(db.uri).withDatabaseName(db.database);
    if (token) builder = builder.withToken(token);
    const conn = builder
      .onConnect((c) => {
        resolve('connected');
        c.disconnect();
      })
      .onConnectError(() => resolve('refused'))
      .onDisconnect(() => resolve('refused'))
      .build();
    attempts.push(conn);
  });
}

// ---- Connection and ownership ---------------------------------------------------------------

describe('connections', () => {
  test('a token from the configured issuer and audience with a DID subject connects', async () => {
    expect(await tryConnect(await db.mintToken('did:plc:connectok'))).toBe('connected');
  });

  test('the wrong audience, a non-DID subject, or no token is refused', async () => {
    expect(await tryConnect(await db.mintToken('did:plc:x', { audience: 'someone-else' }))).toBe('refused');
    expect(await tryConnect(await db.mintToken('service:other'))).toBe('refused');
    expect(await tryConnect(undefined)).toBe('refused');
  });

  test('a valid token from another issuer is refused', async () => {
    const signer = await createSigner(await generatePrivateJwk());
    const other = serveOidc(signer);
    try {
      const token = await signer.mint({ iss: other.issuer, sub: 'did:plc:intruder', aud: STDB_AUDIENCE });
      expect(await tryConnect(token)).toBe('refused');
    } finally {
      other.stop();
    }
  });

  test('signing out everywhere shuts out every token issued before it', async () => {
    const did = 'did:plc:lostphone';
    await user(did);
    const old = await db.mintToken(did);
    const c = client(did);
    await until(() => c.status(), (s) => s === 'connected', 'connect');
    await c.call('mark_notifications_read', { upToId: 0n });

    expect(index.signedOutAt(did)).toBe(0);
    const at = now();
    await index.revokeIdentity(did, at);
    expect(index.signedOutAt(did)).toBe(at);
    // The connection that was open is no longer anyone's, and its token opens no new one.
    await expect(c.call('mark_notifications_read', { upToId: 0n })).rejects.toThrow('Sign in again');
    expect(await tryConnect(old)).toBe('refused');
    // Nobody else is affected.
    expect(await tryConnect(await db.mintToken('did:plc:connectok'))).toBe('connected');

    // Signing in again gets a token that names the sign-out. It connects, as a new identity:
    // the connection that was open before does not come back to life with it.
    expect(await tryConnect(await db.mintToken(stdbSubject(did, at)))).toBe('connected');
    await expect(c.call('mark_notifications_read', { upToId: 0n })).rejects.toThrow('Sign in again');
    // The old token stays out however long it waits (a client swaps its token for a short-lived
    // one that SpacetimeDB dates "now", so nothing about its age can be relied on), and so does
    // a token that names a sign-out that never happened.
    await Bun.sleep(1100);
    expect(await tryConnect(old)).toBe('refused');
    expect(await tryConnect(await db.mintToken(stdbSubject(did, at + 1)))).toBe('refused');
    expect(await tryConnect(await db.mintToken(`${did}#0`))).toBe('refused');

    // A second sign-out, even one the clock gives the same moment, moves on again.
    await index.revokeIdentity(did, at);
    expect(index.signedOutAt(did)).toBe(at + 1);
    expect(await tryConnect(await db.mintToken(stdbSubject(did, at)))).toBe('refused');
    expect(await tryConnect(await db.mintToken(stdbSubject(did, at + 1)))).toBe('connected');
    await expect((c.call as (r: string, a: unknown) => Promise<void>)('revoke_identity', { did: 'did:plc:connectok', notBefore: now() })).rejects.toThrow();
    c.close();
  });

  test('service reducers refuse anyone but the owner', async () => {
    const c = client('did:plc:sneaky');
    await until(() => c.status(), (s) => s === 'connected', 'connect');
    const call = c.call as (r: string, a: unknown) => Promise<void>;
    await expect(call('delete_group', { did: 'did:plc:any' })).rejects.toThrow('Only the Dog Park service may do this.');
    await expect(call('configure', { issuer: 'x', audience: 'y' })).rejects.toThrow('Only the Dog Park service');
    await expect(
      call('notify', { items: [] }),
    ).rejects.toThrow('Only the Dog Park service');
    c.close();
  });

  test('the owner connection reads private tables', async () => {
    await user('did:plc:owner-read');
    await index.putSession({ tokenHash: 'h1', did: 'did:plc:owner-read', client: 'web', createdAt: now(), expiresAt: now() + 1e6 });
    expect(index.getSession('h1')?.did).toBe('did:plc:owner-read');
    expect(index.getUserByHandle('owner-read.test')?.did).toBe('did:plc:owner-read');
    await index.deleteSessionsOf('did:plc:owner-read');
    expect(index.getSession('h1')).toBeUndefined();
  });

  test('whenSettled runs its step once the writes sent before it show in the reads', async () => {
    const did = 'did:plc:settled';
    const sent = user(did);
    // Sent, not yet committed: a read now would find nothing and a writer would wrongly conclude the row is free.
    expect(index.getUser(did)).toBeUndefined();
    const order: string[] = [];
    const first = index.whenSettled(() => {
      order.push('first');
      const seen = index.getUser(did)?.did;
      // A write sent from inside a step makes the next step wait for it too.
      return index.putUser({ ...index.getUser(did)!, displayName: 'Settled' }).then(() => seen);
    });
    const second = index.whenSettled(() => {
      order.push('second');
      return index.getUser(did)?.displayName;
    });
    expect(order).toEqual([]);
    expect(await first).toBe(did);
    expect(await second).toBe('Settled');
    expect(order).toEqual(['first', 'second']);
    await sent;
    // With nothing on its way the step runs at once, and what it throws comes back as a rejection.
    let ran = false;
    const idle = index.whenSettled(() => {
      ran = true;
    });
    expect(ran).toBe(true);
    await idle;
    await expect(index.whenSettled(() => { throw new Error('step failed'); })).rejects.toThrow('step failed');
  });
});

// ---- Groups, posts and hidden rows ---------------------------------------------------------

describe('groups and posts', () => {
  const priv = 'did:plc:grp-private';
  const pub = 'did:plc:grp-public';
  const alice = 'did:plc:alice';
  const bob = 'did:plc:bob';
  const mod = 'did:plc:mod';
  const outsider = 'did:plc:outsider';
  let privPost = '';
  let hiddenPost = '';

  beforeAll(async () => {
    for (const d of [alice, bob, mod, outsider]) await user(d);
    await index.putGroup(groupInput(priv));
    await index.putGroup(groupInput(pub, { visibility: 'public', listed: true }));
    await role(priv, 'moderator', ['moderate']);
    await member(priv, alice);
    await member(priv, bob);
    await member(priv, mod, ['member', 'moderator']);
    await member(pub, alice);
    privPost = await post(priv, alice, { text: 'members only' });
    hiddenPost = await post(priv, bob, { text: 'hidden one', hidden: true });
    await index.putComment({
      uri: `${privPost}/c1`,
      postUri: privPost,
      parentUri: '',
      groupDid: priv,
      authorDid: bob,
      text: 'reply',
      facets: '[]',
      media: '[]',
      embed: '',
      depth: 0,
      createdAt: now(),
      editedAt: 0,
      hidden: false,
    });
    await post(pub, alice, { text: 'public hello' });
  });

  test('memberCount and postSeq are maintained', () => {
    expect(index.getGroup(priv)?.memberCount).toBe(3);
    expect(index.getGroup(priv)?.postSeq).toBe(2);
    expect(index.listMembers(priv).length).toBe(3);
    expect(index.listMembershipsOf(alice).length).toBe(2);
  });

  test('whoever holds a bot role is not counted as a member, in whichever order the rows arrive', async () => {
    const g = 'did:plc:grp-counted';
    const service = 'did:plc:service-account';
    await user(service);
    await index.putGroup(groupInput(g));
    // The membership first, then the role that says it is the bot's, as the reconciler may deliver them.
    await member(g, service, ['dogpark-app']);
    await member(g, alice);
    expect(index.getGroup(g)?.memberCount).toBe(2);
    await role(g, 'dogpark-app', [], true);
    await until(() => index.getGroup(g), (r) => r.memberCount === 1, 'the bot to leave the count');
    await member(g, bob);
    await until(() => index.getGroup(g), (r) => r.memberCount === 2, 'bob to be counted');
    // A role change that makes someone the bot's, or stops them being it, is a change to the count.
    await member(g, bob, ['member', 'dogpark-app']);
    await until(() => index.getGroup(g), (r) => r.memberCount === 1, 'bob to stop counting');
    await index.deleteMembership(g, bob);
    await index.deleteMembership(g, alice);
    await until(() => index.getGroup(g), (r) => r.memberCount === 0, 'everyone to leave');
    expect(index.listMembers(g).length).toBe(1);
    await index.deleteGroup(g);
  });

  test('a non-member reads nothing of a private group', async () => {
    const c = client(outsider);
    const views = [
      watch(c, 'group_posts', [priv, 50]),
      watch(c, 'group_members', [priv]),
      watch(c, 'group_roles', [priv]),
      watch(c, 'group_by_did', [priv]),
      watch(c, 'post_by_uri', [privPost]),
      watch(c, 'post_comments', [privPost]),
    ];
    for (const v of views) await settled(v, 0);
    c.close();
  });

  test('a non-member reads a public group', async () => {
    const c = client(outsider);
    const posts = await watch(c, 'group_posts', [pub, 50]).until((r) => r.length === 1);
    expect(posts[0]!.text).toBe('public hello');
    await watch(c, 'group_by_did', [pub]).until((r) => r.length === 1);
    await watch(c, 'group_members', [pub]).until((r) => r.length === 1);
    // Not a member, so nothing of it in my own lists.
    await settled(watch(c, 'my_groups', []), 0);
    await settled(watch(c, 'home_posts', [10]), 0);
    c.close();
  });

  test('members read the private group; hidden rows reach only the author and moderators', async () => {
    const a = client(alice);
    const b = client(bob);
    const m = client(mod);
    const fromAlice = await settled(watch(a, 'group_posts', [priv, 50]), 1);
    expect(fromAlice[0]!.uri).toBe(privPost);
    const fromBob = await settled(watch(b, 'group_posts', [priv, 50]), 2);
    expect(fromBob.map((p) => p.uri).sort()).toEqual([privPost, hiddenPost].sort());
    await settled(watch(m, 'group_posts', [priv, 50]), 2);
    await settled(watch(a, 'post_by_uri', [hiddenPost]), 0);
    await settled(watch(m, 'post_by_uri', [hiddenPost]), 1);
    const comments = await watch(a, 'post_comments', [privPost]).until((r) => r.length === 1);
    expect(comments[0]!.text).toBe('reply');
    expect((await index.getPost(privPost))?.commentCount).toBe(1);
    // Restoring the post shows it to everyone.
    await index.setHidden(hiddenPost, false);
    await watch(a, 'post_by_uri', [hiddenPost]).until((r) => r.length === 1);
    a.close();
    b.close();
    m.close();
  });

  test('group_by_did answers a listed private group to anyone, and an invited person', async () => {
    const listedPriv = 'did:plc:grp-listed-private';
    await index.putGroup(groupInput(listedPriv, { listed: true }));
    const c = client(outsider);
    await watch(c, 'group_by_did', [listedPriv]).until((r) => r.length === 1);
    await settled(watch(c, 'group_members', [listedPriv]), 0);
    const unlisted = 'did:plc:grp-unlisted-invite';
    await index.putGroup(groupInput(unlisted));
    const w = watch(c, 'group_by_did', [unlisted]);
    await settled(w, 0);
    await index.putInvite({ groupDid: unlisted, memberDid: outsider, invitedBy: alice, message: '', createdAt: now(), expiresAt: 0 });
    await w.until((r) => r.length === 1);
    await watch(c, 'my_invites', []).until((r) => r.some((i) => i.groupDid === unlisted));
    // Joining clears the invite.
    await member(unlisted, outsider);
    expect(index.getInvite(unlisted, outsider)).toBeUndefined();
    c.close();
  });

  test('join requests and invites are visible to holders of manageMembers only', async () => {
    const g = 'did:plc:grp-requests';
    await index.putGroup(groupInput(g));
    await role(g, 'gatekeeper', ['manageMembers']);
    await member(g, alice, ['member', 'gatekeeper']);
    await member(g, bob);
    await index.putJoinRequest({ groupDid: g, memberDid: outsider, message: 'hi', createdAt: now() });
    const a = client(alice);
    const b = client(bob);
    const o = client(outsider);
    await watch(a, 'group_join_requests', [g]).until((r) => r.length === 1);
    await settled(watch(b, 'group_join_requests', [g]), 0);
    await watch(o, 'my_join_requests', []).until((r) => r.length === 1);
    expect(index.listJoinRequests(g).length).toBe(1);
    a.close();
    b.close();
    o.close();
  });
});

describe('polls', () => {
  const g = 'did:plc:grp-polls';
  const alice = 'did:plc:poll-alice';
  const bob = 'did:plc:poll-bob';
  const outsider = 'did:plc:poll-outsider';
  const pollJson = (options: string[], endsAt = now() + 60_000) => JSON.stringify({ options, endsAt });

  beforeAll(async () => {
    for (const d of [alice, bob, outsider]) await user(d);
    await index.putGroup(groupInput(g));
    await member(g, alice);
    await member(g, bob);
  });

  test('votes are tallied on the post; each voter sees only their own vote', async () => {
    const uri = await post(g, alice, { text: 'Which park?', poll: pollJson(['Holly', 'Dolores']) });
    expect((await index.getPost(uri))?.pollTally).toBe('[0,0]');
    await index.setPollVote(uri, alice, 0, now());
    await index.setPollVote(uri, bob, 0, now());
    await index.setPollVote(uri, bob, 1, now());
    expect((await index.getPost(uri))?.pollTally).toBe('[1,1]');

    const a = client(alice);
    const b = client(bob);
    const mine = await watch(a, 'my_poll_votes', []).until((r) => r.some((v) => v.postUri === uri));
    expect(mine.filter((v) => v.postUri === uri).map((v) => [v.voterDid, v.option])).toEqual([[alice, 0]]);
    await watch(b, 'my_poll_votes', []).until((r) => r.some((v) => v.postUri === uri && v.option === 1));
    const posts = await watch(b, 'group_posts', [g, 50]).until((r) => r.some((p) => p.uri === uri));
    expect(posts.find((p) => p.uri === uri)!.pollTally).toBe('[1,1]');

    // Taking a vote back, and an edit that keeps the options, keep the tally right.
    await index.setPollVote(uri, bob, null, now());
    await index.putPost(postInput(g, alice, { uri, text: 'Which park on Sunday?', poll: (await index.getPost(uri))!.poll }));
    expect((await index.getPost(uri))?.pollTally).toBe('[1,0]');
    // Changing the options drops the votes.
    await index.putPost(postInput(g, alice, { uri, text: 'Which park on Sunday?', poll: pollJson(['Holly', 'Alamo']) }));
    expect((await index.getPost(uri))?.pollTally).toBe('[0,0]');
    await settled(watch(a, 'my_poll_votes', []), 0);
    a.close();
    b.close();
  });

  test('the module refuses a vote that is closed, out of range, or on a post without a poll', async () => {
    const closed = await post(g, alice, { poll: pollJson(['A', 'B'], now() - 1) });
    const open = await post(g, alice, { poll: pollJson(['A', 'B']) });
    const plain = await post(g, alice);
    await expect(index.setPollVote(closed, bob, 0, now())).rejects.toThrow('This poll has closed.');
    await expect(index.setPollVote(open, bob, 2, now())).rejects.toThrow('That poll has no such option.');
    await expect(index.setPollVote(plain, bob, 0, now())).rejects.toThrow('That post has no poll.');
  });

  test('deleting the post or the group takes the votes with it', async () => {
    const uri = await post(g, alice, { poll: pollJson(['A', 'B']) });
    await index.setPollVote(uri, bob, 1, now());
    const b = client(bob);
    const w = watch(b, 'my_poll_votes', []);
    await w.until((r) => r.some((v) => v.postUri === uri));
    await index.deletePost(uri);
    await w.until((r) => !r.some((v) => v.postUri === uri));
    const other = await post(g, alice, { poll: pollJson(['A', 'B']) });
    await index.setPollVote(other, bob, 0, now());
    await w.until((r) => r.some((v) => v.postUri === other));
    await index.deleteGroup(g);
    await w.until((r) => r.length === 0);
    b.close();
  });

  test('an outsider who voted while a member no longer reads the vote of a private group', async () => {
    const h = 'did:plc:grp-polls-left';
    await index.putGroup(groupInput(h));
    await member(h, outsider);
    const uri = await post(h, outsider, { poll: pollJson(['A', 'B']) });
    await index.setPollVote(uri, outsider, 0, now());
    const o = client(outsider);
    const w = watch(o, 'my_poll_votes', []);
    await w.until((r) => r.some((v) => v.postUri === uri));
    await index.deleteMembership(h, outsider);
    await w.until((r) => !r.some((v) => v.postUri === uri));
    o.close();
  });
});

// ---- Paging and per-subscription filtering ---------------------------------------------------

describe('paging', () => {
  const g1 = 'did:plc:grp-page-1';
  const g2 = 'did:plc:grp-page-2';
  const reader = 'did:plc:pager';

  beforeAll(async () => {
    await user(reader);
    await index.putGroup(groupInput(g1));
    await index.putGroup(groupInput(g2));
    await member(g1, reader);
    await member(g2, reader);
    for (let i = 1; i <= 6; i++) await post(g1, reader, { text: `g1-${i}` });
    for (let i = 1; i <= 3; i++) await post(g2, reader, { text: `g2-${i}` });
  });

  test('two subscriptions to one view with different arguments each get exactly their rows', async () => {
    const c = client(reader);
    const small = watch(c, 'group_posts', [g1, 2]);
    const large = watch(c, 'group_posts', [g1, 5]);
    const other = watch(c, 'group_posts', [g2, 10]);
    expect((await settled(small, 2)).map((p) => p.seq).sort()).toEqual([5, 6]);
    expect((await settled(large, 5)).map((p) => p.seq).sort()).toEqual([2, 3, 4, 5, 6]);
    expect((await settled(other, 3)).every((p) => p.groupDid === g2)).toBe(true);

    await post(g1, reader, { text: 'g1-7' });
    expect((await small.until((r) => r.some((p) => p.seq === 7))).map((p) => p.seq).sort()).toEqual([6, 7]);
    expect((await large.until((r) => r.some((p) => p.seq === 7))).map((p) => p.seq).sort()).toEqual([3, 4, 5, 6, 7]);

    // Dropping the larger subscription leaves the smaller one intact.
    large.stop();
    await Bun.sleep(200);
    expect(small.rows()!.map((p) => p.seq).sort()).toEqual([6, 7]);

    // "Load more": a bigger limit is just another subscription.
    const more = watch(c, 'group_posts', [g1, 100]);
    expect((await settled(more, 7)).map((p) => p.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    c.close();
  });

  test('a deleted post leaves a gap and the newest-N window skips it', async () => {
    const g = 'did:plc:grp-gap';
    await index.putGroup(groupInput(g));
    await member(g, reader);
    const uris = [];
    for (let i = 1; i <= 4; i++) uris.push(await post(g, reader));
    await index.deletePost(uris[3]!);
    const c = client(reader);
    expect((await settled(watch(c, 'group_posts', [g, 2]), 2)).map((p) => p.seq).sort()).toEqual([2, 3]);
    // Editing keeps the seq.
    await index.putPost({ ...postInput(g, reader), uri: uris[2]!, text: 'edited' });
    expect((await index.getPost(uris[2]!))?.seq).toBe(3);
    // The reconciler's read of everything indexed for one group: this group's posts and no other's,
    // while a point lookup on the same table runs beside it.
    const [listed, one] = await Promise.all([index.listPosts(g), index.getPost(uris[0]!)]);
    expect(listed.map((p) => p.uri).sort()).toEqual(uris.slice(0, 3).sort());
    expect(one?.uri).toBe(uris[0]!);
    expect(await index.listPosts('did:plc:no-such-group')).toEqual([]);
    c.close();
  });

  test('listPostsBy reads one author\'s posts across groups, and no one else\'s', async () => {
    const a = 'did:plc:grp-author-a';
    const b = 'did:plc:grp-author-b';
    const author = 'did:plc:profile-author';
    const other = 'did:plc:profile-other';
    for (const g of [a, b]) await index.putGroup(groupInput(g));
    const mine = [await post(a, author), await post(b, author)];
    await post(a, other);
    const [listed, theirs] = await Promise.all([index.listPostsBy(author), index.listPostsBy(other)]);
    expect(listed.map((p) => p.uri).sort()).toEqual(mine.sort());
    expect(listed.every((p) => p.authorDid === author)).toBe(true);
    expect(theirs).toHaveLength(1);
    expect(await index.listPostsBy('did:plc:nobody')).toEqual([]);
  });

  test('home_posts returns the newest perGroup posts of each of my groups', async () => {
    const c = client(reader);
    const two = watch(c, 'home_posts', [2]);
    const one = watch(c, 'home_posts', [1]);
    const rows = await two.until((r) => r.filter((p) => p.groupDid === g1 || p.groupDid === g2).length === 4);
    expect(rows.filter((p) => p.groupDid === g2).map((p) => p.seq).sort()).toEqual([2, 3]);
    const single = await one.until((r) => r.some((p) => p.groupDid === g1) && r.some((p) => p.groupDid === g2));
    const perGroup = new Map<string, number>();
    for (const p of single) perGroup.set(p.groupDid, (perGroup.get(p.groupDid) ?? 0) + 1);
    expect([...perGroup.values()].every((n) => n === 1)).toBe(true);
    c.close();
  });

  test('SQL arguments are escaped', async () => {
    const odd = "did:web:o'brien.example\\x";
    await index.putGroup(groupInput(odd, { visibility: 'public' }));
    await post(odd, reader, { text: 'quoted' });
    const c = client(reader);
    expect((await watch(c, 'group_posts', [odd, 10]).until((r) => r.length === 1))[0]!.text).toBe('quoted');
    c.close();
  });

  test('works over an injected WebSocket constructor and reconnects with a fresh token', async () => {
    const sockets: WebSocket[] = [];
    class TrackedSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols);
        sockets.push(this);
      }
    }
    let tokens = 0;
    const c = client(reader, { WebSocket: TrackedSocket, onToken: () => tokens++ });
    const w = watch(c, 'group_posts', [g2, 10]);
    await settled(w, 3);
    expect(sockets.length).toBe(1);
    expect(tokens).toBe(1);
    const callsBefore = w.calls;
    sockets[0]!.close();
    await until(() => c.status(), (s) => s === 'disconnected', 'disconnect');
    await until(() => c.status(), (s) => s === 'connected', 'reconnect');
    await until(() => w.calls, (n) => n > callsBefore, 'redelivery');
    expect(w.rows()!.length).toBe(3);
    expect(tokens).toBe(2);
    expect(sockets.length).toBe(2);
    c.close();
  });
});

// ---- Channels -------------------------------------------------------------------------------

describe('channels', () => {
  const g = 'did:plc:grp-channels';
  const ranger = 'did:plc:ranger';
  const plain = 'did:plc:plain';
  const open = `at:space/${g}/space.dogpark.channel/open`;
  const closed = `at:space/${g}/space.dogpark.channel/rangers`;

  beforeAll(async () => {
    await user(ranger);
    await user(plain);
    await index.putGroup(groupInput(g));
    await member(g, ranger, ['member', 'ranger']);
    await member(g, plain);
    for (const [id, readRoles] of [
      [open, '[]'],
      [closed, '["ranger"]'],
    ] as const) {
      await index.putChannel({ id, groupDid: g, name: id, description: '', readRoles, createdAt: now() });
    }
    for (const ch of [open, closed]) {
      for (let i = 1; i <= 3; i++) {
        await index.putChannelMessage({
          uri: `${ch}/m${i}`,
          channelId: ch,
          groupDid: g,
          authorDid: ranger,
          text: `m${i}`,
          facets: '[]',
          media: '[]',
          embed: '',
          replyTo: '',
          createdAt: now(),
          editedAt: 0,
          hidden: false,
        });
      }
    }
  });

  test('readRoles limit who sees a channel and its messages', async () => {
    const r = client(ranger);
    const p = client(plain);
    await settled(watch(r, 'my_channels', []), 2);
    expect((await settled(watch(p, 'my_channels', []), 1))[0]!.id).toBe(open);
    await settled(watch(r, 'channel_messages', [closed, 10]), 3);
    await settled(watch(p, 'channel_messages', [closed, 10]), 0);
    expect((await settled(watch(p, 'channel_messages', [open, 2]), 2)).map((m) => m.seq).sort()).toEqual([2, 3]);
    expect(index.getChannel(open)?.messageSeq).toBe(3);
    expect((await index.getChannelMessage(`${open}/m2`))?.seq).toBe(2);
    expect(await index.getChannelMessage('at://missing')).toBeUndefined();
    expect((await index.listChannelMessages(open)).map((m) => m.seq).sort()).toEqual([1, 2, 3]);
    expect((await index.listChannelMessages(closed)).every((m) => m.channelId === closed)).toBe(true);
    r.close();
    p.close();
  });

  test('read markers: only for readable channels, never past the newest message', async () => {
    const p = client(plain);
    await until(() => p.status(), (s) => s === 'connected', 'connect');
    await expect(p.call('mark_channel_read', { channelId: closed, seq: 1 })).rejects.toThrow('You cannot read this channel.');
    await p.call('mark_channel_read', { channelId: open, seq: 99 });
    const reads = await watch(p, 'my_channel_reads', []).until((r) => r.length === 1);
    expect(reads[0]!.lastReadSeq).toBe(3);
    p.close();
  });

  test('a change to a row an open client already has reaches it', async () => {
    // These views hand out rows that have a primary key, and the SDK reports a changed row of
    // that kind as an update: neither a delete nor an insert.
    const r = client(ranger);
    const channels = watch(r, 'my_channels', []);
    await channels.until((rows) => rows.find((c) => c.id === closed)?.messageSeq === 3);
    await index.putChannelMessage({
      uri: `${closed}/m4`,
      channelId: closed,
      groupDid: g,
      authorDid: ranger,
      text: 'm4',
      facets: '[]',
      media: '[]',
      embed: '',
      replyTo: '',
      createdAt: now(),
      editedAt: 0,
      hidden: false,
    });
    await channels.until((rows) => rows.find((c) => c.id === closed)?.messageSeq === 4, 'the channel with its new message counted');
    r.close();
  });

  test('deleting a channel removes its messages and read markers', async () => {
    await index.deleteChannel(open);
    const p = client(plain);
    await settled(watch(p, 'my_channels', []), 0);
    await settled(watch(p, 'my_channel_reads', []), 0);
    expect(await index.getChannelMessage(`${open}/m1`)).toBeUndefined();
    p.close();
  });
});

// ---- Events, RSVPs and tickets -------------------------------------------------------------

describe('events', () => {
  const g = 'did:plc:grp-events';
  const host = 'did:plc:host';
  const fan = 'did:plc:fan';
  const shy = 'did:plc:shy';
  const guest = 'did:plc:guest';
  const stranger = 'did:plc:stranger';
  const ev = `at://${g}/space.dogpark.event/e1`;
  const hiddenList = `at://${g}/space.dogpark.event/e2`;

  const eventInput = (uri: string, showAttendees: boolean, shareToken: string) => ({
    uri,
    groupDid: g,
    name: 'Walk',
    description: '',
    bannerUrl: '',
    startsAt: now() + 1e6,
    endsAt: 0,
    timezone: 'UTC',
    location: '',
    showAttendees,
    shareable: true,
    requiresApproval: false,
    capacity: 0,
    hosts: JSON.stringify([host]),
    shareToken,
    createdBy: host,
    createdAt: now(),
    updatedAt: now(),
    cancelled: false,
  });

  const rsvp = (eventUri: string, attendeeDid: string, status: string, isGuest = false, ticketCode = '') =>
    index.setRsvp({ eventUri, attendeeDid, status, isGuest, updatedAt: now(), ticketCode });

  beforeAll(async () => {
    for (const d of [host, fan, shy, guest, stranger]) await user(d);
    await index.putGroup(groupInput(g));
    for (const d of [host, fan, shy]) await member(g, d);
    await index.putEvent(eventInput(ev, true, 'share-token-1'));
    await index.putEvent(eventInput(hiddenList, false, 'share-token-2'));
    await rsvp(ev, fan, 'going', false, 'ticket-fan');
    await rsvp(ev, shy, 'declined');
    await rsvp(ev, guest, 'interested', true);
    await rsvp(hiddenList, fan, 'going', false, 'ticket-fan-2');
    await rsvp(hiddenList, shy, 'interested');
  });

  test('share tokens must be unique', async () => {
    await expect(index.putEvent(eventInput(`at://${g}/space.dogpark.event/e3`, true, 'share-token-1'))).rejects.toThrow(
      'share token is already in use',
    );
    expect(index.getEventByShareToken('share-token-2')?.uri).toBe(hiddenList);
  });

  test('event admins see every RSVP; members and guests see going and interested when shown', async () => {
    const h = client(host);
    const s = client(shy);
    const gu = client(guest);
    const st = client(stranger);
    expect((await settled(watch(h, 'event_rsvps', [ev]), 3)).map((r) => r.status).sort()).toEqual([
      'declined',
      'going',
      'interested',
    ]);
    // Shy sees going + interested, plus their own declined.
    await settled(watch(s, 'event_rsvps', [ev]), 3);
    // The guest is not a member but RSVP'd: going + interested (their own).
    expect((await settled(watch(gu, 'event_rsvps', [ev]), 2)).map((r) => r.status).sort()).toEqual(['going', 'interested']);
    await settled(watch(st, 'event_rsvps', [ev]), 0);
    // showAttendees off: members see only their own; the host still sees all.
    expect((await settled(watch(s, 'event_rsvps', [hiddenList]), 1))[0]!.attendeeDid).toBe(shy);
    await settled(watch(h, 'event_rsvps', [hiddenList]), 2);
    for (const c of [h, s, gu, st]) c.close();
  });

  test('my_events shows guests the event without its share token', async () => {
    const f = client(fan);
    const gu = client(guest);
    const st = client(stranger);
    const forFan = await settled(watch(f, 'my_events', []), 2);
    expect(forFan.find((e) => e.uri === ev)!.shareToken).toBe('share-token-1');
    const forGuest = await settled(watch(gu, 'my_events', []), 1);
    expect(forGuest[0]!.uri).toBe(ev);
    expect(forGuest[0]!.shareToken).toBe('');
    await settled(watch(st, 'my_events', []), 0);
    for (const c of [f, gu, st]) c.close();
  });

  test('tickets, check-in and goingCount', async () => {
    expect(index.getEvent(ev)?.goingCount).toBe(1);
    expect(index.getTicket(ev, fan)?.code).toBe('ticket-fan');
    const f = client(fan);
    const tickets = watch(f, 'my_tickets', []);
    await tickets.until((r) => r.length === 2);

    // Going needs a ticket code; a repeat keeps the existing code.
    await expect(rsvp(ev, shy, 'going')).rejects.toThrow('A ticket code is required');
    await rsvp(ev, fan, 'going', false, 'another-code');
    expect(index.getTicket(ev, fan)?.code).toBe('ticket-fan');
    expect(index.getEvent(ev)?.goingCount).toBe(1);

    await index.checkIn(ev, fan, host, 1000);
    await index.checkIn(ev, fan, host, 2000);
    expect(index.getRsvp(ev, fan)?.checkedInAt).toBe(1000);
    await expect(index.checkIn(ev, shy, host, 1000)).rejects.toThrow('no ticket');
    await index.undoCheckIn(ev, fan);
    expect(index.getRsvp(ev, fan)?.checkedInAt).toBe(0);
    await index.checkIn(ev, fan, host, 3000);

    // Leaving "going" removes the ticket and the check-in.
    await rsvp(ev, fan, 'interested');
    expect(index.getTicket(ev, fan)).toBeUndefined();
    expect(index.getRsvp(ev, fan)?.checkedInAt).toBe(0);
    expect(index.getEvent(ev)?.goingCount).toBe(0);
    await tickets.until((r) => r.length === 1);

    await rsvp(ev, fan, 'going', false, 'ticket-fan-new');
    expect(index.getEvent(ev)?.goingCount).toBe(1);
    await index.deleteRsvp(ev, fan);
    expect(index.getEvent(ev)?.goingCount).toBe(0);
    expect(index.getTicket(ev, fan)).toBeUndefined();
    f.close();
  });

  test('removing a member drops their RSVPs and tickets in the group', async () => {
    expect(index.getTicket(hiddenList, fan)).toBeDefined();
    await index.deleteMembership(g, fan);
    expect(index.getTicket(hiddenList, fan)).toBeUndefined();
    expect(index.getRsvp(hiddenList, fan)).toBeUndefined();
    expect(index.getEvent(hiddenList)?.goingCount).toBe(0);
    expect(index.getGroup(g)?.memberCount).toBe(2);
    // The guest's RSVP is not a membership's and stays.
    expect(index.getRsvp(ev, guest)).toBeDefined();
  });

  test('deleting an event removes its RSVPs and tickets', async () => {
    await rsvp(ev, shy, 'going', false, 'ticket-shy');
    await index.deleteEvent(ev);
    expect(index.getEvent(ev)).toBeUndefined();
    expect(index.listRsvps(ev)).toEqual([]);
    expect(index.getTicket(ev, shy)).toBeUndefined();
  });
});

// ---- Cascades --------------------------------------------------------------------------------

describe('cascading deletes', () => {
  const g = 'did:plc:grp-cascade';
  const author = 'did:plc:cascader';

  test('comments, replies, posts and whole groups', async () => {
    await user(author);
    await index.putGroup(groupInput(g));
    await member(g, author);
    const p = await post(g, author);
    const comment = (uri: string, parentUri: string, depth: number) =>
      index.putComment({
        uri,
        postUri: p,
        parentUri,
        groupDid: g,
        authorDid: author,
        text: uri,
        facets: '[]',
        media: '[]',
        embed: '',
        depth,
        createdAt: now(),
        editedAt: 0,
        hidden: false,
      });
    await comment(`${p}/a`, '', 0);
    await comment(`${p}/a/1`, `${p}/a`, 1);
    await comment(`${p}/a/1/x`, `${p}/a/1`, 2);
    await comment(`${p}/b`, '', 0);
    expect((await index.getPost(p))?.commentCount).toBe(4);
    expect((await index.listComments(g)).filter((c) => c.postUri === p).map((c) => c.uri).sort()).toEqual([`${p}/a`, `${p}/a/1`, `${p}/a/1/x`, `${p}/b`]);

    await index.deleteComment(`${p}/a`);
    expect((await index.getPost(p))?.commentCount).toBe(1);
    expect(await index.getComment(`${p}/a/1/x`)).toBeUndefined();
    expect((await index.getComment(`${p}/b`))?.text).toBe(`${p}/b`);

    await index.deletePost(p);
    expect(await index.getComment(`${p}/b`)).toBeUndefined();

    const p2 = await post(g, author);
    await index.putChannel({ id: `${g}/ch`, groupDid: g, name: 'c', description: '', readRoles: '[]', createdAt: now() });
    await role(g, 'r', []);
    await index.putJoinRequest({ groupDid: g, memberDid: 'did:plc:someone', message: '', createdAt: now() });
    await index.deleteGroup(g);
    expect(index.getGroup(g)).toBeUndefined();
    expect(index.listMembers(g)).toEqual([]);
    expect(index.listRoles(g)).toEqual([]);
    expect(index.listChannels(g)).toEqual([]);
    expect(index.listJoinRequests(g)).toEqual([]);
    expect(await index.getPost(p2)).toBeUndefined();
  });
});

// ---- Chats ---------------------------------------------------------------------------------

describe('chats', () => {
  const ann = 'did:plc:ann';
  const ben = 'did:plc:ben';
  const cat = 'did:plc:cat';
  const dan = 'did:plc:dan';
  const nokey = 'did:plc:nokey';
  const keys = (epoch: number, dids: string[]) => dids.map((did) => ({ did, wrappedKey: `k${epoch}-${did}` }));

  beforeAll(async () => {
    for (const d of [ann, ben, cat, dan]) await user(d);
    await user(nokey, false);
  });

  test('one DM per pair', async () => {
    const a = client(ann);
    const b = client(ben);
    await until(() => a.status(), (s) => s === 'connected', 'connect');
    await until(() => b.status(), (s) => s === 'connected', 'connect');
    // A direct message's ID is the one its two members give, so there is one per pair by construction.
    const dm = dmChatId(ann, ben)!;
    expect(dmChatId(ben, ann)).toBe(dm);
    await a.call('create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [ann, ben]) });
    await expect(b.call('create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [ben, ann]) })).rejects.toThrow('already exists');
    // No other ID will do for a direct message, and no group may take one of theirs.
    await expect(
      a.call('create_chat', { chatId: crypto.randomUUID(), kind: 'dm', title: '', keys: keys(1, [ann, cat]) }),
    ).rejects.toThrow('Invalid chat ID');
    await expect(
      a.call('create_chat', { chatId: dmChatId(ann, dan)!, kind: 'dm', title: '', keys: keys(1, [ann, cat]) }),
    ).rejects.toThrow('Invalid chat ID');
    await expect(
      a.call('create_chat', { chatId: dmChatId(ann, cat)!, kind: 'group', title: 't', keys: keys(1, [ann, cat]) }),
    ).rejects.toThrow('Invalid chat ID');
    await expect(
      a.call('create_chat', { chatId: dmChatId(ann, cat)!, kind: 'dm', title: 'x', keys: keys(1, [ann, cat]) }),
    ).rejects.toThrow('no title');
    await expect(
      a.call('create_chat', { chatId: dmChatId(ann, nokey)!, kind: 'dm', title: '', keys: keys(1, [ann, nokey]) }),
    ).rejects.toThrow('not set up encrypted chat');
    await expect(
      a.call('create_chat', { chatId: dmChatId(ben, cat)!, kind: 'dm', title: '', keys: keys(1, [ben, cat]) }),
    ).rejects.toThrow('Include yourself');
    const benChats = watch(b, 'my_chats', []);
    await benChats.until((r) => r.some((c) => c.id === dm));
    // Nobody leaves a direct message, but either of the two may give it a new key.
    await expect(b.call('leave_chat', { chatId: dm })).rejects.toThrow('Only group chats');
    await expect(b.call('rekey_chat', { chatId: dm, newEpoch: 2, title: 'x', keys: keys(2, [ann, ben]) })).rejects.toThrow('no title');
    await expect(b.call('rekey_chat', { chatId: dm, newEpoch: 2, title: '', keys: keys(2, [ann, ben, cat]) })).rejects.toThrow('exactly the people in the chat');
    await b.call('rekey_chat', { chatId: dm, newEpoch: 2, title: '', keys: keys(2, [ann, ben]) });
    const rekeyed = (await benChats.until((r) => r.some((c) => c.id === dm && c.keyEpoch === 2))).find((c) => c.id === dm)!;
    expect(rekeyed.keyedEpoch).toBe(2);
    // Ben was told about the chat.
    await watch(b, 'my_notifications', [20]).until((r) => r.some((n) => n.kind === 'chatAdded' && n.subjectUri === dm));
    a.close();
    b.close();
  });

  test('send, de-duplicate, delete, stale epochs, removal and addition', async () => {
    const a = client(ann);
    const b = client(ben);
    const c = client(cat);
    const d = client(dan);
    for (const x of [a, b, c, d]) await until(() => x.status(), (s) => s === 'connected', 'connect');
    const chatId = crypto.randomUUID();
    const pushed: string[] = [];
    const stopPush = index.onChatMessage((row) => {
      if (row.chatId === chatId) pushed.push(row.id);
    });
    await a.call('create_chat', { chatId, kind: 'group', title: 'enc-title-1', keys: keys(1, [ann, ben, cat]) });
    // Client reducers commit on another connection; the owner's cache catches up asynchronously.
    await until(() => index.listChatMembers(chatId), (m) => m.length === 3, 'members in the index');
    expect(index.getChatMember(chatId, ann)?.role).toBe('owner');

    const send = (x: RealtimeClient, epoch: number, text: string, clientId = '') =>
      x.call('send_chat_message', { chatId, epoch, nonce: `n-${text}`, ciphertext: `ct-${text}`, clientId });
    await send(a, 1, 'one', 'cid-1');
    await send(a, 1, 'one', 'cid-1'); // A retry lands once.
    await send(b, 1, 'two');
    await send(c, 1, 'three');
    await expect(send(a, 2, 'future')).rejects.toThrow('StaleEpoch');
    await expect(send(d, 1, 'intruder')).rejects.toThrow('You are not in this chat.');

    const catMessages = watch(c, 'chat_messages', [chatId, 50]);
    expect((await catMessages.until((r) => r.length === 3)).map((m) => m.seq).sort()).toEqual([1, 2, 3]);
    await until(() => pushed.length, (n) => n === 3, 'onChatMessage');

    // Only the sender can delete, and deleting blanks the ciphertext.
    await expect(b.call('delete_chat_message', { chatId, seq: 1 })).rejects.toThrow('only your own');
    await a.call('delete_chat_message', { chatId, seq: 1 });
    const blanked = await catMessages.until((r) => r.some((m) => m.seq === 1 && m.deleted));
    expect(blanked.find((m) => m.seq === 1)!.ciphertext).toBe('');

    // Membership changes must move to exactly keyEpoch + 1 with keys for exactly the new membership.
    await expect(
      a.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 3, title: 't', keys: keys(3, [ann, ben]) }),
    ).rejects.toThrow('StaleEpoch');
    await expect(
      a.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: 't', keys: keys(2, [ann, ben, cat]) }),
    ).rejects.toThrow('exactly the people who remain');
    await expect(
      b.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: 't', keys: keys(2, [ann, ben]) }),
    ).rejects.toThrow('Only the owner or an admin');
    await expect(
      b.call('remove_chat_member', { chatId, memberDid: ann, newEpoch: 2, title: 't', keys: keys(2, [ben, cat]) }),
    ).rejects.toThrow('Only the owner or an admin');

    const catKeys = watch(c, 'my_chat_keys', []);
    await catKeys.until((r) => r.some((k) => k.chatId === chatId));
    await a.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: 'enc-title-2', keys: keys(2, [ann, ben]) });
    // The removed member loses the messages and every key of the chat.
    await catMessages.until((r) => r.length === 0);
    await catKeys.until((r) => !r.some((k) => k.chatId === chatId));
    await watch(c, 'my_chats', []).until((r) => !r.some((x) => x.id === chatId));
    await expect(send(c, 2, 'after')).rejects.toThrow('You are not in this chat.');
    // A send under the old epoch is refused.
    await expect(send(b, 1, 'stale')).rejects.toThrow('StaleEpoch');
    await send(b, 2, 'four');

    // An added member reads only what comes after they joined, and gets only the new epoch's key.
    await a.call('add_chat_members', { chatId, newEpoch: 3, title: 'enc-title-3', keys: keys(3, [ann, ben, dan]) });
    const danMessages = watch(d, 'chat_messages', [chatId, 50]);
    await settled(danMessages, 0);
    const danKeys = await watch(d, 'my_chat_keys', []).until((r) => r.some((k) => k.chatId === chatId));
    expect(danKeys.filter((k) => k.chatId === chatId).map((k) => k.epoch)).toEqual([3]);
    await send(d, 3, 'five');
    expect((await danMessages.until((r) => r.length === 1))[0]!.seq).toBe(5);
    const members = await watch(d, 'my_chat_members', []).until((r) => r.filter((m) => m.chatId === chatId).length === 3);
    expect(members.find((m) => m.memberDid === dan)!.joinedSeq).toBe(4);

    // Ann still sees everything, and every epoch's key sealed to her.
    const annKeys = await watch(a, 'my_chat_keys', []).until((r) => r.filter((k) => k.chatId === chatId).length === 3);
    expect(annKeys.filter((k) => k.chatId === chatId).map((k) => k.epoch).sort()).toEqual([1, 2, 3]);
    await watch(a, 'chat_messages', [chatId, 50]).until((r) => r.length === 5);
    expect((await settled(watch(a, 'chat_messages', [chatId, 2]), 2)).map((m) => m.seq).sort()).toEqual([4, 5]);

    // Read markers and mute.
    await d.call('mark_chat_read', { chatId, seq: 99 });
    await d.call('set_chat_muted', { chatId, muted: true });
    await until(
      () => index.getChatMember(chatId, dan),
      (m) => m.lastReadSeq === 5 && m.muted,
      'read marker',
    );

    // Roles: only the owner changes them; handing over ownership demotes the old owner to admin.
    await expect(b.call('set_chat_member_role', { chatId, memberDid: dan, role: 'admin' })).rejects.toThrow('Only the owner');
    await a.call('set_chat_member_role', { chatId, memberDid: ben, role: 'owner' });
    await until(() => index.getChatMember(chatId, ben), (m) => m.role === 'owner', 'new owner');
    expect(index.getChatMember(chatId, ann)?.role).toBe('admin');
    await a.call('rename_chat', { chatId, title: 'enc-title-renamed' });
    await expect(d.call('rename_chat', { chatId, title: 'nope' })).rejects.toThrow('Only the owner or an admin');

    // Nobody removes themselves: whoever goes must not be the one who makes the key they leave behind.
    await expect(
      a.call('remove_chat_member', { chatId, memberDid: ann, newEpoch: 4, title: 'enc-title-4', keys: keys(4, [ben, dan]) }),
    ).rejects.toThrow('leave it');
    const annChats = watch(a, 'my_chats', []);
    const chatNow = async (epoch: number) => (await annChats.until((r) => r.some((x) => x.id === chatId && x.keyEpoch === epoch))).find((x) => x.id === chatId)!;
    expect((await chatNow(3)).keyedEpoch).toBe(3);
    await d.call('leave_chat', { chatId });
    await until(() => (index.getChatMember(chatId, dan) ? undefined : true), () => true, 'dan gone');
    await watch(d, 'my_chat_keys', []).until((r) => !r.some((k) => k.chatId === chatId));

    // The chat moved to an epoch that has no key yet, and says which epoch still has one.
    expect((await chatNow(4)).keyedEpoch).toBe(3);
    await expect(send(a, 4, 'no key yet')).rejects.toThrow('waiting for a new key');
    await expect(send(a, 3, 'the key dan holds')).rejects.toThrow('StaleEpoch');
    // A change worked out before the leave was seen names the epoch the leave took, and is refused:
    // applied, it would put Dan back.
    await expect(
      a.call('add_chat_members', { chatId, newEpoch: 4, title: 't', keys: keys(4, [ann, ben, dan, cat]) }),
    ).rejects.toThrow('StaleEpoch');
    // Whoever remains supplies the key: any member, at the next epoch, for exactly the members.
    const rekey = (x: RealtimeClient, newEpoch: number, dids: string[]) =>
      x.call('rekey_chat', { chatId, newEpoch, title: `enc-title-${newEpoch}`, keys: keys(newEpoch, dids) });
    await expect(rekey(d, 5, [ann, ben])).rejects.toThrow('You are not in this chat.');
    await expect(rekey(b, 4, [ann, ben])).rejects.toThrow('StaleEpoch');
    await expect(rekey(b, 5, [ann, ben, dan])).rejects.toThrow('exactly the people in the chat');
    await rekey(a, 5, [ann, ben]);
    const rekeyed = await chatNow(5);
    expect(rekeyed.keyedEpoch).toBe(5);
    expect(rekeyed.title).toBe('enc-title-5');
    await send(b, 5, 'six');
    const benKeys = await watch(b, 'my_chat_keys', []).until((r) => r.some((k) => k.chatId === chatId && k.epoch === 5));
    expect(benKeys.filter((k) => k.chatId === chatId).map((k) => k.epoch).sort()).toEqual([1, 2, 3, 5]);
    expect(benKeys.find((k) => k.chatId === chatId && k.epoch === 5)!.wrappedBy).toBe(ann);

    // When the owner leaves, the longest-standing admin takes over. The last one out ends the chat.
    await b.call('leave_chat', { chatId });
    await until(() => index.getChatMember(chatId, ann), (m) => m.role === 'owner', 'ann owns the chat');
    expect((await chatNow(6)).keyedEpoch).toBe(5);
    await a.call('leave_chat', { chatId });
    await annChats.until((r) => !r.some((x) => x.id === chatId));
    await until(() => index.listChatMembers(chatId), (m) => m.length === 0, 'the chat to be gone');
    stopPush();
    for (const x of [a, b, c, d]) x.close();
  });

  test('one person can start only so many chats in an hour', async () => {
    const busy = 'did:plc:busy';
    await user(busy);
    const x = client(busy);
    const a = client(ann);
    for (const y of [x, a]) await until(() => y.status(), (s) => s === 'connected', 'connect');
    const start = (y: RealtimeClient, me: string, other: string) =>
      y.call('create_chat', { chatId: crypto.randomUUID(), kind: 'group', title: '', keys: keys(1, [me, other]) });
    for (let i = 0; i < 30; i++) await start(x, busy, ben);
    await expect(start(x, busy, ben)).rejects.toThrow('a lot of chats');
    // A refused call leaves no chat behind, and holds nobody else back.
    await expect(x.call('create_chat', { chatId: dmChatId(busy, cat)!, kind: 'dm', title: '', keys: keys(1, [busy, cat]) })).rejects.toThrow('a lot of chats');
    await start(a, ann, ben);
    expect((await settled(watch(x, 'my_chats', []), 30)).length).toBe(30);
    x.close();
    a.close();
  });
});

// ---- Notifications ---------------------------------------------------------------------------

describe('notifications', () => {
  const me = 'did:plc:notified';
  const actor = 'did:plc:actor';

  const item = (recipientDid: string, preview: string) => ({
    recipientDid,
    kind: 'comment',
    actorDid: actor,
    groupDid: '',
    subjectUri: 'at://x',
    preview,
    createdAt: now(),
  });

  test('a person keeps their newest 500 notifications, however many arrive', async () => {
    const flooded = 'did:plc:flooded';
    await user(flooded);
    for (let batch = 0; batch < 6; batch++) {
      await index.notify(Array.from({ length: 100 }, (_, i) => item(flooded, `n${batch * 100 + i}`)));
    }
    const c = client(flooded);
    const kept = await settled(watch(c, 'my_notifications', [500]), 500);
    const previews = new Set(kept.map((n) => n.preview));
    expect(previews.has('n599')).toBe(true);
    expect(previews.has('n100')).toBe(true);
    expect(previews.has('n99')).toBe(false);
    // One more pushes out exactly the oldest.
    await index.notify([item(flooded, 'n600')]);
    const after = await watch(c, 'my_notifications', [500]).until((r) => r.some((n) => n.preview === 'n600'));
    expect(after.length).toBe(500);
    expect(after.some((n) => n.preview === 'n100')).toBe(false);
    c.close();
  });

  test('notify skips the actor, pages by limit, pushes, and marks read', async () => {
    await user(me);
    const pushed: bigint[] = [];
    const stop = index.onNotification((row) => {
      if (row.recipientDid === me) pushed.push(row.id);
    });
    await index.notify([item(me, 'a'), item(actor, 'self'), item(me, 'b')]);
    await index.notify([{ ...item(me, 'c'), postUri: 'at://the-post' }]);
    const c = client(me);
    const all = await settled(watch(c, 'my_notifications', [50]), 3);
    expect(all.every((n) => n.readAt === 0)).toBe(true);
    // A notification about a comment carries the post it is under; the rest carry none.
    expect(all.map((n) => [n.preview, n.postUri]).sort()).toEqual([['a', ''], ['b', ''], ['c', 'at://the-post']]);
    const newest = await settled(watch(c, 'my_notifications', [2]), 2);
    expect(newest.map((n) => n.preview).sort()).toEqual(['b', 'c']);
    await until(() => pushed.length, (n) => n === 3, 'onNotification');

    const middle = all.map((n) => n.id).sort((x, y) => (x < y ? -1 : 1))[1]!;
    await c.call('mark_notifications_read', { upToId: middle });
    const after = await watch(c, 'my_notifications', [50]).until((r) => r.filter((n) => n.readAt > 0).length === 2);
    expect(after.find((n) => n.preview === 'c')!.readAt).toBe(0);
    stop();
    c.close();
  });
});

describe('notification settings', () => {
  const groupDid = 'did:plc:settingsgroup';
  const actor = 'did:plc:settingsactor';
  const note = (recipientDid: string, kind: string, preview: string) => ({
    recipientDid,
    kind,
    actorDid: actor,
    groupDid,
    subjectUri: 'at://x/space.dogpark.post/1',
    preview,
    createdAt: now(),
  });

  test('my_notify_settings hands out only the caller\'s own rows, and the index caches them', async () => {
    const a = 'did:plc:settingsa';
    const b = 'did:plc:settingsb';
    await user(a);
    await user(b);
    await index.setNotifySetting(a, 'group', groupDid, '{"posts":"push"}', now());
    await index.setNotifySetting(a, 'chat', 'chat-1', '{"push":false}', now());
    await index.setNotifySetting(b, 'group', groupDid, '{"posts":"app"}', now());
    expect(index.getNotifySetting(a, 'group', groupDid)?.settings).toBe('{"posts":"push"}');
    expect(index.getNotifySetting(a, 'event', 'at://none')).toBeUndefined();
    const ca = client(a);
    const rows = await settled(watch(ca, 'my_notify_settings', []), 2);
    expect(rows.every((r) => r.did === a)).toBe(true);
    expect(rows.map((r) => r.id).sort()).toEqual([`${a}#chat#chat-1`, `${a}#group#${groupDid}`]);
    ca.close();
  });

  test('off stores nothing, app stores without a push, push does both', async () => {
    const off = 'did:plc:settingsoff';
    const app = 'did:plc:settingsapp';
    const push = 'did:plc:settingspush';
    for (const d of [off, app, push]) await user(d);
    await index.setNotifySetting(off, 'group', groupDid, '{"comments":"off"}', now());
    await index.setNotifySetting(app, 'group', groupDid, '{"comments":"app"}', now());
    const pushed: string[] = [];
    const stop = index.onNotification((row) => {
      if (row.groupDid === groupDid) pushed.push(row.recipientDid);
    });
    await index.notify([note(off, 'comment', 'o'), note(app, 'comment', 'a'), note(push, 'comment', 'p')]);
    // A kind no setting covers is kept and pushed whatever the group setting says.
    await index.notify([note(off, 'roleChanged', 'r')]);
    const seen = async (did: string, n: number) => {
      const c = client(did);
      const rows = await settled(watch(c, 'my_notifications', [50]), n);
      c.close();
      return rows.map((r) => r.preview).sort();
    };
    expect(await seen(off, 1)).toEqual(['r']);
    expect(await seen(app, 1)).toEqual(['a']);
    expect(await seen(push, 1)).toEqual(['p']);
    await until(() => pushed.length, (n) => n === 2, 'onNotification');
    await Bun.sleep(150);
    expect(pushed.sort()).toEqual([off, push].sort());
    stop();
  });

  test('a setting set back to the defaults is deleted', async () => {
    const d = 'did:plc:settingsreset';
    await user(d);
    await index.setNotifySetting(d, 'event', 'at://e/1', '{"updates":"off"}', now());
    const c = client(d);
    const w = watch(c, 'my_notify_settings', []);
    await settled(w, 1);
    await index.setNotifySetting(d, 'event', 'at://e/1', '', now());
    await settled(w, 0);
    expect(index.getNotifySetting(d, 'event', 'at://e/1')).toBeUndefined();
    c.close();
  });
});

// ---- Profile ---------------------------------------------------------------------------------

describe('profile', () => {
  test('the API stores the public key and backup (no client reducer does); subscribeUsers filters by DID', async () => {
    const me = 'did:plc:keyholder';
    await user(me, false);
    await user('did:plc:neighbour');
    const c = client(me);
    await until(() => c.status(), (s) => s === 'connected', 'connect');
    // A key is replaced through the API, which asks for a fresh sign-in first. The module offers
    // a signed-in client no way to do it.
    expect(await Bun.file(new URL('./generated/set_e2ee_key_reducer.ts', import.meta.url)).exists()).toBe(false);
    await index.putUser({ ...index.getUser(me)!, e2eePublicKey: 'pub-key', updatedAt: now() });
    await index.putUserPrivate({ did: me, zip: '', zipUpdatedAt: 0, onboarded: true, keyBackup: '{"v":1}', location: '' });
    await until(() => index.getUser(me), (u) => u.e2eePublicKey === 'pub-key', 'public key');
    expect(index.getUserPrivate(me)?.keyBackup).toBe('{"v":1}');
    await watch(c, 'my_profile', []).until((r) => r[0]?.keyBackup === '{"v":1}');

    let users: { did: string; e2eePublicKey: string }[] | undefined;
    let others: { did: string }[] | undefined;
    c.subscribeUsers([me], (rows) => (users = rows));
    c.subscribeUsers(['did:plc:neighbour'], (rows) => (others = rows));
    await until(() => users, (r) => r.length === 1, 'users');
    await until(() => others, (r) => r.length === 1, 'others');
    expect(users![0]!.e2eePublicKey).toBe('pub-key');
    expect(others![0]!.did).toBe('did:plc:neighbour');
    c.close();
  });
});
