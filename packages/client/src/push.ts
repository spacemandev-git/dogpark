/** Push notifications: registering and unregistering this device with the API. */

import type { Platform } from './platform.ts';
import type { Session } from './session.ts';

/**
 * Where this device keeps the token it registered (plain storage). The site's own sign-out forms
 * read it too (`src/lib/components/site/sign-out.ts`), without loading this package.
 */
export const PUSH_TOKEN_KEY = 'dogpark.pushToken';

export class Push {
  constructor(
    private readonly platform: Platform,
    private readonly session: Session,
  ) {}

  /**
   * Asks for permission, gets the device token and registers it. Answers false if the person
   * refused or the platform has no push.
   */
  async register(): Promise<boolean> {
    const vapidPublicKey = this.platform.pushPlatform === 'web' ? (await this.session.api.call('GET /api/push/config')).vapidPublicKey : '';
    const token = await this.platform.registerPush({ vapidPublicKey });
    if (!token) return false;
    await this.session.api.call('POST /api/push/devices', { body: { platform: this.platform.pushPlatform, token } });
    await this.platform.storage.set(PUSH_TOKEN_KEY, token);
    return true;
  }

  /**
   * For a device that registered before: registers its current token again, and drops the old one
   * if the platform replaced it (browsers renew push subscriptions, FCM rotates tokens). Call it
   * only where permission was already given: `registerPush` asks when it was not.
   */
  async refresh(): Promise<void> {
    const previous = await this.platform.storage.get(PUSH_TOKEN_KEY);
    if (previous === null) return;
    const vapidPublicKey = this.platform.pushPlatform === 'web' ? (await this.session.api.call('GET /api/push/config')).vapidPublicKey : '';
    const token = await this.platform.registerPush({ vapidPublicKey });
    if (!token) return;
    await this.session.api.call('POST /api/push/devices', { body: { platform: this.platform.pushPlatform, token } });
    await this.platform.storage.set(PUSH_TOKEN_KEY, token);
    if (token !== previous) await this.session.api.call('DELETE /api/push/devices', { query: { token: previous } }).catch(() => {});
  }

  /**
   * Unregisters this device. Call before signing out so the next person on it gets no pushes. Tells
   * the server to forget the device (while the session still works), and ends the subscription on
   * the device itself whatever the server said, so a token the server kept stops working anyway.
   */
  async unregister(): Promise<void> {
    const token = await this.platform.storage.get(PUSH_TOKEN_KEY);
    try {
      if (token) await this.session.api.call('DELETE /api/push/devices', { query: { token } });
    } finally {
      if (token) await this.platform.storage.remove(PUSH_TOKEN_KEY);
      await this.platform.unregisterPush?.();
    }
  }

  /** Whether this device has registered (as far as this device knows). */
  async isRegistered(): Promise<boolean> {
    return (await this.platform.storage.get(PUSH_TOKEN_KEY)) !== null;
  }
}
