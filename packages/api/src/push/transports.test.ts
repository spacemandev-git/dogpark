/**
 * The real Web Push transport against a local stand-in for a browser push service, on a free
 * port. Proves the request it builds (auth, path, headers, body) and how it reads success, gone
 * subscriptions and transient failures.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { generateVAPIDKeys } from 'web-push';
import { createWebPushTransport, type PushMessage } from './transports.ts';

const message: PushMessage = { title: 'New message from Sam', body: '', url: '/chats/c1', tag: 'chat:c1' };
const servers: { stop: () => void }[] = [];
afterAll(() => servers.forEach((s) => s.stop()));

describe('Web Push', () => {
  test('encrypts with aes128gcm, signs VAPID, and reads gone and transient answers', async () => {
    const vapid = generateVAPIDKeys();
    // A real browser subscription key pair, so encryption runs for real.
    const { publicKey } = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', publicKey)).toString('base64url');
    const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    const seen: Request[] = [];
    const bodies: Uint8Array[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        seen.push(req);
        bodies.push(new Uint8Array(await req.arrayBuffer()));
        const path = new URL(req.url).pathname;
        if (path === '/gone') return new Response(null, { status: 410 });
        // What a push service answers for a subscription the browser has unsubscribed.
        if (path === '/unsubscribed') return new Response(null, { status: 404 });
        if (path === '/slow') return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
        return new Response(null, { status: 201 });
      },
    });
    servers.push(server);
    const sub = (path: string) => JSON.stringify({ endpoint: `http://127.0.0.1:${server.port}${path}`, keys: { p256dh, auth } });
    const web = createWebPushTransport({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: 'mailto:test@dogpark.test' });

    expect(await web.send(sub('/ok'), message)).toEqual({ ok: true });
    const req = seen[0]!;
    expect(req.method).toBe('POST');
    expect(req.headers.get('content-encoding')).toBe('aes128gcm');
    expect(req.headers.get('ttl')).toBe('86400');
    expect(req.headers.get('topic')).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(req.headers.get('authorization')).toStartWith(`vapid t=`);
    expect(req.headers.get('authorization')).toContain(`k=${vapid.publicKey}`);
    // The payload is encrypted: the title is not readable on the wire.
    expect(new TextDecoder('latin1').decode(bodies[0]!)).not.toContain('New message');

    expect(await web.send(sub('/gone'), message)).toMatchObject({ ok: false, gone: true });
    expect(await web.send(sub('/unsubscribed'), message)).toMatchObject({ ok: false, gone: true, retryable: false });
    expect(await web.send(sub('/slow'), message)).toMatchObject({ ok: false, gone: false, retryable: true, retryAfterMs: 5000 });
    expect(await web.send('{"endpoint":1}', message)).toMatchObject({ ok: false, gone: true });
  });
});
