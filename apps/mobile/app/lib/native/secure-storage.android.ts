/**
 * Android secure storage. Values are encrypted with AES-256-GCM under a key generated inside the
 * Android Keystore (it never leaves secure hardware where the device has it) and the ciphertext is
 * kept in a private SharedPreferences file. @nativescript/secure-storage is not used on Android
 * because it stores through Hawk/Conceal rather than the Keystore.
 */

import { Utils } from '@nativescript/core';
import type { SecureStorage } from './secure-storage.d.ts';

const ALIAS = 'dogpark-secure-storage';
const PREFS = 'dogpark_secure';

function key(): javax.crypto.SecretKey {
  const store = java.security.KeyStore.getInstance('AndroidKeyStore');
  // Java takes null for both; the generated typings do not mark parameters nullable.
  store.load(null!);
  if (!store.containsAlias(ALIAS)) {
    const P = android.security.keystore.KeyProperties;
    const blockModes = Array.create(java.lang.String, 1);
    blockModes[0] = P.BLOCK_MODE_GCM;
    const paddings = Array.create(java.lang.String, 1);
    paddings[0] = P.ENCRYPTION_PADDING_NONE;
    const spec = new android.security.keystore.KeyGenParameterSpec.Builder(ALIAS, P.PURPOSE_ENCRYPT | P.PURPOSE_DECRYPT)
      .setBlockModes(blockModes)
      .setEncryptionPaddings(paddings)
      .setKeySize(256)
      .build();
    const generator = javax.crypto.KeyGenerator.getInstance(P.KEY_ALGORITHM_AES, 'AndroidKeyStore');
    generator.init(spec);
    generator.generateKey();
  }
  return (store.getEntry(ALIAS, null!) as java.security.KeyStore.SecretKeyEntry).getSecretKey();
}

function prefs(): android.content.SharedPreferences {
  return Utils.android.getApplicationContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE);
}

const B64 = android.util.Base64.NO_WRAP;

function encrypt(plain: string): string {
  const cipher = javax.crypto.Cipher.getInstance('AES/GCM/NoPadding');
  cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, key());
  const iv = cipher.getIV();
  const sealed = cipher.doFinal(new java.lang.String(plain).getBytes('UTF-8'));
  return `${android.util.Base64.encodeToString(iv, B64)}.${android.util.Base64.encodeToString(sealed, B64)}`;
}

function decrypt(stored: string): string | null {
  const [iv, sealed] = stored.split('.');
  if (!iv || !sealed) return null;
  const cipher = javax.crypto.Cipher.getInstance('AES/GCM/NoPadding');
  cipher.init(javax.crypto.Cipher.DECRYPT_MODE, key(), new javax.crypto.spec.GCMParameterSpec(128, android.util.Base64.decode(iv, B64)));
  const plain = cipher.doFinal(android.util.Base64.decode(sealed, B64));
  return String(new java.lang.String(plain, 'UTF-8'));
}

export const secureStorage: SecureStorage = {
  async get(name) {
    const stored = prefs().getString(name, null);
    if (!stored) return null;
    try {
      return decrypt(stored);
    } catch {
      // The Keystore key is gone (device restored from backup, or keys reset): the value is unreadable.
      prefs().edit().remove(name).apply();
      return null;
    }
  },
  async set(name, value) {
    if (!prefs().edit().putString(name, encrypt(value)).commit()) throw new Error('Could not save to secure storage.');
  },
  async remove(name) {
    prefs().edit().remove(name).commit();
  },
};
