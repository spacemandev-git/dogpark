// What the logger must never write, whatever a call site hands it.
import { describe, expect, test } from 'bun:test';
import { createMemoryLogger, scrubText } from './logger.ts';

// Shaped like a real one, and worth nothing.
const JWT = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJzZXJ2aWNlOmRvZ3BhcmstYXBpIn0.c2lnbmF0dXJlLWJ5dGVzLWhlcmU';

describe('logger', () => {
  test('an error that quotes the address it was calling loses the token in it', () => {
    const log = createMemoryLogger();
    // What the SpacetimeDB client's socket says when the database is not there yet.
    const error = new Error(`WebSocket connection to 'ws://dogpark-stdb.internal:3000/v1/database/dogpark/subscribe?token=${JWT}&compression=None' failed`);
    log.warn('index error', { error });
    const line = log.lines[0]!;
    expect(line).not.toContain(JWT);
    expect(line).not.toContain(JWT.split('.')[1]!);
    expect(line).toContain('subscribe?token=[redacted]&compression=None');
    expect(line).toContain('dogpark-stdb.internal');
  });

  test('a token is taken out of any text, and out of the message', () => {
    const log = createMemoryLogger();
    log.info(`refused Bearer ${JWT}`, { note: `callback was /auth/callback?code=abc123&state=xyz`, nested: { detail: [`cut short: ${JWT.slice(0, 40)}`] } });
    const line = log.lines[0]!;
    expect(line).not.toContain('eyJ');
    expect(line).not.toContain('abc123');
    expect(line).toContain('state=xyz');
  });

  test('fields with secret names are replaced, and ordinary text is left alone', () => {
    const log = createMemoryLogger();
    log.info('request', { method: 'GET', path: '/api/groups/did:plc:abc?limit=20', sessionToken: 'opaque', ms: 3 });
    const out = JSON.parse(log.lines[0]!) as Record<string, unknown>;
    expect(out).toMatchObject({ method: 'GET', path: '/api/groups/did:plc:abc?limit=20', sessionToken: '[redacted]', ms: 3 });
    expect(scrubText('Dog Park is starting up. Try again in a few seconds.')).toBe('Dog Park is starting up. Try again in a few seconds.');
  });
});
