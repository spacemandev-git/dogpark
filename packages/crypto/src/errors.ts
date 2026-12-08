/**
 * The one error type this package throws, with a machine-readable code, so callers can tell a
 * wrong passphrase from a corrupted message without parsing messages.
 */

export type CryptoErrorCode =
  /** An argument had the wrong type, length or range. A programming error on the caller's side. */
  | 'InvalidInput'
  /** A stored or received value is not in a format this version understands (bad base64url, wrong length). */
  | 'InvalidFormat'
  /** The value names a format version this version of the package does not know. */
  | 'UnsupportedVersion'
  /** Authentication failed: wrong key, wrong context (chat, epoch, sender), or the data was altered. */
  | 'DecryptFailed'
  /** The key backup did not open with this passphrase (or the backup was altered; the two cannot be told apart). */
  | 'WrongPassphrase'
  /** The passphrase does not meet the strength rule (see `checkPassphrase`). */
  | 'WeakPassphrase'
  /** A public key is a low-order point that would make the shared secret predictable. */
  | 'LowOrderKey'
  /** Decryption worked, but the plaintext is not a valid chat payload or title. */
  | 'InvalidPayload'
  /** The runtime has no cryptographically secure random source. */
  | 'NoSecureRandom'
  /** The runtime lacks something the format depends on (Unicode normalization). */
  | 'Unsupported';

export class CryptoError extends Error {
  override readonly name = 'CryptoError';
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function isCryptoError(value: unknown, code?: CryptoErrorCode): value is CryptoError {
  return value instanceof CryptoError && (code === undefined || value.code === code);
}
