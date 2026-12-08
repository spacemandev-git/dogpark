/** Round trips, tampering, wrong keys and contexts, low-order keys, and payload validation. */

import { describe, expect, test } from 'bun:test';
import { NSID, type ChatPayload } from '@dogpark/shared';
import {
  CryptoError,
  checkPassphrase,
  createKeyBackup,
  createKeyBackupAsync,
  decodePublicKey,
  decryptMedia,
  decryptMessage,
  decryptTitle,
  encodePublicKey,
  encryptMedia,
  encryptMediaChunked,
  encryptMessage,
  encryptTitle,
  fromBase64url,
  generateChatKey,
  generateKeyPair,
  keyPairFromSecretKey,
  MEDIA_CHUNK_SIZE,
  newSignInProof,
  restoreKeyBackup,
  restoreKeyBackupAsync,
  safetyNumber,
  setNormalizer,
  signInChallenge,
  toBase64url,
  unwrapChatKey,
  membersDigest,
  epochLink,
  sameBytes,
  dmChatId,
  validateChatPayload,
  wrapChatKey,
  wrapChatKeyForMembers,
  type CryptoErrorCode,
  type KeyPair,
} from './index.ts';
import { unhex } from './test-helpers.ts';

function codeOf(fn: () => unknown): CryptoErrorCode | 'none' | 'other' {
  try {
    fn();
    return 'none';
  } catch (error) {
    return error instanceof CryptoError ? error.code : 'other';
  }
}

async function codeOfAsync(fn: () => Promise<unknown>): Promise<CryptoErrorCode | 'none' | 'other'> {
  try {
    await fn();
    return 'none';
  } catch (error) {
    return error instanceof CryptoError ? error.code : 'other';
  }
}

/** Every variant of `bytes` with one byte flipped (all bits of that byte). */
function* flips(bytes: Uint8Array, positions?: number[]): Generator<Uint8Array> {
  for (const i of positions ?? bytes.keys()) {
    const copy = bytes.slice();
    copy[i]! ^= 0xff;
    yield copy;
  }
}

/**
 * Every u-coordinate below 2^255 whose point has order 1, 2, 4 or 8 (RFC 7748 masks the top bit,
 * so the high-bit variants on libsodium's blocklist decode to other, ordinary points): 0, 1, the
 * two order-8 points, and p-1, p, p+1.
 */
const LOW_ORDER_POINTS = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
];

describe('key pairs', () => {
  test('generate, encode, decode, recompute', () => {
    const pair = generateKeyPair();
    expect(pair.publicKey.length).toBe(32);
    expect(pair.secretKey.length).toBe(32);
    expect(decodePublicKey(encodePublicKey(pair.publicKey))).toEqual(pair.publicKey);
    expect(keyPairFromSecretKey(pair.secretKey).publicKey).toEqual(pair.publicKey);
    expect(generateKeyPair().secretKey).not.toEqual(pair.secretKey);
  });

  test('low-order and malformed public keys are refused', () => {
    for (const point of LOW_ORDER_POINTS) {
      expect(codeOf(() => decodePublicKey(toBase64url(unhex(point))))).toBe('LowOrderKey');
    }
    expect(codeOf(() => decodePublicKey('abc'))).toBe('InvalidFormat');
    expect(codeOf(() => decodePublicKey(toBase64url(new Uint8Array(31).fill(9))))).toBe('InvalidFormat');
    // Ordinary keys pass the low-order probe.
    for (let i = 0; i < 50; i++) expect(codeOf(() => decodePublicKey(encodePublicKey(generateKeyPair().publicKey)))).toBe('none');
  });
});

describe('chat key wrapping', () => {
  const alice = generateKeyPair();
  const bob = generateKeyPair();
  const carol = generateKeyPair();
  const ctx = { chatId: 'c1', epoch: 2, wrapperDid: 'did:plc:alice', recipientDid: 'did:plc:bob' };
  const previous = generateChatKey();
  const binding = { members: membersDigest(['did:plc:alice', 'did:plc:bob']), link: epochLink(previous, ctx) };

  test('round trip, including wrapping for oneself', () => {
    const chatKey = generateChatKey();
    const wrapped = wrapChatKey(chatKey, alice, bob.publicKey, ctx, binding);
    expect(fromBase64url(wrapped).length).toBe(169);
    expect(unwrapChatKey(wrapped, bob, alice.publicKey, ctx)).toEqual({ chatKey, ...binding });
    const self = { ...ctx, recipientDid: 'did:plc:alice' };
    expect(unwrapChatKey(wrapChatKey(chatKey, alice, alice.publicKey, self, binding), alice, alice.publicKey, self).chatKey).toEqual(chatKey);
    // Fresh ephemeral key and nonce each time.
    expect(wrapChatKey(chatKey, alice, bob.publicKey, ctx, binding)).not.toBe(wrapped);
  });

  test('a wrong recipient, wrong wrapper or wrong context cannot unwrap', () => {
    const wrapped = wrapChatKey(generateChatKey(), alice, bob.publicKey, ctx, binding);
    expect(codeOf(() => unwrapChatKey(wrapped, carol, alice.publicKey, ctx))).toBe('DecryptFailed');
    expect(codeOf(() => unwrapChatKey(wrapped, { secretKey: bob.secretKey, publicKey: carol.publicKey }, alice.publicKey, ctx))).toBe('DecryptFailed');
    expect(codeOf(() => unwrapChatKey(wrapped, bob, carol.publicKey, ctx))).toBe('DecryptFailed');
    expect(codeOf(() => unwrapChatKey(wrapped, bob, alice.publicKey, { ...ctx, chatId: 'c2' }))).toBe('DecryptFailed');
    expect(codeOf(() => unwrapChatKey(wrapped, bob, alice.publicKey, { ...ctx, epoch: 3 }))).toBe('DecryptFailed');
    expect(codeOf(() => unwrapChatKey(wrapped, bob, alice.publicKey, { ...ctx, wrapperDid: 'did:plc:carol' }))).toBe('DecryptFailed');
    expect(codeOf(() => unwrapChatKey(wrapped, bob, alice.publicKey, { ...ctx, recipientDid: 'did:plc:carol' }))).toBe('DecryptFailed');
  });

  test('a key wrapped by someone else (the server, say) does not open as if from the claimed wrapper', () => {
    const mallory = generateKeyPair();
    const forged = wrapChatKey(generateChatKey(), mallory, bob.publicKey, ctx, binding);
    expect(codeOf(() => unwrapChatKey(forged, bob, alice.publicKey, ctx))).toBe('DecryptFailed');
  });

  test('every flipped byte is detected', () => {
    const wrapped = fromBase64url(wrapChatKey(generateChatKey(), alice, bob.publicKey, ctx, binding));
    for (const bad of flips(wrapped)) {
      expect(['DecryptFailed', 'UnsupportedVersion', 'LowOrderKey']).toContain(codeOf(() => unwrapChatKey(toBase64url(bad), bob, alice.publicKey, ctx)));
    }
    expect(codeOf(() => unwrapChatKey(toBase64url(wrapped.subarray(0, 168)), bob, alice.publicKey, ctx))).toBe('InvalidFormat');
    expect(codeOf(() => unwrapChatKey(toBase64url(new Uint8Array([...wrapped, 0])), bob, alice.publicKey, ctx))).toBe('InvalidFormat');
    expect(codeOf(() => unwrapChatKey('', bob, alice.publicKey, ctx))).toBe('InvalidFormat');
  });

  test('a low-order ephemeral key, recipient key or wrapper key is refused', () => {
    const wrapped = fromBase64url(wrapChatKey(generateChatKey(), alice, bob.publicKey, ctx, binding));
    for (const point of LOW_ORDER_POINTS) {
      const bad = wrapped.slice();
      bad.set(unhex(point), 1);
      expect(codeOf(() => unwrapChatKey(toBase64url(bad), bob, alice.publicKey, ctx))).toBe('LowOrderKey');
      expect(codeOf(() => wrapChatKey(generateChatKey(), alice, unhex(point), ctx, binding))).toBe('LowOrderKey');
      expect(codeOf(() => unwrapChatKey(toBase64url(wrapped), bob, unhex(point), ctx))).toBe('LowOrderKey');
    }
  });

  test('wrapChatKeyForMembers seals to everyone and names a member without a usable key', () => {
    const chatKey = generateChatKey();
    const members = [
      { did: 'did:plc:alice', publicKey: encodePublicKey(alice.publicKey), pair: alice },
      { did: 'did:plc:bob', publicKey: encodePublicKey(bob.publicKey), pair: bob },
      { did: 'did:plc:carol', publicKey: encodePublicKey(carol.publicKey), pair: carol },
    ];
    const chat = { chatId: 'c9', epoch: 1, previousKey: null };
    const keys = wrapChatKeyForMembers(chatKey, alice, 'did:plc:alice', members, chat);
    expect(keys.map((k) => k.did)).toEqual(members.map((m) => m.did));
    keys.forEach((k, i) => {
      const pair: KeyPair = members[i]!.pair;
      const opened = unwrapChatKey(k.wrappedKey, pair, alice.publicKey, { chatId: 'c9', epoch: 1, wrapperDid: 'did:plc:alice', recipientDid: k.did });
      expect(opened.chatKey).toEqual(chatKey);
      // Everyone is told the same thing about who the key is for.
      expect(opened.members).toEqual(membersDigest(['did:plc:carol', 'did:plc:alice', 'did:plc:bob']));
      expect(opened.link).toEqual(new Uint8Array(32));
    });
    const broken = [...members, { did: 'did:plc:dave', publicKey: toBase64url(unhex(LOW_ORDER_POINTS[2]!)) }];
    expect(() => wrapChatKeyForMembers(chatKey, alice, 'did:plc:alice', broken, chat)).toThrow('did:plc:dave');
    expect(() => wrapChatKeyForMembers(chatKey, alice, 'did:plc:alice', [members[0]!, members[0]!], chat)).toThrow('twice');
    expect(codeOf(() => wrapChatKeyForMembers(chatKey, alice, 'did:plc:alice', [{ did: 'did:plc:x', publicKey: '' }], chat))).toBe('InvalidFormat');
  });

  test('the next key carries a link only a holder of the previous key can make', () => {
    const next = { chatId: 'c9', epoch: 5 };
    const sealed = wrapChatKeyForMembers(generateChatKey(), alice, 'did:plc:alice', [{ did: 'did:plc:bob', publicKey: encodePublicKey(bob.publicKey) }], { ...next, previousKey: previous });
    const opened = unwrapChatKey(sealed[0]!.wrappedKey, bob, alice.publicKey, { ...next, wrapperDid: 'did:plc:alice', recipientDid: 'did:plc:bob' });
    expect(sameBytes(opened.link, epochLink(previous, next))).toBe(true);
    // Another previous key, another chat or another epoch gives another link.
    expect(sameBytes(opened.link, epochLink(generateChatKey(), next))).toBe(false);
    expect(sameBytes(opened.link, epochLink(previous, { ...next, chatId: 'c8' }))).toBe(false);
    expect(sameBytes(opened.link, epochLink(previous, { ...next, epoch: 6 }))).toBe(false);
    expect(sameBytes(opened.link, epochLink(null, next))).toBe(false);
    expect(codeOf(() => epochLink(new Uint8Array(16), next))).toBe('InvalidInput');
  });

  test('the members digest is of the set, whatever the order, and of nothing else', () => {
    const digest = membersDigest(['did:plc:b', 'did:plc:a', 'did:web:c.example']);
    expect(digest.length).toBe(32);
    expect(membersDigest(['did:web:c.example', 'did:plc:a', 'did:plc:b'])).toEqual(digest);
    expect(membersDigest(['did:plc:a', 'did:plc:b'])).not.toEqual(digest);
    expect(membersDigest(['did:plc:a', 'did:plc:b', 'did:web:c.example', 'did:plc:d'])).not.toEqual(digest);
    // Two lists that would read the same if DIDs were simply joined.
    expect(membersDigest(['did:plc:ab', 'did:plc:c'])).not.toEqual(membersDigest(['did:plc:a', 'bdid:plc:c']));
    expect(codeOf(() => membersDigest(['did:plc:a', 'did:plc:a']))).toBe('InvalidInput');
    expect(codeOf(() => membersDigest(['did:plc:a', '']))).toBe('InvalidInput');
    expect(sameBytes(digest, digest.slice())).toBe(true);
    expect(sameBytes(digest, digest.subarray(0, 31))).toBe(false);
  });

  test('two people have one direct-message chat ID, whoever works it out', () => {
    const id = dmChatId('did:plc:alice', 'did:plc:bob');
    expect(id).toMatch(/^dm-[0-9a-f]{40}$/);
    expect(dmChatId('did:plc:bob', 'did:plc:alice')).toBe(id);
    expect(dmChatId('did:plc:alice', 'did:plc:carol')).not.toBe(id);
    // Two pairs that would read the same if DIDs were simply joined.
    expect(dmChatId('did:plc:ab', 'did:plc:c')).not.toBe(dmChatId('did:plc:a', 'bdid:plc:c'));
    expect(codeOf(() => dmChatId('did:plc:alice', 'did:plc:alice'))).toBe('InvalidInput');
    expect(codeOf(() => dmChatId('did:plc:alice', ''))).toBe('InvalidInput');
  });

  test('bad arguments are refused', () => {
    expect(codeOf(() => wrapChatKey(new Uint8Array(16), alice, bob.publicKey, ctx, binding))).toBe('InvalidInput');
    expect(codeOf(() => wrapChatKey(generateChatKey(), alice, bob.publicKey, { ...ctx, epoch: 0 }, binding))).toBe('InvalidInput');
    expect(codeOf(() => wrapChatKey(generateChatKey(), alice, bob.publicKey, { ...ctx, chatId: '' }, binding))).toBe('InvalidInput');
    expect(codeOf(() => wrapChatKey(generateChatKey(), alice, bob.publicKey, ctx, { ...binding, members: new Uint8Array(8) }))).toBe('InvalidInput');
  });
});

describe('messages', () => {
  const chatKey = generateChatKey();
  const ctx = { chatKey, chatId: 'chat-a', epoch: 4, senderDid: 'did:plc:alice' };
  const payload: ChatPayload = {
    v: 1,
    text: 'Meet at the dog park, @bob 🐾',
    facets: [{ index: { byteStart: 22, byteEnd: 26 }, features: [{ $type: NSID.mention, did: 'did:plc:bob' }] }],
    media: [
      {
        id: 'm1', kind: 'image', mime: 'image/jpeg', size: 1234, width: 640, height: 480, name: 'rex.jpg',
        key: toBase64url(new Uint8Array(32).fill(1)), nonce: toBase64url(new Uint8Array(24).fill(2)),
        thumb: { id: 't1', key: toBase64url(new Uint8Array(32).fill(3)), nonce: toBase64url(new Uint8Array(24).fill(4)), width: 64, height: 48 },
      },
    ],
    embed: { url: 'https://example.com/a', kind: 'link', title: 'A page' },
    replyTo: 12,
  };

  test('round trip', () => {
    const enc = encryptMessage(payload, ctx);
    expect(fromBase64url(enc.nonce).length).toBe(24);
    const out = decryptMessage(enc, ctx);
    expect(out.text).toBe(payload.text);
    expect(out.facets).toEqual(payload.facets);
    expect(out.media).toEqual(payload.media);
    expect(out.embed).toEqual(payload.embed);
    expect(out.replyTo).toBe(12);
    expect(decryptMessage(encryptMessage({ v: 1, text: 'hi' }, ctx), ctx)).toEqual({ v: 1, text: 'hi' });
  });

  test('pads to a minimum of 256 bytes and in Padmé buckets above that', () => {
    const short = fromBase64url(encryptMessage({ v: 1, text: 'a' }, ctx).ciphertext).length;
    const longer = fromBase64url(encryptMessage({ v: 1, text: 'a'.repeat(200) }, ctx).ciphertext).length;
    expect(short).toBe(256 + 16);
    expect(longer).toBe(256 + 16);
    const sizes = new Set<number>();
    for (let n = 300; n < 340; n++) sizes.add(fromBase64url(encryptMessage({ v: 1, text: 'a'.repeat(n) }, ctx).ciphertext).length);
    expect(sizes.size).toBeLessThanOrEqual(3);
  });

  test('every flipped byte of ciphertext or nonce is detected', () => {
    const enc = encryptMessage(payload, ctx);
    const ct = fromBase64url(enc.ciphertext);
    for (const bad of flips(ct)) expect(codeOf(() => decryptMessage({ nonce: enc.nonce, ciphertext: toBase64url(bad) }, ctx))).toBe('DecryptFailed');
    for (const bad of flips(fromBase64url(enc.nonce))) expect(codeOf(() => decryptMessage({ nonce: toBase64url(bad), ciphertext: enc.ciphertext }, ctx))).toBe('DecryptFailed');
    expect(codeOf(() => decryptMessage({ nonce: enc.nonce, ciphertext: toBase64url(ct.subarray(0, ct.length - 1)) }, ctx))).toBe('DecryptFailed');
    expect(codeOf(() => decryptMessage({ nonce: enc.nonce, ciphertext: toBase64url(ct.subarray(0, 100)) }, ctx))).toBe('InvalidFormat');
    expect(codeOf(() => decryptMessage({ nonce: enc.nonce.slice(1), ciphertext: enc.ciphertext }, ctx))).toBe('InvalidFormat');
    expect(codeOf(() => decryptMessage({ nonce: enc.nonce, ciphertext: '' }, ctx))).toBe('InvalidFormat');
  });

  test('cannot be replayed into another chat, epoch or sender, or opened with another key', () => {
    const enc = encryptMessage(payload, ctx);
    expect(codeOf(() => decryptMessage(enc, { ...ctx, chatId: 'chat-b' }))).toBe('DecryptFailed');
    expect(codeOf(() => decryptMessage(enc, { ...ctx, epoch: 5 }))).toBe('DecryptFailed');
    expect(codeOf(() => decryptMessage(enc, { ...ctx, senderDid: 'did:plc:mallory' }))).toBe('DecryptFailed');
    expect(codeOf(() => decryptMessage(enc, { ...ctx, chatKey: generateChatKey() }))).toBe('DecryptFailed');
    // Length-prefixing keeps field boundaries: moving a character between fields changes the AAD.
    const a = encryptMessage(payload, { ...ctx, chatId: 'ab', senderDid: 'did:x:c' });
    expect(codeOf(() => decryptMessage(a, { ...ctx, chatId: 'a', senderDid: 'bdid:x:c' }))).toBe('DecryptFailed');
  });

  test('a title ciphertext is not accepted as a message', () => {
    const title = fromBase64url(encryptTitle('x'.repeat(80), ctx));
    const asMessage = { nonce: toBase64url(title.subarray(0, 24)), ciphertext: toBase64url(title.subarray(24)) };
    expect(['DecryptFailed', 'InvalidFormat']).toContain(codeOf(() => decryptMessage(asMessage, ctx)));
  });

  test('invalid payloads are refused before encryption', () => {
    const bad: unknown[] = [
      null, 'text', { v: 2, text: 'x' }, { v: 1 }, { v: 1, text: 5 }, { v: 1, text: '' },
      { v: 1, text: 'x'.repeat(4001) }, { v: 1, text: 'x', replyTo: -1 }, { v: 1, text: 'x', replyTo: 1.5 },
      { v: 1, text: 'x', media: [{ id: 'a' }] }, { v: 1, text: 'x', media: new Array(11).fill(payload.media![0]) },
      { v: 1, text: 'x', media: [{ ...payload.media![0], key: 'short' }] },
      { v: 1, text: 'x', media: [{ ...payload.media![0], kind: 'virus' }] },
      { v: 1, text: 'x', embed: { url: 'javascript:alert(1)', kind: 'link' } },
      { v: 1, text: 'x', embed: { url: 'https://a.example', kind: 'link', player: { url: 'https://p.example', width: 0, height: 1 } } },
    ];
    for (const p of bad) {
      expect(['InvalidPayload', 'UnsupportedVersion']).toContain(codeOf(() => encryptMessage(p as ChatPayload, ctx)));
    }
    // Exactly the limit passes; emoji count as one character each.
    expect(codeOf(() => encryptMessage({ v: 1, text: '🐕'.repeat(4000) }, ctx))).toBe('none');
  });

  test('validation drops unknown fields and sanitizes facets', () => {
    const clean = validateChatPayload({ v: 1, text: 'hello', extra: 'x', facets: [{ index: { byteStart: 0, byteEnd: 99 }, features: [] }] });
    expect(clean).toEqual({ v: 1, text: 'hello' });
  });
});

describe('titles', () => {
  const chatKey = generateChatKey();
  const ctx = { chatKey, chatId: 'chat-t', epoch: 1 };

  test('round trip, including empty and the longest allowed', () => {
    for (const title of ['Puppy class', '', 'é'.repeat(80), '🐶'.repeat(80)]) expect(decryptTitle(encryptTitle(title, ctx), ctx)).toBe(title);
    expect(codeOf(() => encryptTitle('x'.repeat(81), ctx))).toBe('InvalidPayload');
    // All titles up to the limit share one padded size.
    expect(fromBase64url(encryptTitle('', ctx)).length).toBe(fromBase64url(encryptTitle('x'.repeat(80), ctx)).length);
  });

  test('every flipped byte, and any other chat, epoch or key, fails', () => {
    const enc = fromBase64url(encryptTitle('Walkers', ctx));
    for (const bad of flips(enc)) expect(codeOf(() => decryptTitle(toBase64url(bad), ctx))).toBe('DecryptFailed');
    const encText = toBase64url(enc);
    expect(codeOf(() => decryptTitle(encText, { ...ctx, chatId: 'other' }))).toBe('DecryptFailed');
    expect(codeOf(() => decryptTitle(encText, { ...ctx, epoch: 2 }))).toBe('DecryptFailed');
    expect(codeOf(() => decryptTitle(encText, { ...ctx, chatKey: generateChatKey() }))).toBe('DecryptFailed');
    expect(codeOf(() => decryptTitle('', ctx))).toBe('InvalidFormat');
  });

  test('a message ciphertext is not accepted as a title', () => {
    const msg = encryptMessage({ v: 1, text: 'hi' }, { ...ctx, senderDid: 'did:plc:a' });
    const joined = toBase64url(new Uint8Array([...fromBase64url(msg.nonce), ...fromBase64url(msg.ciphertext)]));
    expect(codeOf(() => decryptTitle(joined, ctx))).toBe('DecryptFailed');
  });
});

describe('media', () => {
  const sample = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 131 + 7) & 0xff);

  test('single-shot round trip', async () => {
    for (const n of [0, 1, 1000, 300_000]) {
      const bytes = sample(n);
      const enc = encryptMedia(bytes);
      expect(enc.ciphertext.length).toBe(n + 17);
      expect(fromBase64url(enc.key).length).toBe(32);
      expect(fromBase64url(enc.nonce).length).toBe(24);
      expect(await decryptMedia(enc.ciphertext, enc.key, enc.nonce)).toEqual(bytes);
    }
  });

  test('chunked round trip at chunk boundaries', async () => {
    const C = MEDIA_CHUNK_SIZE;
    for (const n of [0, 1, C - 1, C, C + 1, 2 * C, 3 * C + 5, 40 * C + 3]) {
      const bytes = sample(n);
      let last = 0;
      const enc = await encryptMediaChunked(bytes, { onProgress: (p) => (last = p) });
      expect(last).toBe(1);
      expect(enc.ciphertext.length).toBe(1 + n + Math.max(1, Math.ceil(n / C)) * 16);
      expect(await decryptMedia(enc.ciphertext, enc.key, enc.nonce)).toEqual(bytes);
    }
  });

  test('tampering, truncation, reordering, extension and wrong keys fail', async () => {
    const C = MEDIA_CHUNK_SIZE + 16;
    const single = encryptMedia(sample(5000));
    for (const bad of flips(single.ciphertext, [0, 1, 2, 2500, 5000, 5016])) {
      expect(['DecryptFailed', 'UnsupportedVersion']).toContain(await codeOfAsync(() => decryptMedia(bad, single.key, single.nonce)));
    }
    const chunked = await encryptMediaChunked(sample(3 * MEDIA_CHUNK_SIZE + 100));
    const ct = chunked.ciphertext;
    for (const bad of flips(ct, [0, 1, C, C + 1, 2 * C + 1, 3 * C, ct.length - 1])) {
      expect(['DecryptFailed', 'UnsupportedVersion', 'InvalidFormat']).toContain(await codeOfAsync(() => decryptMedia(bad, chunked.key, chunked.nonce)));
    }
    // Drop the final chunk: the new last chunk was not sealed as final.
    expect(await codeOfAsync(() => decryptMedia(ct.subarray(0, 1 + 3 * C), chunked.key, chunked.nonce))).toBe('DecryptFailed');
    // Truncate inside the final chunk.
    expect(await codeOfAsync(() => decryptMedia(ct.subarray(0, ct.length - 1), chunked.key, chunked.nonce))).toBe('DecryptFailed');
    // Swap the first two chunks.
    const swapped = ct.slice();
    swapped.set(ct.subarray(1 + C, 1 + 2 * C), 1);
    swapped.set(ct.subarray(1, 1 + C), 1 + C);
    expect(await codeOfAsync(() => decryptMedia(swapped, chunked.key, chunked.nonce))).toBe('DecryptFailed');
    // Append a chunk.
    expect(await codeOfAsync(() => decryptMedia(new Uint8Array([...ct, ...ct.subarray(1, 1 + C)]), chunked.key, chunked.nonce))).toBe('DecryptFailed');
    // Relabel a chunked file as single-shot and the reverse.
    const relabel = ct.slice();
    relabel[0] = 1;
    expect(await codeOfAsync(() => decryptMedia(relabel, chunked.key, chunked.nonce))).toBe('DecryptFailed');
    const other = encryptMedia(sample(10));
    expect(await codeOfAsync(() => decryptMedia(ct, other.key, chunked.nonce))).toBe('DecryptFailed');
    expect(await codeOfAsync(() => decryptMedia(ct, chunked.key, other.nonce))).toBe('DecryptFailed');
    expect(await codeOfAsync(() => decryptMedia(new Uint8Array(5), chunked.key, chunked.nonce))).toBe('InvalidFormat');
    expect(await codeOfAsync(() => decryptMedia(ct, 'short', chunked.nonce))).toBe('InvalidFormat');
  });
});

describe('key backup', () => {
  const pass = 'correct horse battery staple';
  const fast = { params: { n: 2 ** 15, r: 8, p: 1 } };

  test('round trip, sync and async, with progress', async () => {
    const pair = generateKeyPair();
    const backup = createKeyBackup(pair.secretKey, pass, fast);
    expect(backup).toMatchObject({ v: 1, kdf: 'scrypt', n: 2 ** 15, r: 8, p: 1 });
    expect(restoreKeyBackup(backup, pass)).toEqual(pair);
    expect(restoreKeyBackup(JSON.stringify(backup), pass)).toEqual(pair);
    const progress: number[] = [];
    const asyncBackup = await createKeyBackupAsync(pair.secretKey, pass, { ...fast, onProgress: (p) => progress.push(p) });
    expect(progress.length).toBeGreaterThan(0);
    expect(await restoreKeyBackupAsync(asyncBackup, pass)).toEqual(pair);
  });

  test('uses the default parameters when none are given', () => {
    const pair = generateKeyPair();
    const backup = createKeyBackup(pair.secretKey, pass);
    expect([backup.n, backup.r, backup.p]).toEqual([65536, 8, 1]);
    expect(restoreKeyBackup(backup, pass).publicKey).toEqual(pair.publicKey);
  });

  test('normalizes the passphrase (NFKC)', () => {
    const pair = generateKeyPair();
    // "é" precomposed vs. "e" + combining acute; fullwidth vs. ASCII letters.
    const backup = createKeyBackup(pair.secretKey, 'café au lait AB', fast);
    expect(restoreKeyBackup(backup, 'café au lait ＡＢ')).toEqual(pair);
  });

  test('a wrong passphrase gives WrongPassphrase, not garbage', async () => {
    const backup = createKeyBackup(generateKeyPair().secretKey, pass, fast);
    expect(codeOf(() => restoreKeyBackup(backup, pass + ' '))).toBe('WrongPassphrase');
    expect(codeOf(() => restoreKeyBackup(backup, 'Correct horse battery staple'))).toBe('WrongPassphrase');
    expect(await codeOfAsync(() => restoreKeyBackupAsync(backup, 'nope'))).toBe('WrongPassphrase');
  });

  test('tampering with any field fails cleanly', () => {
    const backup = createKeyBackup(generateKeyPair().secretKey, pass, fast);
    for (const field of ['salt', 'nonce', 'ciphertext'] as const) {
      const bytes = fromBase64url(backup[field]);
      for (const bad of flips(bytes, [0, bytes.length >> 1, bytes.length - 1])) {
        expect(codeOf(() => restoreKeyBackup({ ...backup, [field]: toBase64url(bad) }, pass))).toBe('WrongPassphrase');
      }
    }
    // Raising r (still in bounds) changes the derived key and the AAD.
    expect(codeOf(() => restoreKeyBackup({ ...backup, r: 9 }, pass))).toBe('WrongPassphrase');
  });

  test('malformed or out-of-bounds backups are refused before any work', () => {
    const backup = createKeyBackup(generateKeyPair().secretKey, pass, fast);
    const cases: [unknown, CryptoErrorCode][] = [
      [{ ...backup, v: 2 }, 'UnsupportedVersion'],
      [{ ...backup, kdf: 'argon2id' }, 'UnsupportedVersion'],
      [{ ...backup, n: 1024 }, 'InvalidFormat'],
      [{ ...backup, n: 2 ** 15 + 1 }, 'InvalidFormat'],
      [{ ...backup, n: 2 ** 22 }, 'InvalidFormat'],
      [{ ...backup, r: 0 }, 'InvalidFormat'],
      [{ ...backup, p: 100 }, 'InvalidFormat'],
      // Each within its own bound, and together hours of work on a phone.
      [{ ...backup, p: 16 }, 'InvalidFormat'],
      [{ ...backup, n: 2 ** 17, p: 2 }, 'InvalidFormat'],
      [{ ...backup, n: 2 ** 16, r: 32 }, 'InvalidFormat'],
      [{ ...backup, salt: 'AAAA' }, 'InvalidFormat'],
      [{ ...backup, nonce: 'AAAA' }, 'InvalidFormat'],
      [{ ...backup, ciphertext: backup.ciphertext.slice(4) }, 'InvalidFormat'],
      ['{not json', 'InvalidFormat'],
      [null, 'InvalidFormat'],
    ];
    for (const [value, code] of cases) expect(codeOf(() => restoreKeyBackup(value, pass))).toBe(code);
  });

  test('weak passphrases are refused at creation', () => {
    const secret = generateKeyPair().secretKey;
    expect(codeOf(() => createKeyBackup(secret, 'short', fast))).toBe('WeakPassphrase');
    expect(codeOf(() => createKeyBackup(secret, 'aaaaaaaaaaaaaaaa', fast))).toBe('WeakPassphrase');
    expect(codeOf(() => createKeyBackup(secret, pass, { params: { n: 2 ** 10, r: 8, p: 1 } }))).toBe('InvalidFormat');
  });
});

describe('passphrase check', () => {
  test('is length-based', () => {
    expect(checkPassphrase('eleven char')).toMatchObject({ ok: false, strength: 'too-short' });
    expect(checkPassphrase('twelve chars')).toMatchObject({ ok: true, strength: 'fair', length: 12 });
    expect(checkPassphrase('sixteen chars ok')).toMatchObject({ ok: true, strength: 'good' });
    expect(checkPassphrase('four random words appear')).toMatchObject({ ok: true, strength: 'strong' });
    expect(checkPassphrase('abababababababab')).toMatchObject({ ok: false, strength: 'repetitive' });
    expect(checkPassphrase('x'.repeat(2000).replace(/x/g, (_, i: number) => 'abcdef'[i % 6]!))).toMatchObject({ ok: false, strength: 'too-long' });
    // Counts characters, not UTF-16 units: twelve emoji are twelve characters.
    expect(checkPassphrase('🐕🐈🐇🐿🦊🐕🐈🐇🐿🦊🐕🐈').length).toBe(12);
  });

  test('a runtime that cannot normalize text is refused, until a normalizer is installed', () => {
    const real = String.prototype.normalize;
    const passphrase = 'cafe\u0301 au lait at noon';
    const pair = generateKeyPair();
    const backup = createKeyBackup(pair.secretKey, passphrase, { params: { n: 2 ** 15, r: 8, p: 1 } });
    // NativeScript's engine: `normalize` exists and hands its input back unchanged.
    String.prototype.normalize = function () {
      return String(this);
    };
    try {
      setNormalizer(null);
      expect(codeOf(() => restoreKeyBackup(backup, passphrase))).toBe('Unsupported');
      // The app installs the operating system's normalizer; a backup made elsewhere then opens.
      setNormalizer((text) => real.call(text, 'NFKC'));
      expect(restoreKeyBackup(backup, 'caf\u00e9 au lait at noon').secretKey).toEqual(pair.secretKey);
      // One that does nothing is refused like the engine's own.
      setNormalizer((text) => text);
      expect(codeOf(() => restoreKeyBackup(backup, passphrase))).toBe('Unsupported');
    } finally {
      String.prototype.normalize = real;
      setNormalizer(null);
    }
    expect(restoreKeyBackup(backup, passphrase).secretKey).toEqual(pair.secretKey);
  });
});

describe('safety number', () => {
  test('is 60 digits, order-independent, and changes with either key or DID', () => {
    const a = { did: 'did:plc:alice', publicKey: generateKeyPair().publicKey };
    const b = { did: 'did:plc:bob', publicKey: generateKeyPair().publicKey };
    const n = safetyNumber(a, b);
    expect(n.digits).toMatch(/^\d{60}$/);
    expect(n.groups.length).toBe(12);
    expect(n.groups.join('')).toBe(n.digits);
    expect(safetyNumber(b, a)).toEqual(n);
    expect(safetyNumber(a, { ...b, publicKey: generateKeyPair().publicKey }).digits).not.toBe(n.digits);
    expect(safetyNumber({ ...a, did: 'did:plc:mallory' }, b).digits).not.toBe(n.digits);
    expect(codeOf(() => safetyNumber(a, { ...b, publicKey: unhex(LOW_ORDER_POINTS[2]!) }))).toBe('LowOrderKey');
  });
});

describe('sign-in proof', () => {
  test('the challenge is the hex SHA-256 the API computes', () => {
    // FIPS 180-2's "abc" vector, and what node:crypto gives for the same string.
    expect(signInChallenge('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const proof = newSignInProof();
    expect(proof.verifier.length).toBe(43);
    expect(proof.challenge).toBe(new Bun.CryptoHasher('sha256').update(proof.verifier).digest('hex'));
    expect(newSignInProof().verifier).not.toBe(proof.verifier);
  });
});
