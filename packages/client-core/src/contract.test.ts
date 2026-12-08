/** Compile-time and runtime checks that client-core plugs into the real `@dogpark/stdb` client. */

import { expect, test } from 'bun:test';
import { connectRealtime } from '@dogpark/stdb';
import type { ConnectRealtime } from './session.ts';

test('the real connectRealtime fits the factory createDogPark takes', () => {
  const factory: ConnectRealtime = connectRealtime;
  expect(typeof factory).toBe('function');
});
