/** The name rules as tables: what a slug, a custom domain and a `Host` header may be. */

import { describe, expect, test } from 'bun:test';
import { checkDomain, normalizeHost, slugProblem } from './names.ts';

describe('slugs', () => {
  test.each([
    ['bonfire', null],
    ['a1b', null],
    ['knit-and-natter', null],
    ['ab', 'length'],
    ['a'.repeat(31), 'length'],
    ['Bonfire', 'characters'],
    ['bon_fire', 'characters'],
    ['café', 'characters'],
    ['-bonfire', 'hyphens'],
    ['bonfire-', 'hyphens'],
    ['xn--bcher-kva', 'hyphens'],
    ['www', 'reserved'],
    ['pds', 'reserved'],
    ['groups', 'reserved'],
    ['pack', 'reserved'],
    ['support', 'reserved'],
    ['sup-port', 'reserved'],
    ['dogpark', 'reserved'],
    ['dogpark-help', 'reserved'],
    ['the-dogpark-team', 'reserved'],
    ['admin', 'reserved'],
    ['_dmarc', 'characters']
  ] as const)('%p -> %p', (slug, problem) => {
    expect(slugProblem(slug)).toBe(problem);
  });
});

describe('custom domains', () => {
  const ours = ['dogpark.space', 'localhost'];
  test.each([
    ['example.com', 'example.com'],
    ['Club.Example.COM.', 'club.example.com'],
    ['https://example.com/path', 'example.com'],
    ['example.com:443', 'example.com'],
    ['bücher.de', 'xn--bcher-kva.de']
  ])('%p is claimable as %p', (input, host) => {
    expect(checkDomain(input, ours)).toEqual({ ok: true, host });
  });

  test.each([
    ['dogpark.space', 'ours'],
    ['bonfire.dogpark.space', 'ours'],
    ['x.pack.dogpark.space', 'ours'],
    ['DOGPARK.SPACE.', 'ours'],
    ['127.0.0.1', 'ip'],
    ['10.1.2.3', 'ip'],
    ['[::1]', 'ip'],
    ['2001:db8::1', 'ip'],
    ['0x7f000001', 'ip'],
    ['intranet', 'single-label'],
    ['', 'invalid'],
    ['exa mple.com', 'invalid'],
    ['user@example.com', 'invalid'],
    ['-bad.example.com', 'invalid'],
    ['printer.local', 'invalid'],
    ['foo.localhost', 'ours']
  ] as const)('%p is refused: %p', (input, problem) => {
    expect(checkDomain(input, ours)).toEqual({ ok: false, problem });
  });
});

describe('Host headers', () => {
  test.each([
    ['Bonfire.DogPark.Space', 'bonfire.dogpark.space'],
    ['bonfire.localhost:5173', 'bonfire.localhost'],
    ['example.com.', 'example.com'],
    ['[::1]:5173', '[::1]'],
    ['example.com:abc', null],
    ['evil.com/x', null],
    ['', null]
  ])('%p -> %p', (raw, key) => {
    expect(normalizeHost(raw)).toBe(key);
  });
});
