/**
 * `guardedFetch`, the `fetch` the atproto libraries are given, against a local server standing in
 * for somebody's PDS. The test resolver knows a few made-up names and nothing else, so no test
 * reaches the internet; the allow hook lets `pds.test` (and only it) reach 127.0.0.1.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { guardedFetch, type FetchGuard } from './ssrf.ts';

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
      'http://dogpark-stdb.internal:3000/v1/database',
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

  test('a server of our own configuration is called as it is, private or not', async () => {
    const outward = guardedFetch(new Set([`127.0.0.1:${port}`]));
    const res = await outward(`http://127.0.0.1:${port}/xrpc/x`, { method: 'POST', body: 'hello' });
    expect(await res.json()).toMatchObject({ method: 'POST', body: 'hello' });
    // Trust is for the host and port named, not for the machine.
    await expect(outward(`http://127.0.0.1:${port + 1}/xrpc/x`)).rejects.toBeInstanceOf(TypeError);
  });
});
