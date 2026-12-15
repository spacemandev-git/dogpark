/** The realtime wire's JSON: bigints survive the round trip, and nothing else is mistaken for one. */

import { expect, test } from 'bun:test';
import { decodeWire, encodeWire, sseEvent, subscriptionKey } from './index.ts';

test('bigints round-trip, at any depth, including the extremes of a Postgres bigint', () => {
  const value = {
    id: 9_223_372_036_854_775_807n,
    low: -9_223_372_036_854_775_808n,
    zero: 0n,
    rows: [{ id: 42n, seq: 7, text: 'hi' }],
    nested: { deeper: [1n, 2, '3'] },
  };
  const text = encodeWire(value);
  expect(text).not.toContain('n"');
  expect(decodeWire(text)).toEqual(value);
  expect(typeof (decodeWire(encodeWire({ id: 1n })) as { id: unknown }).id).toBe('bigint');
});

test('only an object with exactly the tag and a decimal is read as a bigint', () => {
  expect(decodeWire('{"$bigint":"12","other":1}')).toEqual({ $bigint: '12', other: 1 });
  expect(decodeWire('{"$bigint":"12x"}')).toEqual({ $bigint: '12x' });
  expect(decodeWire('{"$bigint":12}')).toEqual({ $bigint: 12 });
  expect(decodeWire('{"$bigint":"123456789012345678901"}')).toEqual({ $bigint: '123456789012345678901' });
  // A person's text that happens to look like the tag stays text: it is inside a string.
  expect(decodeWire(encodeWire({ text: '{"$bigint":"1"}' }))).toEqual({ text: '{"$bigint":"1"}' });
  expect(() => decodeWire('not json')).toThrow();
});

test('an encoded value is one line, so it is always one SSE data field', () => {
  const text = encodeWire({ body: 'line one\nline two\r\n\n', id: 5n });
  expect(text).not.toMatch(/[\r\n]/);
  expect(sseEvent('rows', text)).toBe(`event: rows\ndata: ${text}\n\n`);
});

test('a subscription key is the same for the same rows, and only then', () => {
  expect(subscriptionKey({ users: ['b', 'a', 'b'] })).toBe(subscriptionKey({ users: ['a', 'b'] }));
  expect(subscriptionKey({ users: ['a', 'b'] })).not.toBe(subscriptionKey({ users: ['a'] }));
  // A view's numbers are limits, compared as the view applies them.
  expect(subscriptionKey({ view: 'group_posts', args: ['g', 20.7] })).toBe(subscriptionKey({ view: 'group_posts', args: ['g', 20] }));
  expect(subscriptionKey({ view: 'group_posts', args: ['g', 501] })).toBe(subscriptionKey({ view: 'group_posts', args: ['g', 500] }));
  expect(subscriptionKey({ view: 'group_posts', args: ['g', 20] })).not.toBe(subscriptionKey({ view: 'group_posts', args: ['g', 21] }));
  expect(subscriptionKey({ view: 'group_posts', args: ['g', 20] })).not.toBe(subscriptionKey({ view: 'channel_messages', args: ['g', 20] }));
  // A DID list and a view can never collide, nor can arguments that join to the same text.
  expect(subscriptionKey({ view: 'post_by_uri', args: ['a,b'] })).not.toBe(subscriptionKey({ view: 'post_by_uri', args: ['a', 'b'] }));
  expect(subscriptionKey({ users: ['view'] })).not.toBe(subscriptionKey({ view: 'my_chats', args: [] }));
});
