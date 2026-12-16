/**
 * Format stability. These values were produced by version 1 of this package and are stored data
 * from then on: if a change makes any of them stop decrypting, or makes the same inputs encrypt to
 * different bytes, it breaks every existing chat, key or backup. Do not regenerate them; add a new
 * format version instead.
 *
 * The sealed chat key is the one exception, and it happened before anything was released: format
 * 0x01 said who sealed a key but not for whom or after which key, which let the server choose a
 * chat's key. It is refused outright, because accepting it would be a way round the checks.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import {
  createKeyBackup,
  decryptMedia,
  decryptMessage,
  decryptTitle,
  encryptMedia,
  encryptMediaChunked,
  encryptMessage,
  dmChatId,
  encryptTitle,
  epochLink,
  generateChatKey,
  generateKeyPair,
  keyPairFromSecretKey,
  membersDigest,
  restoreKeyBackup,
  safetyNumber,
  setRandomSource,
  unwrapChatKey,
  wrapChatKey,
  type CryptoError,
} from './index.ts';
import { deterministicSource, hex, unhex } from './test-helpers.ts';

const V1 = {
  aliceSecret: '40c34b97c5b56e1ac2e8d5860d85f8505cfa8e36fb39285c0c6e14c0b9f9cdd9',
  bobSecret: '0a7fbf930b755a247bc51de8e68462e92218e898129f53f0a605e3d06fc742ea',
  chatKey: 'a372a57719729c62459ccea7f580205b73540ded929deea8b762157359fd3faf',
  /** Format 0x01, which is no longer opened. */
  wrappedV1:
    'AQJdWNn_IKXdyDZzYg7segfxREzdeArGUrKKIFeaPs5m-q-T1Z7vwA6X4ZrHCmXb8F8H3uDdifpNnHKETv8_TfVRskL82gf9w1Nv__99g-bU6JcSHdDGnlwelw_9zr41V48_pFdHV5nn',
  /** Format 0x02: the chat key with the digest of its members and the link from the key before it. */
  wrapped:
    'AgJdWNn_IKXdyDZzYg7segfxREzdeArGUrKKIFeaPs5m-q-T1Z7vwA6X4ZrHCmXb8F8H3uDdifpNBkYlrHVe5jS82xvEiedJli8rQrpJo3jOSKJEYggoQZi4yhLkO5iq7HXyzw21DifXseoyD2cFKslyZtSTQancYu01a8LGm7vjzoO9eJYJfYltM-HWr9Y5_3XeioO0_4pAjAdn9poRBS7oHHXg63Hojg',
  dmChat: 'dm-e5fbfeaded23ed9b21d2bf49b0ca8d466bc1f704',
  members: '0a40a3a7f703cf344827d1692533b205b5ac52bdf79155aeb5c0a98110d4ad2c',
  link: '5767155748b6f76f3456497e888b7e0c294e4c73de8dac36fd270a477516e52b',
  msg: {
    nonce: 'kHkWPCbx4mnIBxMUb_UjSiPBVaZPNoRf',
    ciphertext:
      '-USswWLHBTaKEO0JOpmKgLA2u5C3QhXYB9SW99hihRFg-uaXyydEpDdd3k3fBZJswlW8XBkmF2S7f2ek4P9-_QPds2ms0UQCHAJ8jk18ZuvzxWr3lwcTnLNwXo77oXpSNs2SjRiLRtZ9QqIiAFp5QfdDi14Z0QrUAYzP-KBfcBd4o9ISvO5w80TDJMBpnRnciBIcEoXGzF3ozQ-Ve633O9u3SOICQfeO--vnokL1WWnAzBen_zxQIofWOD2TqIsqMhwfqDkOtWYW7msCotQitciwi_bP25awTecJTpp7C52b9BhVLbcFvcNCMLirRmq8PXaCgCDFURqrqYytQdUQSfU_AFZj7d68fj56aCSVg04',
  },
  title:
    'TiVbZ0esIAaKLlQIWtOcpLc8fmy-mBNFkPofRKBh-CrZ9H2fZk-8UKRWHFxPyv5B9Q1n83c86OyZSjLwpHNB34B589Bp8EbBdptWd7buCZ8EYtyCvv7v0ojO5PhYPDVbwVjUMFvrPbE9rlyiXyovwZ1k-ouOUGZN_7q842EBP0xWUppL1Yag5u3MEBZIjDnVEcCKlsAW61cxZ7nVel7J-gd0jMl9u5g-',
  media1: { ciphertext: '01d5bc9f15e09167255600d97bdf44fc5e348fc01e', key: '8l3GnItz1EJNJgFqKnhaGdciKIrCiTobhf3dryTyNmM', nonce: 'hKwcoGNaBjxFY9Bci2CqQ6oQez487Uu7' },
  media2: { ciphertext: '02710070c6eb53e7304a531940ed7c99ff19a5d27fb2956d6184', key: 'I7huDG8nO7xM_yDAC5qZ6ghhQfprJAo_aOY0auY2osM', nonce: 'y3cTkZrCsFThpOVh1FD1oRrkIhhJG2ek' },
  backup: {
    v: 1, kdf: 'scrypt', n: 65536, r: 8, p: 1,
    salt: 'ee8vHBbkZhhjgXCzNcRSJw',
    nonce: 'pLjqpv_HQp_YCNWF_B8q911-eHV_92Hd',
    ciphertext: 'f38xg6HCKVN-iJgZ_TPmIVxDRh2puGUSGLGmWM3aXoLn6f06x1KQYXxxJ4qVjx5g',
  },
  safety: '105644347596849848740696552705136879457438442627068373374226',
} as const;

const wrapCtx = { chatId: 'chat-1', epoch: 3, wrapperDid: 'did:plc:alice', recipientDid: 'did:plc:bob' };
const msgCtx = (chatKey: Uint8Array) => ({ chatKey, chatId: 'chat-1', epoch: 3, senderDid: 'did:plc:alice' });
const enc = new TextEncoder();

describe('version 1 data still decrypts', () => {
  const alice = keyPairFromSecretKey(unhex(V1.aliceSecret));
  const bob = keyPairFromSecretKey(unhex(V1.bobSecret));
  const chatKey = unhex(V1.chatKey);

  test('wrapped chat key', () => {
    const opened = unwrapChatKey(V1.wrapped, bob, alice.publicKey, wrapCtx);
    expect([hex(opened.chatKey), hex(opened.members), hex(opened.link)]).toEqual([V1.chatKey, V1.members, V1.link]);
  });
  test('direct-message chat ID', () => {
    expect(dmChatId('did:plc:bob', 'did:plc:alice')).toBe(V1.dmChat);
  });
  test('members digest and epoch link', () => {
    expect(hex(membersDigest(['did:plc:bob', 'did:plc:alice']))).toBe(V1.members);
    expect(hex(epochLink(unhex('11'.repeat(32)), wrapCtx))).toBe(V1.link);
  });
  test('a chat key in the first format is refused', () => {
    let code = '';
    try {
      unwrapChatKey(V1.wrappedV1, bob, alice.publicKey, wrapCtx);
    } catch (error) {
      code = (error as CryptoError).code;
    }
    expect(code).toBe('UnsupportedVersion');
  });
  test('message', () => {
    expect(decryptMessage(V1.msg, msgCtx(chatKey))).toEqual({ v: 1, text: 'Walk at 5? 🐕', replyTo: 7 });
  });
  test('title', () => {
    expect(decryptTitle(V1.title, { chatKey, chatId: 'chat-1', epoch: 3 })).toBe('Puppy class');
  });
  test('media, both formats', async () => {
    expect(await decryptMedia(unhex(V1.media1.ciphertext), V1.media1.key, V1.media1.nonce)).toEqual(enc.encode('woof'));
    expect(await decryptMedia(unhex(V1.media2.ciphertext), V1.media2.key, V1.media2.nonce)).toEqual(enc.encode('woof woof'));
  });
  test('key backup', async () => {
    expect(await restoreKeyBackup(V1.backup, 'correct horse battery staple')).toEqual(alice);
  });
  test('safety number', () => {
    expect(safetyNumber({ did: 'did:plc:alice', publicKey: alice.publicKey }, { did: 'did:plc:bob', publicKey: bob.publicKey }).digits).toBe(V1.safety);
  });
});

describe('the same inputs and randomness still produce the same bytes', () => {
  afterEach(() => setRandomSource(null));

  test('every format', async () => {
    setRandomSource(deterministicSource('dogpark-fixture-v1'));
    const alice = generateKeyPair();
    const bob = generateKeyPair();
    const chatKey = generateChatKey();
    expect(hex(alice.secretKey)).toBe(V1.aliceSecret);
    expect(hex(bob.secretKey)).toBe(V1.bobSecret);
    expect(hex(chatKey)).toBe(V1.chatKey);
    expect(wrapChatKey(chatKey, alice, bob.publicKey, wrapCtx, { members: unhex(V1.members), link: unhex(V1.link) })).toBe(V1.wrapped);
    expect(encryptMessage({ v: 1, text: 'Walk at 5? 🐕', replyTo: 7 }, msgCtx(chatKey))).toEqual(V1.msg);
    expect(encryptTitle('Puppy class', { chatKey, chatId: 'chat-1', epoch: 3 })).toBe(V1.title);
    const m1 = encryptMedia(enc.encode('woof'));
    expect({ ...m1, ciphertext: hex(m1.ciphertext) }).toEqual(V1.media1);
    const m2 = await encryptMediaChunked(enc.encode('woof woof'));
    expect({ ...m2, ciphertext: hex(m2.ciphertext) }).toEqual(V1.media2);
    expect(await createKeyBackup(alice.secretKey, 'correct horse battery staple')).toEqual(V1.backup);
  });
});
