/**
 * The ID of the direct-message chat two people share, worked out the way `dmChatId` in
 * packages/crypto does. Clients trust a `dm-` chat because its ID names its two members, so the
 * module refuses any other ID for one: otherwise either of the two could make a chat the other's
 * app will not open, and it would stand in the way of the real one.
 *
 * SHA-256 is written out here because the module's runtime has no WebCrypto and the module takes
 * no dependencies beyond SpacetimeDB. `dm-id.test.ts` holds it to the crypto package's answers.
 */

export const DM_ID_PREFIX = 'dm-';
const LABEL = 'dogpark/dm-chat/v1';

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** SHA-256 of `bytes`, as eight 32-bit words. */
function sha256(bytes: number[]): number[] {
  const bits = bytes.length * 8;
  const padded = [...bytes, 0x80];
  while (padded.length % 64 !== 56) padded.push(0);
  // The length is a 64-bit number; nothing hashed here is anywhere near 2^32 bits long.
  padded.push(0, 0, 0, 0, bits >>> 24, (bits >>> 16) & 0xff, (bits >>> 8) & 0xff, bits & 0xff);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array<number>(64).fill(0);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = ((padded[at + 4 * i]! << 24) | (padded[at + 4 * i + 1]! << 16) | (padded[at + 4 * i + 2]! << 8) | padded[at + 4 * i + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    const next = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i]! + next[i]!) >>> 0;
  }
  return h;
}

/** A four-byte length, then the text. Null for text that is not plain ASCII, which no DID is. */
function lengthPrefixed(text: string): number[] | null {
  const out = [text.length >>> 24, (text.length >>> 16) & 0xff, (text.length >>> 8) & 0xff, text.length & 0xff];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) return null;
    out.push(code);
  }
  return out;
}

/** The one ID a direct message between these two may have, or null if they cannot have one. */
export function dmChatId(a: string, b: string): string | null {
  if (!a || !b || a === b) return null;
  const [low, high] = a < b ? [a, b] : [b, a];
  const parts = [lengthPrefixed(LABEL), lengthPrefixed(low), lengthPrefixed(high)];
  const bytes: number[] = [];
  for (const part of parts) {
    if (!part) return null;
    for (const byte of part) bytes.push(byte);
  }
  const words = sha256(bytes);
  let hex = '';
  for (const word of words) hex += word.toString(16).padStart(8, '0');
  // 20 bytes, as the clients take.
  return DM_ID_PREFIX + hex.slice(0, 40);
}
