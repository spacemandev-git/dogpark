/**
 * `guardedFetch`, the `fetch` the atproto libraries are given, against a local server standing in
 * for somebody's PDS. The test resolver knows a few made-up names and nothing else, so no test
 * reaches the internet; the allow hook lets `pds.test` (and only it) reach 127.0.0.1.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { guardedFetch, type FetchGuard } from './ssrf.ts';

const BOMB = gzipSync(new Uint8Array(8 * 1024 * 1024));

const RESOLVE: Record<string, string[]> = {
  'pds.test': ['127.0.0.1'],
  'private.test': ['10.0.0.5'],
  // One public answer and one private: the name is refused, whichever would have been used.
  'mixed.test': ['93.184.216.34', '127.0.0.1'],
  'fly.test': ['fdaa:0:1::3'],
};

const guard: FetchGuard = {
  resolve: async (host) => RESOLVE[host] ?? [],
  allow: (host, address) => host === 'pds.test' && (address === '' || address === '127.0.0.1'),
};

const hits: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let port = 0;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      hits.push(url.pathname);
      if (url.pathname === '/redirect') return new Response(null, { status: 302, headers: { location: '/secret' } });
      // Endless, a few hundred bytes that decompress to megabytes, and headers then silence.
      if (url.pathname === '/endless') return new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(64 * 1024)) }));
      if (url.pathname === '/bomb') return new Response(BOMB, { headers: { 'content-encoding': 'gzip', 'content-type': 'application/json' } });
      if (url.pathname === '/stall') return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{')) }));
      return Response.json({ method: req.method, host: req.headers.get('host'), dpop: req.headers.get('dpop'), body: await req.text() });
    },
  });
  port = server.port ?? 0;
});

afterAll(async () => {
  await server.stop(true);
});

describe('guardedFetch', () => {
  test('a request goes to the address that was checked, under its own name, with everything it carried', async () => {
    const outward = guardedFetch(new Set(), guard);
    const sent = { method: 'POST', headers: { 'content-type': 'application/json', dpop: 'proof' }, body: '{"a":1}' };
    const res = await outward(`http://pds.test:${port}/xrpc/com.example.write`, sent);
    expect(await res.json()).toEqual({ method: 'POST', host: `pds.test:${port}`, dpop: 'proof', body: '{"a":1}' });
    // The libraries also call with a Request they built.
    const again = await outward(new Request(`http://pds.test:${port}/xrpc/com.example.read`, { headers: { dpop: 'second' } }));
    expect(await again.json()).toEqual({ method: 'GET', host: `pds.test:${port}`, dpop: 'second', body: '' });
  });

  test('nothing is sent to a private, loopback or unknown address', async () => {
    const outward = guardedFetch(new Set(), guard);
    const before = hits.length;
    const refused = [
      'http://private.test/xrpc/x',
      'http://mixed.test/xrpc/x',
      'https://fly.test/xrpc/x',
      'https://nowhere.test/xrpc/x',
      `http://localhost:${port}/xrpc/x`,
      `http://127.0.0.1:${port}/xrpc/x`,
      `http://[::1]:${port}/xrpc/x`,
      'http://169.254.169.254/latest/meta-data',
      'http://dogpark-db.internal:5432/',
      'file:///etc/passwd',
    ];
    for (const url of refused) await expect(outward(url)).rejects.toBeInstanceOf(TypeError);
    expect(hits.length).toBe(before);
  });

  test('a redirect is never followed', async () => {
    const outward = guardedFetch(new Set(), guard);
    const url = `http://pds.test:${port}/redirect`;
    await expect(outward(url)).rejects.toThrow('redirect');
    await expect(outward(url, { redirect: 'error' })).rejects.toThrow('redirect');
    // A caller that asked to see redirects for itself is shown this one, and still nothing follows it.
    expect((await outward(url, { redirect: 'manual' })).status).toBe(302);
    expect(hits).not.toContain('/secret');
  });

  test('an answer is cut off past its size, counted after decompression, and at its deadline, body included', async () => {
    const outward = guardedFetch(new Set(), guard, { maxBytes: 1024 * 1024, timeoutMs: 100 });
    expect(BOMB.length).toBeLessThan(64 * 1024);
    await expect((await outward(`http://pds.test:${port}/endless`)).arrayBuffer()).rejects.toThrow('too large');
    await expect((await outward(`http://pds.test:${port}/bomb`)).text()).rejects.toThrow('too large');
    // The headers came at once; the rest never does.
    await expect((await outward(`http://pds.test:${port}/stall`)).text()).rejects.toThrow();
    // An answer within both is read as it is.
    expect(await (await outward(`http://pds.test:${port}/xrpc/x`)).json()).toMatchObject({ method: 'GET' });
  });

  test('a caller that streams on may ask for no limit', async () => {
    const outward = guardedFetch(new Set(), guard, { maxBytes: null, timeoutMs: null });
    const reader = (await outward(`http://pds.test:${port}/endless`)).body!.getReader();
    let read = 0;
    while (read <= 2 * 1024 * 1024) read += (await reader.read()).value!.byteLength;
    await reader.cancel();
  });

  test('a server of our own configuration is called as it is, private or not', async () => {
    const outward = guardedFetch(new Set([`127.0.0.1:${port}`]));
    const res = await outward(`http://127.0.0.1:${port}/xrpc/x`, { method: 'POST', body: 'hello' });
    expect(await res.json()).toMatchObject({ method: 'POST', body: 'hello' });
    // Trust is for the host and port named, not for the machine.
    await expect(outward(`http://127.0.0.1:${port + 1}/xrpc/x`)).rejects.toBeInstanceOf(TypeError);
  });
});
