/** Test-only helpers: a deterministic random source and hex conversion. Not exported from the package. */

import { sha256 } from '@noble/hashes/sha2.js';
import type { RandomSource } from './random.ts';

/** SHA-256 in counter mode over a seed. Predictable on purpose; for tests only. */
export function deterministicSource(seed: string): RandomSource {
  let counter = 0;
  const seedBytes = new TextEncoder().encode(seed);
  return (out) => {
    for (let i = 0; i < out.length; i += 32) {
      const block = new Uint8Array(seedBytes.length + 4);
      block.set(seedBytes);
      new DataView(block.buffer).setUint32(seedBytes.length, counter++);
      out.set(sha256(block).subarray(0, Math.min(32, out.length - i)), i);
    }
  };
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function unhex(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
