/**
 * Billing for Plus, through Coinflow subscriptions. `Billing` is provider-neutral; this file is its
 * one implementation. A plan changes only on a verified webhook, our own cancellation, or the
 * periodic recheck against Coinflow's subscriber list; a payment page's "success" never does.
 *
 * What Coinflow does not provide, and how we stand in for it (docs/communities.md has more):
 * - No cancel-at-period-end: `cancel` cancels at Coinflow at once and we keep Plus until the paid
 *   period ends (`period_end`, from `nextPaymentAt`).
 * - No plan switching or card update: a community subscribes again once its period has ended.
 * - No event IDs: a delivery is deduplicated on a key made from its content.
 * - Webhooks can be lost: `recheck` lists the subscribers of our two plans and corrects us. It never
 *   downgrades anyone on an error or an answer it does not understand.
 *
 * Never two live subscriptions for one community: a second one that appears is cancelled at once.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { applyPlanOf, CommunityError, type BillingRow, type BillingState, type CommunityService, type Tx } from './communities.ts';

const DAY = 24 * 60 * 60 * 1000;

// --- Configuration ---------------------------------------------------------------------------

export interface BillingConfig {
  env: 'sandbox' | 'prod';
  merchantId: string;
  apiKey: string;
  /** Webhook validation keys; more than one while a key is being rotated. */
  webhookKeys: readonly string[];
  /** Coinflow plan codes for Plus. */
  planMonth: string;
  planYear: string;
}

/**
 * Reads `COINFLOW_ENV`, `COINFLOW_MERCHANT_ID`, `COINFLOW_API_KEY`, `COINFLOW_WEBHOOK_KEYS`
 * (comma separated), `COINFLOW_PLAN_MONTH` and `COINFLOW_PLAN_YEAR`. Null, so billing is off, when
 * any is missing or `COINFLOW_ENV` is neither `sandbox` nor `prod`.
 */
export function billingConfigFromEnv(env: Record<string, string | undefined>): BillingConfig | null {
  const get = (k: string) => (env[k] ?? '').trim();
  const mode = get('COINFLOW_ENV');
  const webhookKeys = get('COINFLOW_WEBHOOK_KEYS').split(',').map((k) => k.trim()).filter(Boolean);
  const c = {
    merchantId: get('COINFLOW_MERCHANT_ID'),
    apiKey: get('COINFLOW_API_KEY'),
    planMonth: get('COINFLOW_PLAN_MONTH'),
    planYear: get('COINFLOW_PLAN_YEAR')
  };
  if ((mode !== 'sandbox' && mode !== 'prod') || webhookKeys.length === 0 || Object.values(c).some((v) => !v)) return null;
  return { env: mode, webhookKeys, ...c };
}

const ENDPOINTS = {
  sandbox: { api: 'https://api-sandbox.coinflow.cash/api', messageOrigin: 'https://sandbox.coinflow.cash' },
  prod: { api: 'https://api.coinflow.cash/api', messageOrigin: 'https://coinflow.cash' }
} as const;

// --- Webhook signatures ----------------------------------------------------------------------

/**
 * Retries are not documented to be signed again and run for 18 to 36 hours, so a signature up to
 * 48 hours old is accepted; replays are harmless because deliveries are deduplicated.
 */
export const SIGNATURE_MAX_AGE_S = 48 * 60 * 60;
export const SIGNATURE_MAX_SKEW_S = 5 * 60;

/** Checks `Coinflow-Signature: t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. */
export function verifyCoinflowSignature(rawBody: string, header: string | null, keys: readonly string[], nowSeconds: number): boolean {
  if (!header || keys.length === 0) return false;
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't' && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) v1.push(v.toLowerCase());
  }
  if (t === null || v1.length === 0) return false;
  if (t > nowSeconds + SIGNATURE_MAX_SKEW_S || t < nowSeconds - SIGNATURE_MAX_AGE_S) return false;
  for (const key of keys) {
    const expected = createHmac('sha256', key).update(`${t}.${rawBody}`, 'utf8').digest();
    for (const sig of v1) if (timingSafeEqual(expected, Buffer.from(sig, 'hex'))) return true;
  }
  return false;
}

/** Signs a body as Coinflow does. For tests and local tools only. */
export function signCoinflowPayload(rawBody: string, key: string, timestamp: number): string {
  return `t=${timestamp},v1=${createHmac('sha256', key).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`;
}

// --- The interface ---------------------------------------------------------------------------

export type WebhookOutcome =
  | 'applied'
  | 'duplicate'
  | 'stale'
  | 'ignored'
  | 'duplicate-subscription'
  | 'unknown-community'
  | 'bad-signature'
  | 'bad-payload'
  | 'disabled';

export interface BillingStatus {
  state: BillingState;
  interval: 'month' | 'year' | null;
  /** Paid through (ms). */
  periodEnd: number | null;
  /** While past due: when Plus stops applying. */
  graceEndsAt: number | null;
  /** Whether `checkout` would make a link now; if not until a date, that date. */
  checkout: 'available' | 'subscribed' | { after: number };
}

export interface Billing {
  enabled: boolean;
  /**
   * A checkout link for Plus, to show in an iframe on the platform site (`messageOrigin` is where
   * its success message comes from). Refused while a subscription is live (`already-subscribed`)
   * or paid through a date (`resubscribe-after`, `detail.after`).
   */
  checkout(communityId: string, input: { interval: 'month' | 'year'; email?: string }): Promise<{ url: string; messageOrigin: string }>;
  /** Stops renewal. Plus lasts to the end of the paid period; a past-due community drops to free now. */
  cancel(communityId: string): Promise<BillingStatus>;
  /** The raw body, byte for byte, and the `Coinflow-Signature` header. Answer with `status`. */
  webhook(rawBody: string, signature: string | null): Promise<{ status: number; outcome: WebhookOutcome }>;
  state(communityId: string): BillingStatus;
  /** From a timer (hourly is plenty): retries cancellations, ends lapsed periods, corrects state from Coinflow. */
  recheck(): Promise<{ ok: boolean; changed: number; reason?: string }>;
}

export interface BillingOptions {
  /** Null (or any setting missing): billing is off, plans are set by a site admin. */
  config: BillingConfig | null;
  fetch?: typeof fetch;
  /** Where work that must not hold up a webhook's answer goes. Default: run it, log failures. */
  background?: (work: Promise<unknown>) => void;
}

// --- Validation helpers ----------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length < 256 ? v : null);
const time = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CHARGEBACK_LOST = new Set([
  'Card Payment Chargeback Lost',
  'PayPal Payment Chargeback Lost',
  'Venmo Payment Chargeback Lost',
  'ACH Chargeback'
]);

/** What one event or one subscriber row says about a subscription. */
interface Observation {
  subscriptionId: string;
  /** Paid: a first payment or a renewal went through. Failed: a renewal did not. Ended: no more renewals. */
  status: 'paid' | 'failed' | 'ended';
  planCode: string;
  customerId: string | null;
  nextPaymentAt: number | null;
  at: number;
}

// --- Implementation --------------------------------------------------------------------------

export function createBilling(service: CommunityService, opts: BillingOptions): Billing {
  const { db, now, log } = service.core;
  const applyPlan = applyPlanOf(service.core);
  const config = opts.config;
  const enabled = config !== null;
  const doFetch = opts.fetch ?? fetch;
  const background = opts.background ?? ((p) => void p.catch((err) => log('billing: background work failed', { error: String(err) })));
  const codes = new Map<string, 'month' | 'year'>(config ? [[config.planMonth, 'month'], [config.planYear, 'year']] : []);

  function requireOn(): BillingConfig {
    if (!config) throw new CommunityError('billing-disabled', 'Billing is not configured here.');
    return config;
  }

  async function api(method: 'GET' | 'POST' | 'PATCH', path: string, init: { body?: unknown; userId?: string } = {}): Promise<unknown> {
    const c = requireOn();
    const res = await doFetch(`${ENDPOINTS[c.env].api}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        authorization: c.apiKey,
        ...(init.userId ? { 'x-coinflow-auth-user-id': init.userId } : {}),
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(10_000)
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Coinflow ${method} ${path.replace(/\/[^/]{16,}$/, '/…')} answered ${res.status}`);
    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`Coinflow ${method} answered something that is not JSON`);
    }
  }

  // --- State transitions (inside a transaction, with the billing row locked) ---

  async function lockRow(tx: Tx, cid: string): Promise<BillingRow & { checkoutGeneration: number }> {
    await tx`INSERT INTO community_billing (community_id, updated_at) VALUES (${cid}, ${new Date(now())}) ON CONFLICT DO NOTHING`;
    const [r] = await tx`SELECT * FROM community_billing WHERE community_id = ${cid} FOR UPDATE`;
    return {
      communityId: cid,
      customerId: r!.customerId,
      subscriptionId: r!.subscriptionId,
      state: r!.state,
      billingInterval: r!.billingInterval,
      periodEnd: r!.periodEnd ? r!.periodEnd.getTime() : null,
      pastDueSince: r!.pastDueSince ? r!.pastDueSince.getTime() : null,
      lastEventAt: Number(r!.lastEventAt),
      checkoutGeneration: r!.checkoutGeneration
    };
  }

  function isLive(b: BillingRow): boolean {
    if (!b.subscriptionId) return false;
    if (b.state === 'active' || b.state === 'past_due') return true;
    return b.state === 'cancelling' && (b.periodEnd ?? 0) > now();
  }

  async function setPlan(tx: Tx, cid: string, plan: 'plus' | 'free', featuresEndedAt?: number) {
    // A self-hosted install's plan is never touched by billing.
    if (service.core.row(cid)?.plan === 'selfhost') return;
    await applyPlan(tx, cid, plan, featuresEndedAt);
  }

  async function queueCancel(tx: Tx, cid: string, subscriptionId: string, reason: string) {
    await tx`
      INSERT INTO billing_cancellations (subscription_id, community_id, reason, requested_at)
      VALUES (${subscriptionId}, ${cid}, ${reason}, ${new Date(now())})
      ON CONFLICT (subscription_id) DO NOTHING
    `;
  }

  /** Plus ends now (or ended at `featuresEndedAt`); the subscription is no longer ours to follow. */
  async function endNow(tx: Tx, cid: string, featuresEndedAt: number) {
    await tx`
      UPDATE community_billing SET state = 'cancelled', subscription_id = NULL, past_due_since = NULL,
             checkout_generation = checkout_generation + 1, updated_at = ${new Date(now())}
       WHERE community_id = ${cid}
    `;
    await setPlan(tx, cid, 'free', featuresEndedAt);
  }

  function estimateEnd(from: number, interval: 'month' | 'year'): number {
    const d = new Date(from);
    if (interval === 'year') d.setUTCFullYear(d.getUTCFullYear() + 1);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d.getTime();
  }

  async function observe(tx: Tx, cid: string, o: Observation): Promise<WebhookOutcome> {
    const interval = codes.get(o.planCode);
    if (!interval) return 'ignored';
    const b = await lockRow(tx, cid);
    if (o.at < b.lastEventAt) return 'stale';
    const touched = async () => {
      await tx`UPDATE community_billing SET last_event_at = ${Math.max(o.at, b.lastEventAt)}, updated_at = ${new Date(now())} WHERE community_id = ${cid}`;
    };

    if (o.subscriptionId !== b.subscriptionId) {
      // Another subscription than the one we follow: only a paid one matters, and only if it is not
      // one we cancelled ourselves.
      if (o.status !== 'paid') return 'ignored';
      const [ours] = await tx`SELECT 1 AS x FROM billing_cancellations WHERE subscription_id = ${o.subscriptionId}`;
      if (ours) return 'ignored';
      if (isLive(b)) {
        await queueCancel(tx, cid, o.subscriptionId, 'duplicate');
        log('billing: a second subscription appeared and is being cancelled; refund its first payment by hand', { communityId: cid });
        return 'duplicate-subscription';
      }
      await tx`
        UPDATE community_billing SET subscription_id = ${o.subscriptionId}, customer_id = coalesce(${o.customerId}, customer_id),
               plan_code = ${o.planCode}, state = 'active', billing_interval = ${interval},
               period_end = ${new Date(o.nextPaymentAt ?? estimateEnd(o.at, interval))}, past_due_since = NULL
         WHERE community_id = ${cid}
      `;
      await touched();
      await setPlan(tx, cid, 'plus');
      return 'applied';
    }

    switch (o.status) {
      case 'paid': {
        const periodEnd = Math.max(o.nextPaymentAt ?? 0, b.periodEnd ?? 0) || estimateEnd(o.at, interval);
        if (b.state === 'cancelling') {
          // Charged after we cancelled (the cancellation had not reached Coinflow yet): they paid,
          // so they have the period; the queued cancellation stops the next one.
          await tx`UPDATE community_billing SET period_end = ${new Date(periodEnd)} WHERE community_id = ${cid}`;
        } else {
          await tx`
            UPDATE community_billing SET state = 'active', past_due_since = NULL, period_end = ${new Date(periodEnd)},
                   billing_interval = ${interval}, plan_code = ${o.planCode}
             WHERE community_id = ${cid}
          `;
          await setPlan(tx, cid, 'plus');
        }
        break;
      }
      case 'failed':
        if (b.state !== 'active') return 'ignored';
        await tx`UPDATE community_billing SET state = 'past_due', past_due_since = ${new Date(o.at)} WHERE community_id = ${cid}`;
        break;
      case 'ended':
        if (b.state === 'active' && (b.periodEnd ?? 0) > now()) {
          await tx`UPDATE community_billing SET state = 'cancelling' WHERE community_id = ${cid}`;
        } else if (b.state === 'active') {
          await endNow(tx, cid, b.periodEnd ?? now());
        } else if (b.state === 'past_due') {
          await endNow(tx, cid, Math.min(now(), (b.pastDueSince ?? now()) + 14 * DAY));
        } else {
          return 'ignored';
        }
        break;
    }
    await touched();
    return 'applied';
  }

  // --- Cancellations at Coinflow, outside any webhook ---

  async function runCancellations(only?: string): Promise<boolean> {
    if (!config) return true;
    const rows = only
      ? await db`SELECT subscription_id FROM billing_cancellations WHERE subscription_id = ${only} AND done_at IS NULL`
      : await db`SELECT subscription_id FROM billing_cancellations WHERE done_at IS NULL AND attempts < 200 ORDER BY requested_at LIMIT 50`;
    let allDone = true;
    for (const r of rows) {
      const id = r.subscriptionId as string;
      try {
        await api('PATCH', `/merchant/subscription/subscribers/${encodeURIComponent(id)}`);
        await db`UPDATE billing_cancellations SET done_at = ${new Date(now())}, attempts = attempts + 1 WHERE subscription_id = ${id}`;
      } catch (err) {
        allDone = false;
        await db`UPDATE billing_cancellations SET attempts = attempts + 1 WHERE subscription_id = ${id}`;
        log('billing: cancelling at Coinflow failed; will retry', { error: String(err) });
      }
    }
    return allDone;
  }

  /** A cancelled subscription's paid period has ended: Plus ends, recorded so it shows everywhere. */
  async function finishLapsed(): Promise<number> {
    const due = await db`
      SELECT community_id FROM community_billing WHERE state = 'cancelling' AND (period_end IS NULL OR period_end <= ${new Date(now())})
    `;
    for (const r of due) {
      await db.begin(async (tx) => {
        const b = await lockRow(tx, r.communityId);
        if (b.state === 'cancelling' && (b.periodEnd ?? 0) <= now()) await endNow(tx, r.communityId, b.periodEnd ?? now());
      });
    }
    return due.length;
  }

  function status(cid: string): BillingStatus {
    const b = service.core.billing(cid);
    if (!b) return { state: 'none', interval: null, periodEnd: null, graceEndsAt: null, checkout: 'available' };
    const interval = b.billingInterval === 'month' || b.billingInterval === 'year' ? b.billingInterval : null;
    const lapsed = b.state === 'cancelling' && (b.periodEnd ?? 0) <= now();
    return {
      state: lapsed ? 'cancelled' : b.state,
      interval,
      periodEnd: b.periodEnd,
      graceEndsAt: b.state === 'past_due' && b.pastDueSince !== null ? b.pastDueSince + 14 * DAY : null,
      checkout:
        b.state === 'active' ? 'subscribed' : b.state === 'cancelling' && !lapsed ? { after: b.periodEnd! } : 'available'
    };
  }

  async function findCommunity(tx: Tx, data: Obj, subscriptionId: string | null): Promise<string | null> {
    const infos = [data.webhookInfo, isObj(data.subscription) ? data.subscription.webhookInfo : null];
    const candidates = [
      ...infos.map((i) => (isObj(i) ? str(i.community_id) : null)),
      str(data.customerId),
      str(data.rawCustomerId)
    ];
    for (const id of candidates) if (id && UUID.test(id) && service.core.row(id)) return id;
    if (!subscriptionId) return null;
    const [r] = await tx`SELECT community_id FROM community_billing WHERE subscription_id = ${subscriptionId}`;
    return (r?.communityId as string | undefined) ?? null;
  }

  return {
    enabled,

    async checkout(cid, input) {
      const c = requireOn();
      if (!service.byId(cid)) throw new CommunityError('not-found', 'No such community.');
      if (input.interval !== 'month' && input.interval !== 'year') throw new CommunityError('invalid', 'interval is month or year.');
      await finishLapsed();
      await service.core.refresh();
      const st = status(cid);
      if (st.checkout === 'subscribed') {
        throw new CommunityError('already-subscribed', 'This community already has Plus. To switch between monthly and yearly, cancel; Plus lasts to the end of what was paid, then subscribe again.');
      }
      if (typeof st.checkout === 'object') {
        throw new CommunityError('resubscribe-after', 'Plus is paid through a date; subscribe again from then.', { after: st.checkout.after });
      }
      // A failing subscription is cancelled at Coinflow, and confirmed, before a new one can start:
      // otherwise Coinflow's own retry of the old one could charge them twice.
      const generation = await db.begin(async (tx) => {
        const b = await lockRow(tx, cid);
        if (b.state === 'past_due' && b.subscriptionId) {
          await queueCancel(tx, cid, b.subscriptionId, 'replaced');
          await tx`UPDATE community_billing SET subscription_id = NULL, checkout_generation = checkout_generation + 1 WHERE community_id = ${cid}`;
          return b.checkoutGeneration + 1;
        }
        return b.checkoutGeneration;
      });
      await service.core.refresh();
      // Every cancellation for this community must be confirmed first, including one left over
      // from an earlier try that failed.
      const open = await db`SELECT subscription_id FROM billing_cancellations WHERE community_id = ${cid} AND done_at IS NULL`;
      for (const r of open) {
        if (!(await runCancellations(r.subscriptionId as string))) {
          throw new CommunityError('conflict', 'Could not stop the earlier subscription at Coinflow. Try again in a minute.');
        }
      }
      const answer = await api('POST', '/checkout/link', {
        userId: cid,
        body: {
          planCode: input.interval === 'year' ? c.planYear : c.planMonth,
          ...(input.email ? { email: input.email } : {}),
          webhookInfo: { community_id: cid },
          // The same for two tabs opened at once, so Coinflow takes one purchase; new for each
          // subscription after that.
          idempotencyKey: `dogpark-${cid}-${generation}`
        }
      });
      const link = isObj(answer) && typeof answer.link === 'string' && answer.link.length < 8192 ? answer.link : null;
      let url: URL;
      try {
        url = new URL(link ?? '');
      } catch {
        throw new Error('Coinflow answered a checkout without a link.');
      }
      if (url.protocol !== 'https:' || !(url.hostname === 'coinflow.cash' || url.hostname.endsWith('.coinflow.cash'))) {
        throw new Error('Coinflow answered a checkout link on an unexpected host.');
      }
      return { url: url.toString(), messageOrigin: ENDPOINTS[c.env].messageOrigin };
    },

    async cancel(cid) {
      requireOn();
      const toCancel = await db.begin(async (tx) => {
        const b = await lockRow(tx, cid);
        if (!b.subscriptionId || (b.state !== 'active' && b.state !== 'past_due')) {
          throw new CommunityError('invalid', 'There is no subscription to cancel.');
        }
        await queueCancel(tx, cid, b.subscriptionId, 'requested');
        if (b.state === 'past_due') await endNow(tx, cid, now());
        else if ((b.periodEnd ?? 0) > now()) await tx`UPDATE community_billing SET state = 'cancelling' WHERE community_id = ${cid}`;
        else await endNow(tx, cid, now());
        return b.subscriptionId;
      });
      await service.core.refresh();
      // Best effort now; the recheck retries until Coinflow confirms. A renewal that slips through
      // meanwhile extends what they have paid for (see `observe`).
      await runCancellations(toCancel);
      return status(cid);
    },

    async webhook(rawBody, signature) {
      if (!config) return { status: 404, outcome: 'disabled' };
      if (!verifyCoinflowSignature(rawBody, signature, config.webhookKeys, Math.floor(now() / 1000))) {
        return { status: 400, outcome: 'bad-signature' };
      }
      let event: unknown;
      try {
        event = JSON.parse(rawBody);
      } catch {
        return { status: 400, outcome: 'bad-payload' };
      }
      if (!isObj(event) || !str(event.eventType) || time(event.created) === null || !isObj(event.data)) {
        return { status: 400, outcome: 'bad-payload' };
      }
      const type = str(event.eventType)!;
      const at = time(event.created)!;
      const data = event.data;
      const sub = isObj(data.subscription) ? data.subscription : null;
      const subject =
        str(data.refundId) ?? str(data.chargebackId) ?? str(data.id) ?? str(data.subscriptionId) ?? (sub ? str(sub._id) : null) ?? '';
      // No event ID is sent, so a delivery is known by what it says.
      const key = createHash('sha256').update(JSON.stringify([type, subject, event.created])).digest('hex');

      const outcome = (await db.begin(async (tx) => {
        const [fresh] = await tx`
          INSERT INTO billing_events (key, type, created_at, received_at) VALUES (${key}, ${type}, ${new Date(at)}, ${new Date(now())})
          ON CONFLICT (key) DO NOTHING RETURNING key
        `;
        if (!fresh) return 'duplicate' as const;
        const result = await handle(tx, type, at, data, sub);
        await tx`UPDATE billing_events SET outcome = ${result} WHERE key = ${key}`;
        return result;
      })) as WebhookOutcome;

      if (outcome !== 'duplicate') log('billing: coinflow event', { type, outcome });
      if (outcome === 'applied' || outcome === 'duplicate-subscription') {
        await service.core.refresh();
        // Calls to Coinflow wait until after the answer: it must come within five seconds.
        background(runCancellations());
      }
      return { status: 200, outcome };
    },

    state: status,

    async recheck() {
      const c = config;
      if (!c) return { ok: true, changed: 0 };
      await runCancellations();
      let changed = await finishLapsed();
      // What we are about to read is true as of now, not of when the reading ends: an event created
      // while we read is newer than the answer and must not be taken for an old one.
      const t = now();
      // Read everything first; any failure or surprise stops here, having changed nothing more.
      let subscribers: Obj[];
      try {
        const plans = await api('GET', '/merchant/subscription/plans');
        if (!Array.isArray(plans)) throw new Error('plans is not a list');
        const ids: string[] = [];
        for (const code of codes.keys()) {
          const p = plans.find((x) => isObj(x) && x.code === code);
          const id = isObj(p) ? str(p.id) ?? str(p._id) : null;
          if (!id) throw new Error(`no plan with code ${code}`);
          ids.push(id);
        }
        subscribers = [];
        for (const id of ids) {
          const list = await api('GET', `/merchant/subscription/plans/${encodeURIComponent(id)}/subscribers`);
          if (!Array.isArray(list) || !list.every(isObj)) throw new Error('subscribers is not a list');
          subscribers.push(...(list as Obj[]));
        }
      } catch (err) {
        log('billing: recheck could not read Coinflow; nothing changed', { error: String(err) });
        if (changed) await service.core.refresh();
        return { ok: false, changed, reason: String(err) };
      }

      for (const s of subscribers) {
        const subscriptionId = str(s.id);
        const customer = str(s.customerId);
        const planCode = str(s.planCode);
        const st = str(s.status);
        if (!subscriptionId || !customer || !planCode || !st || !UUID.test(customer) || !service.core.row(customer)) continue;
        const kind = st === 'Active' ? 'paid' : st === 'Failed' ? 'failed' : ['Canceled', 'Expired', 'Concluded', 'Blocked'].includes(st) ? 'ended' : null;
        // A status we do not know changes nothing.
        if (!kind) continue;
        const before = service.core.billing(customer);
        const result = await db.begin((tx) =>
          observe(tx, customer, { subscriptionId, status: kind, planCode, customerId: customer, nextPaymentAt: time(s.nextPaymentAt), at: t })
        );
        if (result === 'applied' || result === 'duplicate-subscription') {
          await service.core.refresh();
          const after = service.core.billing(customer);
          if (before?.state !== after?.state || before?.subscriptionId !== after?.subscriptionId) changed++;
        }
      }
      // A community we think is live that Coinflow did not list is left alone: absence is not proof.
      await service.core.refresh();
      background(runCancellations());
      return { ok: true, changed };
    }
  };

  async function handle(tx: Tx, type: string, at: number, data: Obj, sub: Obj | null): Promise<WebhookOutcome> {
    if (type === 'Subscription Created' || type === 'Subscription Failure' || type === 'Subscription Canceled' || type === 'Subscription Expired') {
      const subscriptionId = str(data.subscriptionId);
      const planCode = str(data.planCode);
      if (!subscriptionId || !planCode) return 'bad-payload';
      const cid = await findCommunity(tx, data, subscriptionId);
      if (!cid) return 'unknown-community';
      const status = type === 'Subscription Created' ? 'paid' : type === 'Subscription Failure' ? 'failed' : 'ended';
      return observe(tx, cid, { subscriptionId, status, planCode, customerId: str(data.customerId), nextPaymentAt: null, at });
    }
    if (type === 'Settled' && sub) {
      const subscriptionId = str(sub._id);
      const planCode = isObj(sub.plan) ? str(sub.plan.code) : null;
      if (!subscriptionId || !planCode) return 'bad-payload';
      const cid = await findCommunity(tx, data, subscriptionId);
      if (!cid) return 'unknown-community';
      return observe(tx, cid, { subscriptionId, status: 'paid', planCode, customerId: str(data.customerId), nextPaymentAt: time(sub.nextPaymentAt), at });
    }
    if (CHARGEBACK_LOST.has(type)) {
      // The money for the period was taken back: the subscription is cancelled and Plus ends now.
      // Nothing is deleted; only the free plan's limits apply to new things.
      const cid = await findCommunity(tx, data, null);
      if (!cid) return 'unknown-community';
      const b = await lockRow(tx, cid);
      if (!b.subscriptionId || b.state === 'none' || b.state === 'cancelled') return 'ignored';
      await queueCancel(tx, cid, b.subscriptionId, 'chargeback');
      await endNow(tx, cid, now());
      return 'applied';
    }
    // Everything else (authorizations, declines, refunds, chargebacks opened or won, names we do not
    // know) is acknowledged and changes nothing: the lifecycle events above carry the state.
    return 'ignored';
  }
}
