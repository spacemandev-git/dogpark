/** The bounds the client contract shares between the realtime hub and its clients. */

import { expect, test } from 'bun:test';
import { VIEW_LIMIT_MAX, viewLimit } from './index.ts';

test('a view limit is a whole number from 0 to VIEW_LIMIT_MAX', () => {
  expect(viewLimit(20)).toBe(20);
  expect(viewLimit(20.9)).toBe(20);
  expect(viewLimit(-5)).toBe(0);
  expect(viewLimit(VIEW_LIMIT_MAX + 1)).toBe(VIEW_LIMIT_MAX);
  expect(viewLimit(Number.POSITIVE_INFINITY)).toBe(VIEW_LIMIT_MAX);
});
