/**
 * The subject of a person's database token, written by the API and read by the database module.
 * Nothing here may import anything: the module loads this file, and its runtime has neither
 * `Math.random` nor the rest of what other files in this package use.
 */

/**
 * The subject of a person's database token: their DID, and once they have signed out everywhere,
 * `#` and the moment they last did.
 *
 * SpacetimeDB derives a connection's identity from the token's subject, and that identity is all
 * a view knows of its caller. A connection that is already open cannot be closed from the module
 * and its token is not looked at again. So signing out everywhere changes the subject: the
 * person's next sign-in is a new identity, and whatever was open under the old one stays nobody.
 * (Telling old tokens from new by `iat` does not work: a client swaps its token for a short-lived
 * one before it connects, and SpacetimeDB dates the swapped token at that moment.)
 */
export function stdbSubject(did: string, signedOutAt: number): string {
  return signedOutAt > 0 ? `${did}#${signedOutAt}` : did;
}

/** A DID as the database module has always accepted one. It has no `#` in it. */
const SUBJECT_DID_RE = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,2048}$/;

/** Reads a subject made by `stdbSubject`; null for anything else. */
export function parseStdbSubject(subject: unknown): { did: string; signedOutAt: number } | null {
  if (typeof subject !== 'string') return null;
  const at = subject.indexOf('#');
  const did = at < 0 ? subject : subject.slice(0, at);
  if (!SUBJECT_DID_RE.test(did)) return null;
  if (at < 0) return { did, signedOutAt: 0 };
  const digits = subject.slice(at + 1);
  // No leading zero, so one sign-out has one spelling; sixteen digits stay exact as a number.
  if (!/^[1-9][0-9]{0,15}$/.test(digits)) return null;
  const signedOutAt = Number(digits);
  return Number.isSafeInteger(signedOutAt) ? { did, signedOutAt } : null;
}
