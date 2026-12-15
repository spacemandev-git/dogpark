/**
 * `connectRealtime` against a scripted hub (a `fetch` that answers the three realtime routes from
 * memory): callers asking for the same rows share one server subscription, removals go ahead of
 * additions, and a 429 on a subscription batch is waited out. What the real hub does with each is
 * tested against it in the webapp (`src/lib/server/social/hub/bounds.test.ts`).
 */

import { afterEach, expect, test } from 'bun:test';
import { REALTIME_PATHS, connectRealtime, decodeWire, encodeWire, sseEvent, type RealtimeClient, type SubscriptionSpec } from './index.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, what: string, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!ok()) {
    if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
    await sleep(5);
  }
}

interface Batch {
  add: SubscriptionSpec[];
  remove: string[];
}

/** A hub in memory: answers every subscription with one row naming its ID. */
function scriptedHub(options: { subscriptions?: (batch: Batch, n: number) => Response | null } = {}) {
  const batches: Batch[] = [];
  let streams = 0;
  let push: ((text: string) => void) | null = null;
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    if (input.endsWith(REALTIME_PATHS.stream)) {
      streams++;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          push = (text) => controller.enqueue(encoder.encode(text));
          push(sseEvent('hello', encodeWire({ connectionId: `c${streams}`, heartbeatMs: 60_000 })));
          init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    const batch = decodeWire(String(init.body)) as Batch;
    batches.push(batch);
    const scripted = options.subscriptions?.(batch, batches.length);
    if (scripted) return scripted;
    const subs = batch.add.map((spec) => ({ id: spec.id, rows: [{ id: spec.id }] }));
    if (subs.length > 0) push?.(sseEvent('rows', encodeWire({ subs })));
    return Response.json({ refused: [] });
  };
  return { fetch, batches, streams: () => streams };
}

const clients: RealtimeClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});
function connect(hub: ReturnType<typeof scriptedHub>): RealtimeClient {
  const c = connectRealtime({ baseUrl: 'http://hub.test', fetch: hub.fetch, retryMinMs: 10, retryMaxMs: 20 });
  clients.push(c);
  return c;
}

test('callers asking for the same rows share one server subscription, and each gets them', async () => {
  const hub = scriptedHub();
  const c = connect(hub);
  const got: unknown[][] = [];
  c.subscribe('group_posts', ['g', 20], (rows) => void got.push(rows));
  c.subscribe('group_posts', ['g', 20], (rows) => void got.push(rows));
  // Past the most a view returns, every limit is the same set.
  c.subscribe('group_posts', ['g', 500], (rows) => void got.push(rows));
  c.subscribe('group_posts', ['g', 900], (rows) => void got.push(rows));
  c.subscribeUsers(['did:b', 'did:a'], (rows) => void got.push(rows));
  c.subscribeUsers(['did:a', 'did:b', 'did:a'], (rows) => void got.push(rows));
  await until(() => got.length === 6, 'six deliveries');
  const added = hub.batches.flatMap((b) => b.add);
  expect(added).toHaveLength(3);
  // A caller that arrives once the rows are in gets them without another server subscription.
  let late: unknown[] | null = null;
  c.subscribe('group_posts', ['g', 20], (rows) => (late = rows));
  await until(() => late !== null, 'the late caller');
  expect(hub.batches.flatMap((b) => b.add)).toHaveLength(3);
});

test('the server subscription is removed only when its last caller unsubscribes', async () => {
  const hub = scriptedHub();
  const c = connect(hub);
  let n = 0;
  const one = c.subscribe('my_chats', [], () => void n++);
  const two = c.subscribe('my_chats', [], () => void n++);
  await until(() => n === 2, 'both delivered');
  one();
  await sleep(20);
  expect(hub.batches.flatMap((b) => b.remove)).toEqual([]);
  two();
  await until(() => hub.batches.flatMap((b) => b.remove).length === 1, 'the removal');
});

test('every removal is sent ahead of every addition, however many there are', async () => {
  const hub = scriptedHub();
  const c = connect(hub);
  let delivered = 0;
  const offs = Array.from({ length: 1_100 }, (_, i) => c.subscribeUsers([`did:old${i}`], () => void delivered++));
  await until(() => delivered === 1_100, 'the first set', 5000);
  const before = hub.batches.length;
  // In one tick: drop everything and ask for a new set, some of it the same rows as before.
  for (const off of offs) off();
  for (let i = 0; i < 300; i++) c.subscribeUsers([`did:old${i}`], () => undefined);
  await until(() => hub.batches.slice(before).reduce((n, b) => n + b.add.length, 0) === 300, 'the new set');
  const after = hub.batches.slice(before);
  const firstAdd = after.findIndex((b) => b.add.length > 0);
  const lastRemove = after.findLastIndex((b) => b.remove.length > 0);
  expect(after.reduce((n, b) => n + b.remove.length, 0)).toBe(1_100);
  // The hub applies a batch's removals before its additions, so sharing a batch is fine.
  expect(firstAdd).toBeGreaterThanOrEqual(lastRemove);
  for (const b of after) {
    expect(b.remove.length).toBeLessThanOrEqual(1_024);
    expect(b.add.length).toBeLessThanOrEqual(256);
  }
});

test('a 429 on a subscription batch is waited out, not retried on the short backoff', async () => {
  const hub = scriptedHub({
    subscriptions: (_batch, n) => (n === 1 ? Response.json({ error: 'RateLimited', message: 'Slow down.' }, { status: 429, headers: { 'Retry-After': '1' } }) : null),
  });
  const c = connect(hub);
  let rows: unknown[] | null = null;
  c.subscribe('my_profile', [], (r) => (rows = r));
  await until(() => hub.batches.length === 1, 'the refused batch');
  await sleep(500);
  // The stream was given up and not yet opened again, though the backoff is 10-20 ms.
  expect(hub.streams()).toBe(1);
  expect(c.status()).toBe('disconnected');
  expect(rows).toBeNull();
});
