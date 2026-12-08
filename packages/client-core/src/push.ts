/** Push notifications: registering and unregistering this device with the API. */

import type { Platform } from './platform.ts';
import type { Session } from './session.ts';

const PUSH_TOKEN_KEY = 'dogpark.pushToken';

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

  /** Unregisters this device. Call before signing out so the next person on it gets no pushes. */
  async unregister(): Promise<void> {
    const token = await this.platform.storage.get(PUSH_TOKEN_KEY);
    if (!token) return;
    try {
      await this.session.api.call('DELETE /api/push/devices', { query: { token } });
    } finally {
      await this.platform.storage.remove(PUSH_TOKEN_KEY);
    }
  }

  /** Whether this device has registered (as far as this device knows). */
  async isRegistered(): Promise<boolean> {
    return (await this.platform.storage.get(PUSH_TOKEN_KEY)) !== null;
  }
}
