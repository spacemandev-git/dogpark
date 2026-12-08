/**
 * The module's own working of a direct message's ID must be the clients'. If the two ever
 * differed, nobody could start a direct message.
 */

import { expect, test } from 'bun:test';
import { dmChatId as cryptoDmChatId } from '../../packages/crypto/src/index.ts';
import { dmChatId } from './dm-id.ts';

test('the module derives the same direct-message ID as the crypto package', () => {
  expect(dmChatId('did:plc:bob', 'did:plc:alice')).toBe('dm-e5fbfeaded23ed9b21d2bf49b0ca8d466bc1f704');
  const dids = [
    'did:plc:alice',
    'did:plc:bob',
    'did:web:example.com',
    'did:web:example.com:people:carol',
    'did:plc:ewvi7nxzyoun6zhxrhs64oiz',
    // Long enough that the hash runs over several blocks.
    `did:web:${'a'.repeat(200)}.example`,
    `did:plc:${'z'.repeat(55)}`,
  ];
  for (const a of dids) {
    for (const b of dids) {
      if (a === b) continue;
      expect(dmChatId(a, b)).toBe(cryptoDmChatId(a, b));
      expect(dmChatId(a, b)).toBe(dmChatId(b, a));
    }
  }
});

test('there is no direct message with oneself, or with a name that is not ASCII', () => {
  expect(dmChatId('did:plc:alice', 'did:plc:alice')).toBeNull();
  expect(dmChatId('did:plc:alice', '')).toBeNull();
  expect(dmChatId('did:plc:alice', 'did:plc:böb')).toBeNull();
});
