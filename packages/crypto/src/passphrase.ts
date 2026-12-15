/**
 * Recovery passphrase rules: Unicode normalization (so the same passphrase typed on different
 * keyboards derives the same key) and a strength check simple enough to explain in one sentence:
 * "use at least 12 characters, and longer is better".
 */

import { utf8Encode } from './bytes.ts';
import { CryptoError } from './errors.ts';

export const PASSPHRASE_MIN_LENGTH = 12;
/** Bounds the work and memory a pasted novel would cost. */
export const PASSPHRASE_MAX_LENGTH = 1024;

export type PassphraseStrength = 'too-short' | 'too-long' | 'repetitive' | 'fair' | 'good' | 'strong';

export interface PassphraseCheck {
  /** Whether a backup may be made with this passphrase. */
  ok: boolean;
  strength: PassphraseStrength;
  /** Length in characters (Unicode code points, after normalization). */
  length: number;
  /** One sentence to show the person. */
  message: string;
}

/**
 * NFKC normalization. If the normalizer is missing or a no-op, the same passphrase would derive a
 * different key on different devices, so this refuses to run rather than silently produce an
 * unrecoverable backup.
 */
export function normalizePassphrase(passphrase: string): string {
  if (typeof passphrase !== 'string') throw new CryptoError('InvalidInput', 'Passphrase must be a string.');
  // U+FB01 (ﬁ ligature) → "fi" and U+FF21 (fullwidth A) → "A" only under compatibility normalization.
  let works = false;
  try {
    works = 'ﬁＡ'.normalize('NFKC') === 'fiA' && 'e\u0301'.normalize('NFKC') === '\u00e9';
  } catch {
    works = false;
  }
  if (!works) {
    throw new CryptoError('Unsupported', 'This device cannot normalize text, so it cannot create or open a key backup.');
  }
  return passphrase.normalize('NFKC');
}

export function passphraseBytes(passphrase: string): Uint8Array {
  return utf8Encode(normalizePassphrase(passphrase));
}

/**
 * Length-based strength check. Length is what actually resists guessing for human-chosen
 * passphrases, and it is the one rule people can follow without a meter: a few unrelated words
 * pass easily. The only other rule refuses a passphrase made of almost one character.
 */
export function checkPassphrase(passphrase: string): PassphraseCheck {
  const normalized = normalizePassphrase(passphrase);
  const chars = [...normalized];
  const length = chars.length;
  const distinct = new Set(chars).size;
  if (length < PASSPHRASE_MIN_LENGTH) {
    return { ok: false, strength: 'too-short', length, message: `Use at least ${PASSPHRASE_MIN_LENGTH} characters. A few unrelated words work well.` };
  }
  if (length > PASSPHRASE_MAX_LENGTH) {
    return { ok: false, strength: 'too-long', length, message: `Use at most ${PASSPHRASE_MAX_LENGTH} characters.` };
  }
  if (distinct < 5) {
    return { ok: false, strength: 'repetitive', length, message: 'Use more different characters. A few unrelated words work well.' };
  }
  if (length < 16) return { ok: true, strength: 'fair', length, message: 'This works. Longer would be safer.' };
  if (length < 24) return { ok: true, strength: 'good', length, message: 'Good passphrase.' };
  return { ok: true, strength: 'strong', length, message: 'Strong passphrase.' };
}
