/** Reading a poll and its tally back from the index. */

import { describe, expect, test } from 'bun:test';
import { parsePoll, parseTally, pollOpen, samePoll } from './poll.ts';

// The option rules and the closing time are proved where they apply: routes/content.test.ts and
// sync/reconciler.test.ts in packages/api.

describe('reading the index', () => {
  test('parsePoll and parseTally survive bad JSON', () => {
    expect(parsePoll('')).toBeNull();
    expect(parsePoll('{')).toBeNull();
    expect(parsePoll('{"options":["A",1],"endsAt":5}')).toBeNull();
    expect(parsePoll('{"options":["A","B"],"endsAt":5}')).toEqual({ options: ['A', 'B'], endsAt: 5 });
    expect(parseTally('[3,"x",-1]', 4)).toEqual([3, 0, 0, 0]);
    expect(parseTally('nope', 2)).toEqual([0, 0]);
  });

  test('samePoll ignores how the JSON is written', () => {
    expect(samePoll('{"options":["A","B"],"endsAt":5}', '{"endsAt":5,"options":["A","B"]}')).toBe(true);
    expect(samePoll('{"options":["A","B"],"endsAt":5}', '{"options":["A","C"],"endsAt":5}')).toBe(false);
    expect(samePoll('', '')).toBe(true);
    expect(samePoll('', '{"options":["A","B"],"endsAt":5}')).toBe(false);
  });

  test('a poll is open until the moment it ends', () => {
    expect(pollOpen({ options: [], endsAt: 10 }, 9)).toBe(true);
    expect(pollOpen({ options: [], endsAt: 10 }, 10)).toBe(false);
  });
});
