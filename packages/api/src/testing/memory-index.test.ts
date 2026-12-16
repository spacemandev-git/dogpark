/**
 * The in-memory index where it must match the Postgres one on a point a route test does not reach
 * (the same case is in `src/lib/server/social/index/index.test.ts`).
 */

import { expect, test } from 'bun:test';
import { createMemoryIndex } from './memory-index.ts';

const row = (did: string, handle: string, updatedAt: number) => ({
  did,
  handle,
  displayName: '',
  avatarUrl: '',
  bio: '',
  e2eePublicKey: '',
  createdAt: 0,
  updatedAt,
});

test('a handle that moved belongs to its newer holder', async () => {
  const index = createMemoryIndex();
  await index.putUser(row('did:plc:first', 'shared.test', 1));
  expect(index.getUserByHandle('shared.test')?.did).toBe('did:plc:first');
  await index.putUser(row('did:plc:second', 'shared.test', 2));
  expect(index.getUserByHandle('shared.test')?.did).toBe('did:plc:second');
  await index.putUser(row('did:plc:first', 'renamed.test', 3));
  expect(index.getUserByHandle('shared.test')?.did).toBe('did:plc:second');
});
