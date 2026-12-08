/** The rules for a poll's options, and reading the poll and its tally back from the index. */

import { describe, expect, test } from 'bun:test';
import { checkPollOptions, parsePoll, parseTally, pollFromRecord, pollOpen, POLL_DURATION_MS, samePoll } from './poll.ts';

describe('checkPollOptions', () => {
  test('trims, and takes 2 to 6 distinct options', () => {
    expect(checkPollOptions([' Yes ', 'No'])).toEqual({ options: ['Yes', 'No'] });
    expect(checkPollOptions(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual({ options: ['a', 'b', 'c', 'd', 'e', 'f'] });
  });

  test('refuses too few, too many, empty, too long, repeated and non-lists', () => {
    for (const bad of [['one'], ['1', '2', '3', '4', '5', '6', '7'], ['Yes', ' '], ['Yes', 'x'.repeat(101)], ['Yes', 'YES'], ['Yes', 3], 'Yes,No', null]) {
      expect('error' in checkPollOptions(bad)).toBe(true);
    }
  });
});

describe('pollFromRecord', () => {
  test('closes a day after the post, whatever the record says', () => {
    expect(pollFromRecord({ options: ['A', 'B'], endsAt: '2099-01-01T00:00:00.000Z' }, 1000)).toEqual({ options: ['A', 'B'], endsAt: 1000 + POLL_DURATION_MS });
  });

  test('a malformed poll is none', () => {
    expect(pollFromRecord({ options: ['A'] }, 0)).toBeNull();
    expect(pollFromRecord('A,B', 0)).toBeNull();
    expect(pollFromRecord(undefined, 0)).toBeNull();
  });
});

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
