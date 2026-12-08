/**
 * Secrets that must not leave the device in the clear: the session token and the encrypted-chat
 * private key. iOS keeps them in the Keychain (this device only, after first unlock); Android
 * encrypts them with an AES-256-GCM key held in the Android Keystore and stores the ciphertext in
 * private SharedPreferences.
 */
export interface SecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}
export declare const secureStorage: SecureStorage;
