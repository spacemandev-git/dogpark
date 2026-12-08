/**
 * The real transports against local stand-ins for Google, Apple and a browser push service, on
 * free ports. Proves the request each one builds (auth, path, headers, body) and how each reads
 * success, gone tokens and transient failures. TLS is not exercised: APNs is tested over h2c.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import http2 from 'node:http2';
import { exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from 'jose';
import { generateVAPIDKeys } from 'web-push';
import { createApnsTransport, createFcmTransport, createWebPushTransport, type PushMessage } from './transports.ts';

const message: PushMessage = { title: 'New message from Sam', body: '', url: '/chats/c1', tag: 'chat:c1' };
const servers: { stop: () => void }[] = [];
afterAll(() => servers.forEach((s) => s.stop()));

describe('FCM HTTP v1', () => {
  test('exchanges a service-account JWT for a token, sends, and reads errors', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const pkcs8 = await exportPKCS8(privateKey);
    const spki = await importSPKI(await exportSPKI(publicKey), 'RS256');
    let tokenExchanges = 0;
    const sends: { auth: string | null; body: { message: Record<string, unknown> } }[] = [];
    let flaky = 0;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/token') {
          const form = new URLSearchParams(await req.text());
          const { payload } = await jwtVerify(form.get('assertion')!, spki, { audience: `http://127.0.0.1:${server.port}/token` });
          expect(payload.iss).toBe('push@test.iam.gserviceaccount.com');
          expect(payload.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
          tokenExchanges++;
          return Response.json({ access_token: `ya29.token${tokenExchanges}`, expires_in: 3600 });
        }
        expect(url.pathname).toBe('/v1/projects/dogpark-test/messages:send');
        const body = (await req.json()) as { message: { token: string } & Record<string, unknown> };
        sends.push({ auth: req.headers.get('authorization'), body });
        if (body.message.token.startsWith('dead')) {
          return Response.json({ error: { code: 404, status: 'NOT_FOUND', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }, { status: 404 });
        }
        if (body.message.token.startsWith('busy') && flaky++ === 0) {
          return Response.json({ error: { status: 'UNAVAILABLE' } }, { status: 503, headers: { 'retry-after': '2' } });
        }
        return Response.json({ name: 'projects/dogpark-test/messages/1' });
      },
    });
    servers.push(server);
    const origin = `http://127.0.0.1:${server.port}`;
    const account = JSON.stringify({
      type: 'service_account', project_id: 'dogpark-test', client_email: 'push@test.iam.gserviceaccount.com', private_key: pkcs8, token_uri: `${origin}/token`,
    });
    const fcm = createFcmTransport(account, { endpoint: origin });
    const token = 'fcmToken:APA91bExampleExampleExample';

    expect(await fcm.send(token, message)).toEqual({ ok: true });
    expect(await fcm.send(token, message)).toEqual({ ok: true });
    expect(tokenExchanges).toBe(1);
    expect(sends[0]!.auth).toBe('Bearer ya29.token1');
    expect(sends[0]!.body.message).toMatchObject({
      token,
      notification: { title: 'New message from Sam', body: '' },
      data: { url: '/chats/c1', tag: 'chat:c1' },
      android: { collapse_key: 'chat:c1' },
    });

    expect(await fcm.send(`dead${token}`, message)).toMatchObject({ ok: false, gone: true, retryable: false });
    expect(await fcm.send(`busy${token}`, message)).toMatchObject({ ok: false, gone: false, retryable: true, retryAfterMs: 2000 });
    expect(await fcm.send('not a token!', message)).toMatchObject({ ok: false, gone: true });
  });
});

describe('APNs over HTTP/2', () => {
  test('signs an ES256 provider token and reads Apple’s answers', async () => {
    const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
    const pem = await exportPKCS8(privateKey);
    const seen: { path: string; headers: http2.IncomingHttpHeaders; body: string }[] = [];
    const server = http2.createServer();
    server.on('stream', (stream, headers) => {
      let body = '';
      stream.on('data', (c: Buffer) => (body += c.toString()));
      stream.on('end', async () => {
        seen.push({ path: String(headers[':path']), headers, body });
        const auth = String(headers.authorization ?? '').replace(/^bearer /, '');
        try {
          const { protectedHeader, payload } = await jwtVerify(auth, publicKey);
          expect(protectedHeader.kid).toBe('KEYID12345');
          expect(payload.iss).toBe('TEAMID1234');
        } catch {
          stream.respond({ ':status': 403 });
          stream.end(JSON.stringify({ reason: 'InvalidProviderToken' }));
          return;
        }
        const token = String(headers[':path']).split('/').pop()!;
        if (token.startsWith('dead')) {
          stream.respond({ ':status': 410 });
          stream.end(JSON.stringify({ reason: 'Unregistered', timestamp: 1 }));
        } else if (token.startsWith('bad0')) {
          stream.respond({ ':status': 400 });
          stream.end(JSON.stringify({ reason: 'BadDeviceToken' }));
        } else if (token.startsWith('5e7')) {
          stream.respond({ ':status': 503 });
          stream.end(JSON.stringify({ reason: 'ServiceUnavailable' }));
        } else {
          stream.respond({ ':status': 200, 'apns-id': 'x' });
          stream.end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push({ stop: () => server.close() });
    const port = (server.address() as { port: number }).port;
    const apns = createApnsTransport({
      key: pem, keyId: 'KEYID12345', teamId: 'TEAMID1234', bundleId: 'space.dogpark.app', production: false, origin: `http://127.0.0.1:${port}`,
    });

    const good = 'ab'.repeat(32);
    expect(await apns.send(good, message)).toEqual({ ok: true });
    expect(seen[0]!.path).toBe(`/3/device/${good}`);
    expect(seen[0]!.headers['apns-topic']).toBe('space.dogpark.app');
    expect(seen[0]!.headers['apns-push-type']).toBe('alert');
    expect(seen[0]!.headers['apns-collapse-id']).toBe('chat:c1');
    expect(JSON.parse(seen[0]!.body)).toEqual({
      aps: { alert: { title: 'New message from Sam', body: '' }, sound: 'default', 'thread-id': 'chat:c1' },
      url: '/chats/c1',
    });
    expect(await apns.send(`dead${'0'.repeat(60)}`, message)).toMatchObject({ ok: false, gone: true });
    expect(await apns.send(`bad0${'0'.repeat(60)}`, message)).toMatchObject({ ok: false, gone: true });
    expect(await apns.send(`5e7${'0'.repeat(61)}`, message)).toMatchObject({ ok: false, gone: false, retryable: true });
    // Not hex: refused before any request, so a token can never change the request path.
    expect(await apns.send('../../3/device/x', message)).toMatchObject({ ok: false, gone: true });
    apns.close?.();
  });
});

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
    expect(await web.send(sub('/slow'), message)).toMatchObject({ ok: false, gone: false, retryable: true, retryAfterMs: 5000 });
    expect(await web.send('{"endpoint":1}', message)).toMatchObject({ ok: false, gone: true });
  });
});
