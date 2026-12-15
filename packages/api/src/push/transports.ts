/**
 * How a push leaves the server: Web Push (VAPID). It sits behind `PushTransport` so the service
 * can be tested with fakes, and answers a `DeliveryResult` instead of throwing.
 */

import { generateRequestDetails } from 'web-push';

export interface PushMessage {
  title: string;
  body: string;
  /** Path inside the app to open, such as `/chats/abc`. */
  url: string;
  /** Pushes with the same tag replace one another on the device. */
  tag: string;
  /** The community the push comes from, as the device's app shows it; absent from the platform's site. */
  community?: { name: string; icon: string };
}

export type DeliveryResult =
  | { ok: true }
  | {
      ok: false;
      /** The push service says this token will never work again: forget the device. */
      gone: boolean;
      /** Worth trying again later. */
      retryable: boolean;
      retryAfterMs?: number;
      reason: string;
    };

export interface PushTransport {
  send(token: string, message: PushMessage): Promise<DeliveryResult>;
  close?(): void;
}

const REQUEST_TIMEOUT_MS = 10_000;
/** A device that does not come online within a day does not need yesterday's notification. */
const TTL_SECONDS = 24 * 60 * 60;

const retryAfter = (header: string | null | undefined): number | undefined => {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
};

const failure = (status: number, reason: string, gone = false, retryAfterMs?: number): DeliveryResult => ({
  ok: false,
  gone,
  retryable: !gone && (status === 0 || status === 408 || status === 429 || status >= 500),
  ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  reason,
});

// ----- Web Push ----------------------------------------------------------------------------------

export interface WebSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The serialized `PushSubscription` a browser registers, or null if it is not one. */
export function parseWebSubscription(token: string): WebSubscription | null {
  let value: unknown;
  try {
    value = JSON.parse(token);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== 'string' || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]{8,64}$/.test(keys.auth)) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** A Web Push `Topic` is at most 32 URL-safe base64 characters. */
const topicOf = (tag: string): string => new Bun.CryptoHasher('sha256').update(tag).digest('base64url').slice(0, 32);

export function createWebPushTransport(
  vapid: { publicKey: string; privateKey: string; subject: string },
  fetchImpl: typeof fetch = fetch,
): PushTransport {
  return {
    async send(token, message) {
      const subscription = parseWebSubscription(token);
      if (!subscription) return { ok: false, gone: true, retryable: false, reason: 'Not a web push subscription.' };
      let details: ReturnType<typeof generateRequestDetails>;
      try {
        // Encrypts the payload (aes128gcm) and signs the VAPID JWT; no network.
        details = generateRequestDetails(subscription, JSON.stringify(message), {
          vapidDetails: vapid,
          TTL: TTL_SECONDS,
          urgency: 'normal',
          topic: topicOf(message.tag),
          contentEncoding: 'aes128gcm',
        });
      } catch (error) {
        return { ok: false, gone: true, retryable: false, reason: `Unusable subscription: ${(error as Error).message}` };
      }
      let res: Response;
      try {
        res = await fetchImpl(details.endpoint, {
          method: details.method,
          headers: details.headers as Record<string, string>,
          body: details.body ? new Uint8Array(details.body) : null,
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        return failure(0, `Network error: ${(error as Error).message}`);
      }
      await res.body?.cancel().catch(() => {});
      if (res.status >= 200 && res.status < 300) return { ok: true };
      return failure(res.status, `Push service answered ${res.status}.`, res.status === 404 || res.status === 410, retryAfter(res.headers.get('retry-after')));
    },
  };
}
