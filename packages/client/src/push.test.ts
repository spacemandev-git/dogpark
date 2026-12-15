// Push registration on a device: registering, and keeping the server's copy of the token current.
import { describe, expect, test } from 'bun:test';
import { Push } from './push.ts';
import type { Session } from './session.ts';
import { createFakePlatform } from './testing/fake-platform.ts';

function setup(token: string) {
  const calls: { route: string; options?: unknown }[] = [];
  const platform = createFakePlatform({ handler: () => ({ body: {} }) });
  platform.registerPush = () => Promise.resolve(token);
  const session = {
    api: {
      call: (route: string, options?: unknown) => {
        calls.push({ route, options });
        return Promise.resolve(route === 'GET /api/push/config' ? { vapidPublicKey: 'key' } : { ok: true });
      },
    },
  } as unknown as Session;
  return { platform, calls, push: new Push(platform, session) };
}

describe('Push.refresh', () => {
  test('does nothing on a device that never registered', async () => {
    const { push, calls } = setup('t1');
    await push.refresh();
    expect(calls).toEqual([]);
  });

  test('registers the same token again, and removes nothing', async () => {
    const { push, calls, platform } = setup('t1');
    await platform.storage.set('dogpark.pushToken', 't1');
    await push.refresh();
    expect(calls.map((c) => c.route).filter((r) => r !== 'GET /api/push/config')).toEqual(['POST /api/push/devices']);
  });

  test('replaces a token the platform renewed', async () => {
    const { push, calls, platform } = setup('t2');
    await platform.storage.set('dogpark.pushToken', 't1');
    await push.refresh();
    const writes = calls.filter((c) => c.route !== 'GET /api/push/config');
    expect(writes.map((c) => c.route)).toEqual(['POST /api/push/devices', 'DELETE /api/push/devices']);
    expect(writes[1]!.options).toEqual({ query: { token: 't1' } });
    expect(await platform.storage.get('dogpark.pushToken')).toBe('t2');
  });
});

describe('Push.unregister', () => {
  test('tells the server to forget this device, then ends the subscription on the device', async () => {
    const { push, calls, platform } = setup('t1');
    const order: string[] = [];
    platform.unregisterPush = async () => {
      order.push(`unsubscribed after ${calls.length} call(s)`);
    };
    await platform.storage.set('dogpark.pushToken', 't1');
    await push.unregister();
    expect(calls).toEqual([{ route: 'DELETE /api/push/devices', options: { query: { token: 't1' } } }]);
    expect(order).toEqual(['unsubscribed after 1 call(s)']);
    expect(await platform.storage.get('dogpark.pushToken')).toBeNull();
  });

  test('ends the subscription on the device even when the server could not be told', async () => {
    const platform = createFakePlatform({ handler: () => ({ body: {} }) });
    let unsubscribed = false;
    platform.unregisterPush = async () => {
      unsubscribed = true;
    };
    const session = { api: { call: () => Promise.reject(new Error('offline')) } } as unknown as Session;
    await platform.storage.set('dogpark.pushToken', 't1');
    await expect(new Push(platform, session).unregister()).rejects.toThrow('offline');
    expect(unsubscribed).toBe(true);
    expect(await platform.storage.get('dogpark.pushToken')).toBeNull();
  });

  test('a device with no token it knows of still ends any subscription it has', async () => {
    const { push, calls, platform } = setup('t1');
    let unsubscribed = false;
    platform.unregisterPush = async () => {
      unsubscribed = true;
    };
    await push.unregister();
    expect(calls).toEqual([]);
    expect(unsubscribed).toBe(true);
  });
});
