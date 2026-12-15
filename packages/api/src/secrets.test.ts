/** Tests for keyed signing, sealing and tokens. */

import { describe, expect, test } from 'bun:test';
import { createSecrets } from './secrets.ts';

const SECRET = Buffer.alloc(32, 7).toString('base64url');

describe('secrets', () => {
  test('signatures verify only for the same purpose and payload', () => {
    const s = createSecrets(SECRET);
    const sig = s.sign('a', 'hello');
    expect(s.verify('a', 'hello', sig)).toBe(true);
    expect(s.verify('b', 'hello', sig)).toBe(false);
    expect(s.verify('a', 'hello!', sig)).toBe(false);
    expect(s.verify('a', 'hello', sig.slice(1))).toBe(false);
  });

  test('sealed values open only for their purpose and secret', async () => {
    const s = createSecrets(SECRET);
    const sealed = await s.seal('oauth-session', 'top secret');
    expect(sealed).not.toContain('top secret');
    expect(await s.open('oauth-session', sealed)).toBe('top secret');
    expect(await s.open('auth-code', sealed)).toBeNull();
    expect(await createSecrets(Buffer.alloc(32, 8).toString('base64url')).open('oauth-session', sealed)).toBeNull();
    expect(await s.open('oauth-session', sealed.slice(0, -2) + 'AA')).toBeNull();
    expect(await s.open('oauth-session', 'garbage')).toBeNull();
  });

  test('tokens carry claims until they expire, and only for their purpose', () => {
    let now = 1_000_000;
    const s = createSecrets(SECRET, () => now);
    const token = s.issueToken('ticket', { e: 'x', a: 'y' }, 1000);
    expect(s.readToken<{ e: string }>('ticket', token)?.e).toBe('x');
    expect(s.readToken('media', token)).toBeNull();
    const [payload, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ e: 'other', a: 'y', exp: now + 1000 })).toString('base64url');
    expect(s.readToken('ticket', `${forged}.${sig}`)).toBeNull();
    expect(s.readToken('ticket', `${payload}`)).toBeNull();
    now += 1001;
    expect(s.readToken('ticket', token)).toBeNull();
  });

  test('random tokens carry 32 bytes and differ', () => {
    const s = createSecrets(SECRET);
    expect(s.randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.randomToken(16)).not.toBe(s.randomToken(16));
  });

  test('a short secret is refused', () => {
    expect(() => createSecrets('abc')).toThrow();
  });
});
