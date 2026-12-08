/** iOS secure storage: the Keychain, through @nativescript/secure-storage (SAMKeychain). */

import { SecureStorage as Keychain } from '@nativescript/secure-storage';
import type { SecureStorage } from './secure-storage.d.ts';

const SERVICE = 'space.dogpark.app';
let keychain: Keychain | null = null;
// kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly is the plugin's default: never in backups, never synced.

function store(): Keychain {
  if (!keychain) {
    keychain = new Keychain();
    // Keychain items outlive the app: deleted and installed again, it would open signed in with the
    // old session and chat key. Android forgets both with the app, and so should iOS. The plugin
    // marks its first run in the app's settings, which are deleted with the app; its own
    // clearAllOnFirstRun clears only its default service, not ours.
    if (keychain.isFirstRunSync()) keychain.removeAllSync({ service: SERVICE });
  }
  return keychain;
}

export const secureStorage: SecureStorage = {
  async get(key) {
    const value = await store().get({ service: SERVICE, key });
    return typeof value === 'string' ? value : null;
  },
  async set(key, value) {
    if (!(await store().set({ service: SERVICE, key, value }))) throw new Error('Could not save to the Keychain.');
  },
  async remove(key) {
    await store().remove({ service: SERVICE, key });
  },
};
