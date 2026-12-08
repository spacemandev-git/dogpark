/** Tests for serving the web app, the boot app, error handling, body limits and rate limits. */

import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createBootApp, loggedPath } from './app.ts';
import type { AppEnv } from './context.ts';
import { createMemoryLogger } from './logger.ts';
import { createHarness } from './testing/harness.ts';

describe('serving', () => {
  test('the built web app, with an SPA fallback that never covers server paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dogpark-web-'));
    try {
      await writeFile(join(dir, 'index.html'), '<!doctype html><title>Dog Park</title>');
      await mkdir(join(dir, '_app', 'immutable'), { recursive: true });
      await writeFile(join(dir, '_app', 'immutable', 'app.js'), 'console.log(1)');
      const h = await createHarness({ env: { WEB_DIR: dir } });
      const shared = await h.request('GET', '/e/sometoken');
      expect(shared.status).toBe(200);
      expect(shared.body).toContain('<title>Dog Park</title>');
      expect(shared.headers.get('cache-control')).toBe('no-cache');
      const asset = await h.request('GET', '/_app/immutable/app.js');
      expect(asset.body).toBe('console.log(1)');
      expect(asset.headers.get('cache-control')).toContain('immutable');
      // An installed app finds a new version through these two, so no cache may keep them.
      await writeFile(join(dir, 'service-worker.js'), 'self');
      await writeFile(join(dir, 'manifest.webmanifest'), '{}');
      expect((await h.request('GET', '/service-worker.js')).headers.get('cache-control')).toBe('no-cache');
      const manifest = await h.request('GET', '/manifest.webmanifest');
      expect(manifest.headers.get('cache-control')).toBe('no-cache');
      expect(manifest.headers.get('content-type')).toContain('application/manifest+json');
      // A script from an older build is gone, and the page is not sent in its place.
      const gone = await h.request('GET', '/_app/immutable/old-build.js');
      expect(gone.status).toBe(404);
      for (const path of ['/api/nope', '/auth/nope', '/media/x', '/map/x', '/xrpc/x', '/oauth/x', '/.well-known/x']) {
        const res = await h.request('GET', path);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('NotFound');
      }
      const escape = await h.request('GET', '/%2e%2e/%2e%2e/etc/passwd');
      expect(escape.body).toContain('<title>Dog Park</title>');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the request log leaves out the token of a shared event link', () => {
    expect(loggedPath('/e/Zm9vYmFy')).toBe('/e/[redacted]');
    expect(loggedPath('/api/events/shared/Zm9vYmFy')).toBe('/api/events/shared/[redacted]');
    expect(loggedPath('/api/events/at:%2F%2Fdid:plc:abc/rsvp')).toBe('/api/events/at:%2F%2Fdid:plc:abc/rsvp');
    expect(loggedPath('/events')).toBe('/events');
  });

  test('health reports the index connection', async () => {
    const h = await createHarness();
    const res = await h.request('GET', '/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, index: 'connected' });
    expect((await h.request('GET', '/livez')).status).toBe(200);
  });

  test('the boot app serves OIDC documents and nothing else', async () => {
    const h = await createHarness();
    const boot = createBootApp(h.deps, h.oidc, () => ({ index: 'connecting' }));
    // The app-link documents are not served until the owner has signed the apps and said with what.
    expect((await boot.request('/.well-known/assetlinks.json')).status).toBe(503);
    expect((await boot.request('/.well-known/jwks.json')).status).toBe(200);
    expect((await boot.request('/.well-known/openid-configuration')).status).toBe(200);
    expect((await boot.request('/healthz')).status).toBe(503);
    // Fly routes nobody here until this answers, and the index cannot connect until Fly does.
    expect((await boot.request('/livez')).status).toBe(200);
    const api = await boot.request('/api/me');
    expect(api.status).toBe(503);
    expect(await api.json()).toMatchObject({ error: 'UpstreamFailure' });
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
    const { app } = createApp({ ...h.deps, log }, { oidc: h.oidc, parts: [boom] });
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
    const app = createApp(h.deps, { oidc: h.oidc }).app;
    const notJson = await app.request('/api/posts', { method: 'POST', headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' }, body: '{nope' });
    expect(notJson.status).toBe(400);
    expect((await notJson.json()).message).toBe('The request body is not valid JSON.');
    const list = await app.request('/api/posts', { method: 'POST', headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' }, body: '[1]' });
    expect(list.status).toBe(400);
  });

  test('the app-link documents are served once the apps’ signing identities are configured', async () => {
    const bare = await createHarness();
    expect((await bare.request('GET', '/.well-known/assetlinks.json')).status).toBe(404);
    expect((await bare.request('GET', '/.well-known/apple-app-site-association')).status).toBe(404);

    const fingerprint = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(':');
    const h = await createHarness({ env: { ANDROID_CERT_FINGERPRINTS: fingerprint, APPLE_APP_IDS: 'ABCDE12345.space.dogpark.app' } });
    const android = await h.request('GET', '/.well-known/assetlinks.json');
    expect(android.status).toBe(200);
    expect(android.body).toEqual([
      { relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'space.dogpark.app', sha256_cert_fingerprints: [fingerprint] } },
    ]);
    const apple = await h.request('GET', '/.well-known/apple-app-site-association');
    expect(apple.status).toBe(200);
    expect(apple.headers.get('content-type')).toContain('application/json');
    expect(apple.body).toEqual({ applinks: { details: [{ appIDs: ['ABCDE12345.space.dogpark.app'], components: [{ '/': '/e/*' }] }] } });

    // A mistyped value stops the API at boot, where it is seen, and not on someone's phone.
    await expect(createHarness({ env: { ANDROID_CERT_FINGERPRINTS: 'not-a-fingerprint' } })).rejects.toThrow('ANDROID_CERT_FINGERPRINTS');
    await expect(createHarness({ env: { APPLE_APP_IDS: 'space.dogpark.app' } })).rejects.toThrow('APPLE_APP_IDS');
  });

  test('writes and sign-ins are rate limited', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const { app } = createApp(h.deps, { oidc: h.oidc, rateLimits: { writes: { limit: 2, windowMs: 60_000 }, signIn: { limit: 2, windowMs: 60_000 } } });
    const write = () => app.request('/api/me/profile', { method: 'PATCH', headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' }, body: '{"bio":"Walks at dawn"}' });
    expect((await write()).status).toBe(200);
    expect((await write()).status).toBe(200);
    const limited = await write();
    expect(limited.status).toBe(429);
    expect((await limited.json()).error).toBe('RateLimited');
    // Reads are not counted.
    expect((await app.request('/api/me', { headers: { authorization: `Bearer ${alice.token}` } })).status).toBe(200);
    h.clock.now += 60_000;
    expect((await write()).status).toBe(200);

    const login = () => app.request('/auth/login?identifier=bob.test', { headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect((await login()).status).toBe(302);
    expect((await login()).status).toBe(302);
    expect((await login()).status).toBe(429);
    expect((await app.request('/auth/login?identifier=bob.test', { headers: { 'x-forwarded-for': '203.0.113.10' } })).status).toBe(302);
  });

  test('location reports have a limit of their own', async () => {
    const h = await createHarness();
    const alice = await h.user('alice');
    const { app } = createApp(h.deps, { oidc: h.oidc, rateLimits: { writes: { limit: 100, windowMs: 60_000 }, signIn: { limit: 100, windowMs: 60_000 }, location: { limit: 2, windowMs: 60_000 } } });
    const report = () => app.request('/api/me/location', { method: 'PUT', headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' }, body: '{"latitude":37.76,"longitude":-122.42}' });
    expect((await report()).status).toBe(200);
    expect((await report()).status).toBe(200);
    expect((await report()).status).toBe(429);
    // Forgetting it is never limited.
    expect((await app.request('/api/me/location', { method: 'DELETE', headers: { authorization: `Bearer ${alice.token}` } })).status).toBe(200);
  });
});

// A request body made in JavaScript ends when its stream does. One off a socket need not end at
// all, and has no length to refuse it by, so the limit is checked where that can happen.
describe('over a real socket', () => {
  test('a body with no declared length is read only as far as the limit', async () => {
    const h = await createHarness();
    const { app } = createApp(h.deps, { oidc: h.oidc });
    const server = Bun.serve({ port: 0, fetch: (request, srv) => app.fetch(request, { server: srv }) });
    try {
      const routes = [
        ['/api/auth/dev-login', 413],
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
