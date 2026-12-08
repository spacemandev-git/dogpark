/** Push routes: the VAPID key for browsers, and registering and removing this device. */

import { PUSH_PLATFORMS, type PushDeviceRequest } from '@dogpark/shared';
import { Hono } from 'hono';
import type { AppEnv, AuthMiddleware, Deps } from '../context.ts';
import { invalid } from '../errors.ts';
import { readJson } from '../http/validate.ts';
import { APNS_TOKEN, parseWebSubscription } from './transports.ts';

/** Oldest devices beyond this are dropped: phones get replaced and browsers cleared. */
export const MAX_DEVICES_PER_PERSON = 10;
const TOKEN_MAX = 4096;

/**
 * Hosts browser push services use. The server sends to the endpoint a client gives it, so an
 * arbitrary endpoint would let anyone make the API post to any URL.
 */
const WEB_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return WEB_PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export function createPushRoutes(deps: Deps, auth: AuthMiddleware): Hono<AppEnv> {
  const { index, secrets, config, now } = deps;
  const app = new Hono<AppEnv>();

  app.get('/api/push/config', auth.requireViewer, (c) => {
    const web = Boolean(config.push.vapidPublicKey && config.push.vapidPrivateKey);
    return c.json({ vapidPublicKey: web ? config.push.vapidPublicKey : '' });
  });

  app.post('/api/push/devices', auth.requireViewer, async (c) => {
    const body = (await readJson(c)).data as Partial<PushDeviceRequest>;
    const platform = body.platform;
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!platform || !(PUSH_PLATFORMS as readonly string[]).includes(platform)) throw invalid('Say which kind of device this is.');
    if (!token || token.length > TOKEN_MAX) throw invalid('The push token is missing or too long.');
    if (platform === 'web') {
      const subscription = parseWebSubscription(token);
      if (!subscription) throw invalid('This browser sent a push subscription Dog Park cannot use.');
      if (!isAllowedPushEndpoint(subscription.endpoint)) throw invalid("This browser's push service is not supported.");
    } else if (!APNS_TOKEN.test(token) && !/^[A-Za-z0-9_:.-]{20,4096}$/.test(token)) {
      throw invalid('The push token is not valid.');
    }

    const did = c.var.viewer.did;
    const id = secrets.hash(token);
    const at = now();
    const mine = index.listPushDevices(did);
    const existing = mine.find((d) => d.id === id);
    // Re-registering the same token (or moving it from another account on a shared device) updates it in place.
    await index.putPushDevice({ id, did, platform, token, createdAt: existing?.createdAt ?? at, lastSeenAt: at });
    const others = mine.filter((d) => d.id !== id).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    for (const stale of others.slice(MAX_DEVICES_PER_PERSON - 1)) await index.deletePushDevice(stale.id);
    return c.json({ ok: true as const });
  });

  app.delete('/api/push/devices', auth.requireViewer, async (c) => {
    const token = c.req.query('token') ?? '';
    if (!token) throw invalid('Say which device to remove.');
    const id = secrets.hash(token);
    // Only the person's own device: a token alone must not unregister someone else.
    if (index.listPushDevices(c.var.viewer.did).some((d) => d.id === id)) await index.deletePushDevice(id);
    return c.json({ ok: true as const });
  });

  return app;
}
