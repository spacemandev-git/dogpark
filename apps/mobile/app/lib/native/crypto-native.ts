/**
 * What `@dogpark/crypto` needs from the operating system on a phone: Unicode NFKC normalization
 * (this V8 has no ICU, so `String.prototype.normalize` is a no-op and a passphrase would derive a
 * different key here than on the web) and the platform's secure random generator.
 * `installNativeCrypto` must run before anything creates or opens a key.
 */

import { setNormalizer, setRandomSource } from '@dogpark/crypto';
import { fromJavaBytes } from './bytes.ts';

export function nfkc(text: string): string {
  if (__ANDROID__) return String(java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFKC));
  if (__IOS__) return String(NSString.stringWithString(text).precomposedStringWithCompatibilityMapping);
  return text;
}

let secureRandom: java.security.SecureRandom | null = null;

/** Fills `out` from SecureRandom (Android) or SecRandomCopyBytes (iOS). */
export function fillRandom(out: Uint8Array): void {
  if (out.length === 0) return;
  if (__ANDROID__) {
    secureRandom ??= new java.security.SecureRandom();
    const bytes = Array.create('byte', out.length);
    secureRandom.nextBytes(bytes);
    out.set(fromJavaBytes(bytes));
    return;
  }
  if (__IOS__) {
    // NativeScript iOS passes a typed array as a pointer to its bytes, so the generator fills `out` directly.
    if (SecRandomCopyBytes(kSecRandomDefault, out.length, out) !== 0) throw new Error('The secure random generator failed.');
    return;
  }
  throw new Error('No secure random generator on this platform.');
}

export function installNativeCrypto(): void {
  setNormalizer(nfkc);
  setRandomSource(fillRandom);
}
