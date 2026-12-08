/** Store lifecycles: subscribe on first listener, unsubscribe on last, sharing, new limits, reconnects. */

import { describe, expect, test } from 'bun:test';
import { writable } from 'svelte/store';
import { RealtimeHub, switchOn, type Loadable, type Paged } from './live.ts';
import { People } from './people.ts';
import { FakeServer } from './testing/fake-realtime.ts';
import type { PostRow } from '@dogpark/stdb';

export const tick = () => new Promise<void>((r) => setTimeout(r, 0));

const G = 'did:plc:group1';
const ME = 'did:plc:me';

function seed(server: FakeServer, posts: number): void {
  server.write((t) => {
    t.group.push({ did: G, handle: 'g.groups.test', name: 'G', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'open', listed: true, zipMode: 'off', zipList: '[]', memberCount: 1, postSeq: posts, createdAt: 1, updatedAt: 1, area: '' });
    t.membership.push({ id: `${G}#${ME}`, groupDid: G, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true });
    for (let i = 1; i <= posts; i++) t.post.push(post(i));
  });
}

function post(seq: number): PostRow {
  return { uri: `at:space/${G}/space.dogpark.board/self/${ME}/space.dogpark.post/p${seq}`, groupDid: G, seq, authorDid: ME, text: `post ${seq}`, facets: '', media: '', embed: '', createdAt: seq * 1000, editedAt: 0, commentCount: 0, hidden: false, poll: '', pollTally: '' };
}

describe('RealtimeHub', () => {
  test('subscribes on the first listener, shares, and unsubscribes on the last', async () => {
    const server = new FakeServer();
    seed(server, 3);
    const hub = new RealtimeHub();
    hub.attach(server.connect(ME));
    const a = hub.view('group_posts', [G, 10]);
    const b = hub.view('group_posts', [G, 10]);
    expect(server.openSubscriptions()).toBe(0);
    const seenA: Loadable<PostRow[]>[] = [];
    const offA = a.subscribe((s) => seenA.push(s));
    expect(seenA[0]!.status).toBe('loading');
    const offB = b.subscribe(() => {});
    expect(server.openSubscriptions('group_posts')).toBe(1);
    await tick();
    expect(seenA.at(-1)!.status).toBe('ready');
    expect(seenA.at(-1)!.data.length).toBe(3);
    offA();
    expect(server.openSubscriptions('group_posts')).toBe(1);
    offB();
    expect(server.openSubscriptions('group_posts')).toBe(0);
    expect(hub.activeCount).toBe(0);
  });

  test('a store subscribed before sign-in starts when the connection arrives, and resets on sign-out', async () => {
    const server = new FakeServer();
    seed(server, 2);
    const hub = new RealtimeHub();
    const states: string[] = [];
    const off = hub.view('my_groups', []).subscribe((s) => states.push(`${s.status}:${s.data.length}`));
    hub.attach(server.connect(ME));
    await tick();
    hub.detach();
    expect(states).toEqual(['loading:0', 'ready:1', 'loading:0']);
    off();
  });

  test('live updates arrive', async () => {
    const server = new FakeServer();
    seed(server, 1);
    const hub = new RealtimeHub();
    hub.attach(server.connect(ME));
    let count = 0;
    const off = hub.view('group_posts', [G, 10]).subscribe((s) => (count = s.data.length));
    await tick();
    expect(count).toBe(1);
    server.write((t) => {
      t.post.push(post(2));
      t.group[0]!.postSeq = 2;
    });
    expect(count).toBe(2);
    off();
  });

  test('recovers after a failed subscription once the connection comes back', async () => {
    const server = new FakeServer();
    seed(server, 2);
    const hub = new RealtimeHub();
    const client = server.connect(ME);
    hub.attach(client);
    client.failNextSubscribe('my_groups', 'boom');
    let last: Loadable<unknown[]> | null = null;
    const off = hub.view('my_groups', []).subscribe((s) => (last = s));
    await tick();
    expect(last!.status).toBe('error');
    expect(last!.error).toBe('boom');
    client.setStatus('disconnected');
    client.setStatus('connected');
    await tick();
    expect(last!.status).toBe('ready');
    expect(last!.data.length).toBe(1);
    off();
  });

  test('re-delivered rows after a reconnect replace the old ones', async () => {
    const server = new FakeServer();
    seed(server, 2);
    const hub = new RealtimeHub();
    const client = server.connect(ME);
    hub.attach(client);
    let rows = 0;
    const off = hub.view('group_posts', [G, 10]).subscribe((s) => (rows = s.data.length));
    await tick();
    client.setStatus('disconnected');
    // Changes made while disconnected arrive with the reconnect.
    server.write((t) => {
      t.post.push(post(3));
      t.group[0]!.postSeq = 3;
    });
    expect(rows).toBe(2);
    client.setStatus('connected');
    expect(rows).toBe(3);
    off();
  });
});

describe('switchOn (load more)', () => {
  test('a new limit subscribes again and keeps showing the old rows until the new ones arrive', async () => {
    const server = new FakeServer();
    seed(server, 30);
    const hub = new RealtimeHub();
    hub.attach(server.connect(ME));
    const limit = writable(10);
    const store = switchOn(limit, (n) => hub.view('group_posts', [G, n]), [] as PostRow[]);
    const seen: Paged<PostRow[]>[] = [];
    const off = store.subscribe((s) => seen.push(s));
    await tick();
    expect(seen.at(-1)!.data.length).toBe(10);
    limit.set(20);
    expect(seen.at(-1)!.loadingMore).toBe(true);
    expect(seen.at(-1)!.data.length).toBe(10);
    expect(server.openSubscriptions('group_posts')).toBe(2);
    await tick();
    expect(seen.at(-1)!.loadingMore).toBe(false);
    expect(seen.at(-1)!.data.length).toBe(20);
    // The smaller window is dropped once the bigger one is in.
    expect(server.openSubscriptions('group_posts')).toBe(1);
    expect(server.subscribeLog().filter((l) => l.view === 'group_posts').map((l) => l.args[1])).toEqual([10, 20]);
    off();
    expect(server.openSubscriptions()).toBe(0);
  });
});

describe('People', () => {
  test('batches DIDs requested in one tick into one subscription and de-duplicates them', async () => {
    const server = new FakeServer();
    server.write((t) => {
      for (const n of [1, 2, 3]) t.user.push({ did: `did:plc:u${n}`, handle: `u${n}.test`, displayName: `User ${n}`, avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 1, updatedAt: 1 });
    });
    const hub = new RealtimeHub();
    hub.attach(server.connect(ME));
    const people = new People(hub);
    const names: string[] = [];
    const off1 = people.person('did:plc:u1').subscribe((p) => p && names.push(p.displayName));
    const off2 = people.many(['did:plc:u1', 'did:plc:u2']).subscribe(() => {});
    const off3 = people.person('did:plc:u2').subscribe(() => {});
    await tick();
    await tick();
    const userSubs = server.subscribeLog().filter((l) => l.view === 'users');
    expect(userSubs.length).toBe(1);
    expect(userSubs[0]!.args).toEqual(['did:plc:u1', 'did:plc:u2']);
    expect(names.at(-1)).toBe('User 1');
    expect(server.openSubscriptions('users')).toBe(1);
    off1();
    off2();
    off3();
    await tick();
    expect(server.openSubscriptions('users')).toBe(0);
    // Cached after release.
    expect(people.cached('did:plc:u2')?.displayName).toBe('User 2');
  });

  test('fetch waits for rows and leaves out people with none', async () => {
    const server = new FakeServer();
    server.write((t) => t.user.push({ did: 'did:plc:u1', handle: 'u1.test', displayName: 'User 1', avatarUrl: '', bio: '', e2eePublicKey: 'k', createdAt: 1, updatedAt: 1 }));
    const hub = new RealtimeHub();
    hub.attach(server.connect(ME));
    const people = new People(hub);
    const rows = await people.fetch(['did:plc:u1', 'did:plc:nobody']);
    expect([...rows.keys()]).toEqual(['did:plc:u1']);
  });
});
