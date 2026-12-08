/**
 * The proof a phone app keeps while it signs in. The app sends `challenge` when it opens the
 * sign-in browser and shows `verifier` when it exchanges the code that comes back through the
 * `dogpark://` link, so another app that sees the link cannot use the code. It is the idea of
 * OAuth's PKCE, between the app and Dog Park's API, which hashes the verifier the same way.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { toBase64url, utf8Encode } from './bytes.ts';
import { randomBytes } from './random.ts';

export interface SignInProof {
  /** Secret. Stays on the device until the code is exchanged. */
  verifier: string;
  /** Lowercase hex SHA-256 of the verifier's UTF-8 bytes. Safe to put in a URL. */
  challenge: string;
}

const HEX = '0123456789abcdef';

export function signInChallenge(verifier: string): string {
  let out = '';
  for (const byte of sha256(utf8Encode(verifier))) out += HEX[byte >> 4]! + HEX[byte & 15]!;
  return out;
}

export function newSignInProof(): SignInProof {
  const verifier = toBase64url(randomBytes(32));
  return { verifier, challenge: signInChallenge(verifier) };
}
