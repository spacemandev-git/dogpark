/**
 * The three ways a push leaves Dog Park: Web Push (VAPID), Firebase Cloud Messaging (HTTP v1) and
 * Apple Push Notification service (token auth over HTTP/2). Each sits behind `PushTransport` so
 * the service can be tested with fakes, and each answers a `DeliveryResult` instead of throwing.
 *
 * APNs needs HTTP/2, which Bun's `fetch` does not speak; Bun's `node:http2` client does, so that
 * transport keeps one HTTP/2 session open and reconnects when it closes.
 */

import http2 from 'node:http2';
import { SignJWT, importPKCS8 } from 'jose';
import { generateRequestDetails } from 'web-push';

export interface PushMessage {
  title: string;
  body: string;
  /** Path inside the app to open, such as `/chats/abc`. */
  url: string;
  /** Pushes with the same tag replace one another on the device. */
  tag: string;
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

// ----- FCM ---------------------------------------------------------------------------------------

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri: string;
}

export function parseServiceAccount(json: string): ServiceAccount {
  let value: Partial<ServiceAccount>;
  try {
    value = JSON.parse(json) as Partial<ServiceAccount>;
  } catch {
    throw new Error('FCM_SERVICE_ACCOUNT is not valid JSON.');
  }
  for (const key of ['project_id', 'client_email', 'private_key'] as const) {
    if (typeof value[key] !== 'string' || !value[key]) throw new Error(`FCM_SERVICE_ACCOUNT has no ${key}.`);
  }
  return {
    project_id: value.project_id!,
    client_email: value.client_email!,
    private_key: value.private_key!.replace(/\\n/g, '\n'),
    token_uri: typeof value.token_uri === 'string' && value.token_uri ? value.token_uri : 'https://oauth2.googleapis.com/token',
  };
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FCM_TOKEN = /^[A-Za-z0-9_:.-]{20,4096}$/;

export function createFcmTransport(
  serviceAccountJson: string,
  options: { endpoint?: string; fetch?: typeof fetch } = {},
): PushTransport {
  const account = parseServiceAccount(serviceAccountJson);
  const endpoint = options.endpoint ?? 'https://fcm.googleapis.com';
  const fetchImpl = options.fetch ?? fetch;
  let cached: { token: string; expiresAt: number } | null = null;
  let pending: Promise<string> | null = null;

  async function accessToken(): Promise<string> {
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    // One exchange at a time, however many pushes are waiting for it.
    pending ??= (async () => {
      try {
        const key = await importPKCS8(account.private_key, 'RS256');
        const assertion = await new SignJWT({ scope: FCM_SCOPE })
          .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
          .setIssuer(account.client_email)
          .setSubject(account.client_email)
          .setAudience(account.token_uri)
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(key);
        const res = await fetchImpl(account.token_uri, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const json = (await res.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown };
        if (!res.ok || typeof json.access_token !== 'string') throw new Error(`Google token exchange answered ${res.status}.`);
        const ttl = typeof json.expires_in === 'number' ? json.expires_in * 1000 : 3_600_000;
        cached = { token: json.access_token, expiresAt: Date.now() + ttl };
        return json.access_token;
      } finally {
        pending = null;
      }
    })();
    return pending;
  }

  return {
    async send(token, message) {
      if (!FCM_TOKEN.test(token)) return { ok: false, gone: true, retryable: false, reason: 'Not an FCM token.' };
      let bearer: string;
      try {
        bearer = await accessToken();
      } catch (error) {
        return failure(0, (error as Error).message);
      }
      const tag = message.tag.slice(0, 64);
      const body = {
        message: {
          token,
          notification: { title: message.title, body: message.body },
          data: { url: message.url, tag },
          android: { collapse_key: tag, priority: 'high', ttl: `${TTL_SECONDS}s`, notification: { tag } },
          apns: {
            headers: { 'apns-collapse-id': tag, 'apns-expiration': String(Math.floor(Date.now() / 1000) + TTL_SECONDS) },
            payload: { aps: { 'thread-id': tag, sound: 'default' } },
          },
        },
      };
      let res: Response;
      try {
        res = await fetchImpl(`${endpoint}/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        return failure(0, `Network error: ${(error as Error).message}`);
      }
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: true };
      }
      const json = (await res.json().catch(() => ({}))) as {
        error?: { status?: string; message?: string; details?: { errorCode?: string }[] };
      };
      const code = json.error?.details?.find((d) => d.errorCode)?.errorCode ?? json.error?.status ?? '';
      const text = json.error?.message ?? '';
      if (res.status === 401) {
        // The access token was revoked or expired early: fetch a new one on the retry.
        cached = null;
        return { ok: false, gone: false, retryable: true, reason: 'FCM rejected the access token.' };
      }
      const gone =
        code === 'UNREGISTERED' ||
        code === 'SENDER_ID_MISMATCH' ||
        (res.status === 404 && code !== 'NOT_FOUND_PROJECT') ||
        (code === 'INVALID_ARGUMENT' && /registration token/i.test(text));
      return failure(res.status, `FCM answered ${res.status} ${code}.`, gone, retryAfter(res.headers.get('retry-after')));
    },
  };
}

// ----- APNs --------------------------------------------------------------------------------------

export interface ApnsOptions {
  key: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  production: boolean;
  /** Overrides the Apple host, for tests. */
  origin?: string;
}

/** APNs device tokens are hex. Anything else is an FCM token. */
export const APNS_TOKEN = /^[0-9a-fA-F]{64,200}$/;
/** Apple refuses a provider token older than an hour and throttles refreshes more often than every 20 minutes. */
const APNS_JWT_TTL_MS = 50 * 60_000;
const APNS_GONE = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic', 'ExpiredToken']);

export function createApnsTransport(options: ApnsOptions): PushTransport {
  const origin = options.origin ?? (options.production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
  const pem = options.key.replace(/\\n/g, '\n');
  let session: http2.ClientHttp2Session | null = null;
  let jwt: { token: string; at: number } | null = null;

  async function providerToken(): Promise<string> {
    if (jwt && Date.now() - jwt.at < APNS_JWT_TTL_MS) return jwt.token;
    const key = await importPKCS8(pem, 'ES256');
    const token = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: options.keyId }).setIssuer(options.teamId).setIssuedAt().sign(key);
    jwt = { token, at: Date.now() };
    return token;
  }

  function connection(): http2.ClientHttp2Session {
    if (session && !session.closed && !session.destroyed) return session;
    const s = http2.connect(origin);
    // An idle connection is dropped by either side; the next send opens a new one.
    const forget = () => {
      if (session === s) session = null;
    };
    s.on('error', forget);
    s.on('close', forget);
    s.on('goaway', forget);
    s.unref?.();
    session = s;
    return s;
  }

  function request(path: string, headers: Record<string, string>, body: string): Promise<{ status: number; body: string; headers: http2.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
      let stream: http2.ClientHttp2Stream;
      try {
        stream = connection().request({ ':method': 'POST', ':path': path, ...headers });
      } catch (error) {
        reject(error);
        return;
      }
      let status = 0;
      let responseHeaders: http2.IncomingHttpHeaders = {};
      let text = '';
      const timer = setTimeout(() => {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        reject(new Error('APNs did not answer in time.'));
      }, REQUEST_TIMEOUT_MS);
      stream.setEncoding('utf8');
      stream.on('response', (h) => {
        responseHeaders = h;
        status = Number(h[':status'] ?? 0);
      });
      stream.on('data', (chunk: string) => {
        if (text.length < 4096) text += chunk;
      });
      stream.on('end', () => {
        clearTimeout(timer);
        resolve({ status, body: text, headers: responseHeaders });
      });
      stream.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      stream.end(body);
    });
  }

  return {
    async send(token, message) {
      if (!APNS_TOKEN.test(token)) return { ok: false, gone: true, retryable: false, reason: 'Not an APNs token.' };
      const payload = JSON.stringify({
        aps: { alert: { title: message.title, body: message.body }, sound: 'default', 'thread-id': message.tag.slice(0, 64) },
        url: message.url,
      });
      let res: Awaited<ReturnType<typeof request>>;
      try {
        res = await request(
          `/3/device/${token}`,
          {
            authorization: `bearer ${await providerToken()}`,
            'apns-topic': options.bundleId,
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-collapse-id': message.tag.slice(0, 64),
            'apns-expiration': String(Math.floor(Date.now() / 1000) + TTL_SECONDS),
          },
          payload,
        );
      } catch (error) {
        session?.destroy();
        session = null;
        return failure(0, `APNs connection failed: ${(error as Error).message}`);
      }
      if (res.status === 200) return { ok: true };
      let reason = '';
      try {
        reason = String((JSON.parse(res.body) as { reason?: unknown }).reason ?? '');
      } catch {
        // No JSON body.
      }
      if (res.status === 403 && (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken')) {
        jwt = null;
        return { ok: false, gone: false, retryable: true, reason: `APNs: ${reason}` };
      }
      const gone = res.status === 410 || APNS_GONE.has(reason);
      const after = res.headers['retry-after'];
      return failure(res.status, `APNs answered ${res.status} ${reason}.`, gone, retryAfter(Array.isArray(after) ? after[0] : after));
    },
    close() {
      session?.close();
      session = null;
    },
  };
}
