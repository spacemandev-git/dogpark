/** Tests for the request log, health, error handling, body limits and rate limits. */

import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { createApp, loggedPath, RESERVED_PREFIXES } from './app.ts';
import type { AppEnv } from './context.ts';
import { createMemoryLogger } from './logger.ts';
import { createReconciler, syncRoutes } from './sync/index.ts';
import { createHarness } from './testing/harness.ts';

describe('requests', () => {
  test('the request log leaves out the token of a shared event link', () => {
    expect(loggedPath('/e/Zm9vYmFy')).toBe('/e/[redacted]');
    expect(loggedPath('/api/events/shared/Zm9vYmFy')).toBe('/api/events/shared/[redacted]');
    expect(loggedPath('/api/events/at:%2F%2Fdid:plc:abc/rsvp')).toBe('/api/events/at:%2F%2Fdid:plc:abc/rsvp');
    expect(loggedPath('/events')).toBe('/events');
  });

  test('the app serves only its own prefixes: no /healthz, no /auth, no /oauth', async () => {
    const h = await createHarness();
    expect(RESERVED_PREFIXES).toEqual(['/api', '/media', '/map', '/xrpc']);
    for (const path of ['/healthz', '/oauth/client-metadata.json', '/auth/login']) {
      expect((await h.request('GET', path)).status).toBe(404);
    }
  });

  test('no CORS: another origin gets no Access-Control-Allow-* headers, preflight or not', async () => {
    const h = await createHarness();
    const { app } = createApp(h.deps);
    const origin = 'https://evil.example';
    const read = await app.request('/api/me', { headers: { origin } });
    expect(read.headers.get('access-control-allow-origin')).toBeNull();
    expect(read.headers.get('access-control-allow-credentials')).toBeNull();
    const preflight = await app.request('/api/me', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
  });

});

describe('errors and limits', () => {
  test('unexpected errors become a generic 500 and are logged', async () => {
    const h = await createHarness();
    const log = createMemoryLogger();
    const boom = () => {
      const part = new Hono<AppEnv>();
      part.get('/api/boom', () => {
        throw new Error('database password is hunter2');
      });
      return part;
    };
    const { app } = createApp({ ...h.deps, log }, { parts: [boom] });
    const res = await app.request('/api/boom');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'InternalError', message: 'Something went wrong on our side. Please try again.' });
    expect(log.lines.some((l) => l.includes('unhandled error'))).toBe(true);
  });

  test('bad bodies are refused clearly', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const big = await h.request('POST', '/api/posts', { token: alice.token, body: { groupDid: 'did:plc:x', text: 'x'.repeat(300_000) } });
    expect(big.status).toBe(413);
    expect(big.body.error).toBe('PayloadTooLarge');
    const res = await h.request('POST', '/api/posts', { token: alice.token, headers: { 'content-type': 'application/json' }, body: undefined });
    expect(res.status).toBe(400);
    const app = createApp(h.deps).app;
    const notJson = await app.request('/api/posts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' }, h.env(alice));
    expect(notJson.status).toBe(400);
    expect((await notJson.json()).message).toBe('The request body is not valid JSON.');
    const list = await app.request('/api/posts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[1]' }, h.env(alice));
    expect(list.status).toBe(400);
  });

  test('writes are rate limited per person', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const { app } = createApp(h.deps, { rateLimits: { writes: { limit: 2, windowMs: 60_000 } } });
    const write = () => app.request('/api/me/e2ee', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' }, h.env(alice));
    // Refused as invalid, but counted: the limit is on attempts.
    expect((await write()).status).toBe(400);
    expect((await write()).status).toBe(400);
    const limited = await write();
    expect(limited.status).toBe(429);
    expect((await limited.json()).error).toBe('RateLimited');
    // Reads are not counted.
    expect((await app.request('/api/me', {}, h.env(alice))).status).toBe(200);
    h.clock.now += 60_000;
    expect((await write()).status).toBe(400);
  });

  test('location reports have a limit of their own', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const { app } = createApp(h.deps, { rateLimits: { writes: { limit: 100, windowMs: 60_000 }, location: { limit: 2, windowMs: 60_000 } } });
    const report = () => app.request('/api/me/location', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"latitude":37.76,"longitude":-122.42}' }, h.env(alice));
    expect((await report()).status).toBe(200);
    expect((await report()).status).toBe(200);
    expect((await report()).status).toBe(429);
    // Forgetting it is never limited.
    expect((await app.request('/api/me/location', { method: 'DELETE' }, h.env(alice))).status).toBe(200);
  });
});

// A request body made in JavaScript ends when its stream does. One off a socket need not end at
// all, and has no length to refuse it by, so the limit is checked where that can happen.
describe('over a real socket', () => {
  test('a body with no declared length is read only as far as the limit', async () => {
    const h = await createHarness();
    // The sync routes are a part the composition root mounts; the `/xrpc` case needs them here too.
    const sync = syncRoutes(h.deps, createReconciler(h.deps));
    const { app } = createApp(h.deps, { parts: [() => sync] });
    // Signed in, so the API route reads the body rather than stopping at "who are you".
    const alice = await h.user('alice');
    const server = Bun.serve({ port: 0, fetch: (request) => app.fetch(request, h.env(alice)) });
    try {
      const routes = [
        ['/api/posts', 413],
        ['/xrpc/com.atproto.space.notifySpaceUpdate', 400],
      ] as const;
      for (const [path, status] of routes) {
        let sent = 0;
        const chunk = new Uint8Array(64 * 1024).fill(0x20);
        // Never ends: an answer that waited for the whole body would never come.
        const endless = new ReadableStream<Uint8Array>({
          pull(controller) {
            sent += chunk.length;
            controller.enqueue(chunk);
          },
        });
        const res = await fetch(`http://localhost:${server.port}${path}`, {
          method: 'POST',
          body: endless,
          headers: { 'content-type': 'application/json' },
          duplex: 'half',
        } as RequestInit);
        expect(res.status).toBe(status);
        expect(sent).toBeLessThan(32 * 1024 * 1024);
      }
    } finally {
      await server.stop(true);
    }
  });
});
