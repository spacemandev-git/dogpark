/**
 * Billing through Coinflow, with Coinflow faked behind the injected fetch: only verified, first-seen
 * deliveries change a plan, in any order; never two live subscriptions; cancelling keeps what was
 * paid for; and the recheck corrects lost webhooks without ever downgrading on an error.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { billingConfigFromEnv, createBilling, signCoinflowPayload, verifyCoinflowSignature, type Billing, type BillingConfig } from './billing.ts';
import { createCommunities, PAST_DUE_GRACE_MS, type CommunityService } from './communities.ts';
import { createProvisioner } from './provisioning.ts';
import { createTestDb, fakeClock, FakeGroupHost, type TestDb } from './testing.ts';

const DAY = 24 * 60 * 60 * 1000;
const KEY = 'validation-key-new';
const config: BillingConfig = {
  env: 'sandbox',
  merchantId: 'dogpark',
  apiKey: 'api-key',
  webhookKeys: ['validation-key-old', KEY],
  planMonth: 'plus-month',
  planYear: 'plus-year'
};

/** Coinflow's merchant API, as far as we use it. */
class FakeCoinflow {
  calls: { method: string; path: string; headers: Record<string, string>; body: unknown }[] = [];
  down = false;
  failCancel = false;
  plans = [
    { id: 'p-month', code: 'plus-month', name: 'Plus', interval: 'Monthly', amount: { cents: 2000, currency: 'USD' }, active: true },
    { id: 'p-year', code: 'plus-year', name: 'Plus', interval: 'Yearly', amount: { cents: 20000, currency: 'USD' }, active: true }
  ];
  subscribers: Record<string, object[]> = { 'p-month': [], 'p-year': [] };

  fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api/, '');
    const call = { method: init.method ?? 'GET', path, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null };
    this.calls.push(call);
    if (this.down) throw new TypeError('fetch failed');
    if (call.method === 'POST' && path === '/checkout/link') {
      return Response.json({ link: `https://sandbox-merchant.coinflow.cash/purchase-v2/dogpark?t=${this.calls.length}` });
    }
    if (call.method === 'PATCH' && path.startsWith('/merchant/subscription/subscribers/')) {
      return this.failCancel ? new Response('nope', { status: 502 }) : new Response('', { status: 200 });
    }
    if (path === '/merchant/subscription/plans') return Response.json(this.plans);
    const m = path.match(/^\/merchant\/subscription\/plans\/([^/]+)\/subscribers$/);
    if (m) return Response.json(this.subscribers[m[1]!] ?? []);
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;

  cancels() {
    return this.calls.filter((c) => c.method === 'PATCH').map((c) => c.path.split('/').pop());
  }
}

let t: TestDb;
let svc: CommunityService;
let billing: Billing;
const coinflow = new FakeCoinflow();
const clock = fakeClock();
const pending: Promise<unknown>[] = [];
const settle = async () => {
  await Promise.allSettled(pending.splice(0));
};

beforeAll(async () => {
  t = await createTestDb('billing');
  svc = await createCommunities({ db: t.sql, platformHost: 'dogpark.space', platformOrigin: 'https://dogpark.space', now: clock.now });
  billing = createBilling(svc, { config, fetch: coinflow.fetch, background: (p) => pending.push(p) });
});
afterAll(() => t.drop());

let n = 0;
async function community() {
  const { community } = await svc.create({ slug: `billed-${++n}`, name: 'Billed', accent: '#ffc6ff', createdBy: `did:plc:payer${n}` });
  await createProvisioner(svc, { host: new FakeGroupHost(), serviceDid: 'did:web:dogpark.space' }).advance(community.id);
  return community.id;
}

const iso = (ms = clock.now()) => new Date(ms).toISOString();
const lifecycle = (type: string, cid: string, sub: string, at = clock.now(), plan = 'plus-month') => ({
  eventType: type,
  category: 'Subscription',
  created: iso(at),
  data: { planCode: plan, subscriptionId: sub, customerId: cid, amount: { cents: 2000, currency: 'USD' }, interval: 'Monthly', webhookInfo: { community_id: cid } }
});
const settled = (cid: string, sub: string, nextPaymentAt: number, at = clock.now()) => ({
  eventType: 'Settled',
  category: 'Purchase',
  created: iso(at),
  data: {
    id: `pay-${sub}-${at}`,
    webhookInfo: { community_id: cid },
    customerId: cid,
    subscription: { _id: sub, status: 'Active', nextPaymentAt: iso(nextPaymentAt), plan: { code: 'plus-month', interval: 'Monthly' }, webhookInfo: { community_id: cid } }
  }
});

const nowSec = () => Math.floor(clock.now() / 1000);
function send(event: object, opts: { key?: string; at?: number } = {}) {
  const body = JSON.stringify(event);
  return billing.webhook(body, signCoinflowPayload(body, opts.key ?? KEY, opts.at ?? nowSec()));
}
const plan = (cid: string) => svc.byId(cid)!.plan;
const storage = (cid: string) => svc.limits.of(cid).storageBytes;
const PLUS_STORAGE = 50 * 1024 ** 3;
const FREE_STORAGE = 5 * 1024 ** 3;

describe('signatures', () => {
  const body = '{"eventType":"Settled"}';
  const now = 1_800_000_000;
  test.each([
    ['the current key', signCoinflowPayload(body, KEY, now), true],
    ['the key being rotated out', signCoinflowPayload(body, 'validation-key-old', now), true],
    ['47 hours old (a retry)', signCoinflowPayload(body, KEY, now - 47 * 3600), true],
    ['49 hours old', signCoinflowPayload(body, KEY, now - 49 * 3600), false],
    ['6 minutes in the future', signCoinflowPayload(body, KEY, now + 360), false],
    ['another key', signCoinflowPayload(body, 'someone-else', now), false],
    ['another body', signCoinflowPayload('{"eventType":"Refund"}', KEY, now), false],
    ['the key itself, as the Authorization variant sends it', KEY, false],
    ['nothing', null, false]
  ])('%s -> %p', (_label, header, ok) => {
    expect(verifyCoinflowSignature(body, header, config.webhookKeys, now)).toBe(ok);
  });

  test('any setting missing turns billing off, and then nothing offers to take money', async () => {
    const env = {
      COINFLOW_ENV: 'prod', COINFLOW_MERCHANT_ID: 'm', COINFLOW_API_KEY: 'k', COINFLOW_WEBHOOK_KEYS: 'a, b',
      COINFLOW_PLAN_MONTH: 'pm', COINFLOW_PLAN_YEAR: 'py'
    };
    expect(billingConfigFromEnv(env)?.webhookKeys).toEqual(['a', 'b']);
    for (const k of Object.keys(env)) expect(billingConfigFromEnv({ ...env, [k]: '' })).toBeNull();
    const off = createBilling(svc, { config: null });
    expect(off.enabled).toBe(false);
    await expect(off.checkout(await community(), { interval: 'month' })).rejects.toMatchObject({ code: 'billing-disabled' });
    expect(await off.webhook('{}', null)).toEqual({ status: 404, outcome: 'disabled' });
  });
});

describe('webhooks', () => {
  test('the same delivery three times at once is applied once', async () => {
    const cid = await community();
    const event = lifecycle('Subscription Created', cid, 'sub-dup');
    const results = await Promise.all([send(event), send(event), send(event)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['applied', 'duplicate', 'duplicate']);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(plan(cid)).toBe('plus');
  });

  test('out of order: a renewal that arrives after the cancellation does not undo it', async () => {
    const cid = await community();
    const t0 = clock.now();
    await send(lifecycle('Subscription Created', cid, 'sub-ooo', t0));
    await send(lifecycle('Subscription Canceled', cid, 'sub-ooo', t0 + 2000));
    expect(billing.state(cid).state).toBe('cancelling');
    expect((await send(settled(cid, 'sub-ooo', t0 + 60 * DAY, t0 + 1000))).outcome).toBe('stale');
    // Plus to the end of the month that was paid for, then free.
    expect(storage(cid)).toBe(PLUS_STORAGE);
    clock.advance(32 * DAY);
    expect(storage(cid)).toBe(FREE_STORAGE);
    expect(billing.state(cid).checkout).toBe('available');
  });

  test('unknown event names and other plans are acknowledged and change nothing', async () => {
    const cid = await community();
    expect(await send({ eventType: 'subscription.cancelled', created: iso(), data: { subscriptionId: 'x' } })).toEqual({ status: 200, outcome: 'ignored' });
    expect(await send(lifecycle('Subscription Created', cid, 'sub-other', clock.now(), 'someone-elses-plan'))).toEqual({ status: 200, outcome: 'ignored' });
    expect(plan(cid)).toBe('free');
  });

  test('never two live subscriptions: a second one is cancelled at Coinflow', async () => {
    const cid = await community();
    await send(lifecycle('Subscription Created', cid, 'sub-first'));
    expect((await send(lifecycle('Subscription Created', cid, 'sub-second'))).outcome).toBe('duplicate-subscription');
    await settle();
    expect(coinflow.cancels()).toContain('sub-second');
    expect(svc.core.billing(cid)!.subscriptionId).toBe('sub-first');
  });

  test('a renewal that fails keeps Plus for 14 days; one that recovers keeps it', async () => {
    const cid = await community();
    await send(lifecycle('Subscription Created', cid, 'sub-fail'));
    clock.advance(31 * DAY);
    await send(lifecycle('Subscription Failure', cid, 'sub-fail'));
    expect(billing.state(cid).state).toBe('past_due');
    clock.advance(PAST_DUE_GRACE_MS - DAY);
    expect(storage(cid)).toBe(PLUS_STORAGE);
    clock.advance(2 * DAY);
    expect(storage(cid)).toBe(FREE_STORAGE);
    expect(svc.byId(cid)!.status).toBe('active');
    await send(settled(cid, 'sub-fail', clock.now() + 30 * DAY));
    expect(billing.state(cid).state).toBe('active');
    expect(storage(cid)).toBe(PLUS_STORAGE);
  });

  test('a chargeback lost ends Plus now and cancels the subscription', async () => {
    const cid = await community();
    await send(lifecycle('Subscription Created', cid, 'sub-cb'));
    const r = await send({
      eventType: 'Card Payment Chargeback Lost',
      category: 'Purchase',
      created: iso(),
      data: { id: 'pay-cb', chargebackId: 'cb1', webhookInfo: { community_id: cid } }
    });
    expect(r.outcome).toBe('applied');
    await settle();
    expect(plan(cid)).toBe('free');
    expect(coinflow.cancels()).toContain('sub-cb');
  });
});

describe('checkout and cancel', () => {
  test('checkout asks Coinflow for a link for this community, once per subscription', async () => {
    const cid = await community();
    const { url, messageOrigin } = await billing.checkout(cid, { interval: 'year', email: 'x@example.org' });
    expect(url).toStartWith('https://sandbox-merchant.coinflow.cash/');
    expect(messageOrigin).toBe('https://sandbox.coinflow.cash');
    const call = coinflow.calls.at(-1)!;
    expect(call.headers['x-coinflow-auth-user-id']).toBe(cid);
    expect(call.headers.authorization).toBe('api-key');
    expect(call.body).toMatchObject({ planCode: 'plus-year', webhookInfo: { community_id: cid } });
    // Two tabs: the same idempotency key, so Coinflow takes one purchase.
    await billing.checkout(cid, { interval: 'year' });
    expect((coinflow.calls.at(-1)!.body as { idempotencyKey: string }).idempotencyKey).toBe((call.body as { idempotencyKey: string }).idempotencyKey);
    expect(plan(cid)).toBe('free');
  });

  test('cancel keeps Plus to the end of the paid period; subscribing again waits for it', async () => {
    const cid = await community();
    await send(lifecycle('Subscription Created', cid, 'sub-cancel'));
    await send(settled(cid, 'sub-cancel', clock.now() + 30 * DAY));
    await expect(billing.checkout(cid, { interval: 'year' })).rejects.toMatchObject({ code: 'already-subscribed' });
    const after = await billing.cancel(cid);
    expect(after.state).toBe('cancelling');
    expect(coinflow.cancels()).toContain('sub-cancel');
    expect(plan(cid)).toBe('plus');
    await expect(billing.checkout(cid, { interval: 'year' })).rejects.toMatchObject({ code: 'resubscribe-after' });
    // Coinflow's own "canceled" for it changes nothing more.
    await send(lifecycle('Subscription Canceled', cid, 'sub-cancel'));
    expect(billing.state(cid).state).toBe('cancelling');
    clock.advance(31 * DAY);
    expect(storage(cid)).toBe(FREE_STORAGE);
    await billing.checkout(cid, { interval: 'year' });
  });

  test('a new card while past due: the failing subscription is cancelled at Coinflow first, or no link', async () => {
    const cid = await community();
    await send(lifecycle('Subscription Created', cid, 'sub-old-card'));
    await send(lifecycle('Subscription Failure', cid, 'sub-old-card'));
    coinflow.failCancel = true;
    await expect(billing.checkout(cid, { interval: 'month' })).rejects.toMatchObject({ code: 'conflict' });
    coinflow.failCancel = false;
    const before = coinflow.calls.length;
    await billing.checkout(cid, { interval: 'month' });
    const order = coinflow.calls.slice(before).map((c) => `${c.method} ${c.path.split('/')[1]}`);
    expect(order).toEqual(['PATCH merchant', 'POST checkout']);
    // Grace continues until the new subscription arrives.
    expect(billing.state(cid).state).toBe('past_due');
    await send(lifecycle('Subscription Created', cid, 'sub-new-card'));
    expect(billing.state(cid).state).toBe('active');
    // A late success of the old one is not adopted.
    expect((await send(settled(cid, 'sub-old-card', clock.now() + 30 * DAY))).outcome).toBe('ignored');
  });
});

describe('recheck', () => {
  test('adopts a subscription whose webhook was lost, and never downgrades on an error or an absence', async () => {
    const lost = await community();
    const known = await community();
    await send(lifecycle('Subscription Created', known, 'sub-known'));

    coinflow.subscribers['p-month'] = [
      { id: 'sub-lost', customerId: lost, merchantId: 'dogpark', email: 'a@b.c', plan: 'Plus', planCode: 'plus-month', status: 'Active', nextPaymentAt: iso(clock.now() + 20 * DAY) }
    ];
    coinflow.down = true;
    expect((await billing.recheck()).ok).toBe(false);
    expect(plan(lost)).toBe('free');
    expect(plan(known)).toBe('plus');

    coinflow.down = false;
    const plans = coinflow.plans;
    coinflow.plans = [plans[0]!];
    expect((await billing.recheck()).ok).toBe(false);
    coinflow.plans = plans;

    const r = await billing.recheck();
    expect(r.ok).toBe(true);
    expect(plan(lost)).toBe('plus');
    // `known` is not in Coinflow's list at all: left alone.
    expect(plan(known)).toBe('plus');

    coinflow.subscribers['p-month'] = [{ ...(coinflow.subscribers['p-month']![0] as object), status: 'Failed' }];
    clock.advance(1000);
    await billing.recheck();
    expect(billing.state(lost).state).toBe('past_due');
    coinflow.subscribers['p-month'] = [];
  });
});
