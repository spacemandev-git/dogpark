/** Tests for the map tile proxy: who may fetch, which tiles exist, and what is fetched only once. */

import { describe, expect, test } from 'bun:test';
import { createHarness } from '../testing/harness.ts';
import { tileCoordinate } from './tiles.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** A tile provider that answers every tile with `PNG` and remembers what it was asked. */
function fakeProvider(answer: () => Response = () => new Response(PNG, { headers: { 'content-type': 'image/png' } })) {
  const calls: { url: string; userAgent: string | null }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, userAgent: new Headers(init.headers).get('user-agent') });
    return answer();
  };
  return { calls, fetch };
}

describe('map tiles', () => {
  test('coordinates must be in range for their zoom', () => {
    expect(tileCoordinate('0', '0', '0.png')).toEqual({ z: 0, x: 0, y: 0 });
    expect(tileCoordinate('3', '7', '7.png')).toEqual({ z: 3, x: 7, y: 7 });
    expect(tileCoordinate('19', '524287', '524287.png')).toEqual({ z: 19, x: 524287, y: 524287 });
    for (const [z, x, y] of [['3', '8', '0.png'], ['3', '0', '8.png'], ['20', '0', '0.png'], ['-1', '0', '0.png'], ['1', '0', '0.jpg'], ['1', '0x1', '0.png'], ['1', '0', '../0.png'], ['01x', '0', '0.png']] as const) {
      expect(tileCoordinate(z, x, y)).toBeNull();
    }
  });

  test('signed-in people get tiles, fetched once with an identifying User-Agent', async () => {
    const provider = fakeProvider();
    const h = await createHarness({ mapTiles: { fetch: provider.fetch } });
    const alice = await h.user('alice');
    const bob = await h.user('bob', { onboard: false });

    const res = await h.request('GET', '/map/tiles/12/655/1583.png', { token: alice.token });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(provider.calls).toEqual([{ url: 'https://tile.openstreetmap.org/12/655/1583.png', userAgent: `Dog Park/1.0 (+${h.config.publicUrl})` }]);

    // From the cache, by someone still onboarding.
    expect((await h.request('GET', '/map/tiles/12/655/1583.png', { token: bob.token })).status).toBe(200);
    expect(provider.calls).toHaveLength(1);

    // The session is the only way in: there is no token to put in the URL, and `/api/me`, which
    // hands out the tile path, hands out no token for it (one would outlive sign-out and a ban).
    expect((await h.request('GET', '/map/tiles/12/655/1583.png')).status).toBe(401);
    expect((await h.request('GET', '/map/tiles/12/655/1583.png', { query: { t: alice.token } })).status).toBe(401);
    const me = (await h.request<Record<string, unknown>>('GET', '/api/me', { token: alice.token })).body;
    expect(me.map).toMatchObject({ tileUrl: '/map/tiles/{z}/{x}/{y}.png' });
    expect(Object.keys(me).filter((k) => /token/i.test(k))).toEqual([]);
    expect((await h.request('GET', '/map/tiles/12/4096/0.png', { token: alice.token })).status).toBe(404);
    expect((await h.request('GET', '/map/tiles/20/0/0.png', { token: alice.token })).status).toBe(404);
    expect(provider.calls).toHaveLength(1);
  });

  test('a refusal is not cached, and only a PNG is served', async () => {
    let status = 503;
    const provider = fakeProvider(() =>
      status === 200 ? new Response(PNG, { headers: { 'content-type': 'image/png' } }) : new Response('busy', { status, headers: { 'content-type': 'text/plain' } }),
    );
    const h = await createHarness({ mapTiles: { fetch: provider.fetch } });
    const alice = await h.user('alice');
    const get = () => h.request('GET', '/map/tiles/1/1/1.png', { token: alice.token });
    expect((await get()).status).toBe(502);
    status = 404;
    expect((await get()).status).toBe(404);
    status = 200;
    expect((await get()).status).toBe(200);
    expect(provider.calls).toHaveLength(3);
    // Something that is not a PNG never reaches a viewer.
    const html = fakeProvider(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }));
    const h2 = await createHarness({ mapTiles: { fetch: html.fetch } });
    const bob = await h2.user('bob');
    expect((await h2.request('GET', '/map/tiles/2/1/1.png', { token: bob.token })).status).toBe(502);
  });

  test('the cache is bounded by bytes, oldest out first', async () => {
    const provider = fakeProvider();
    const h = await createHarness({ mapTiles: { fetch: provider.fetch, cacheMaxBytes: PNG.byteLength * 2 } });
    const alice = await h.user('alice');
    const get = async (y: number) => {
      const res = await h.request('GET', `/map/tiles/3/0/${y}.png`, { token: alice.token });
      expect(res.status).toBe(200);
    };
    await get(0);
    await get(1);
    await get(0); // 0 is now the newest
    await get(2); // pushes 1 out
    expect(provider.calls).toHaveLength(3);
    await get(0);
    expect(provider.calls).toHaveLength(3);
    await get(1);
    expect(provider.calls).toHaveLength(4);
  });

  test('a person can make the provider fetch only so many tiles', async () => {
    const provider = fakeProvider();
    const h = await createHarness({ mapTiles: { fetch: provider.fetch, missLimit: { limit: 2, windowMs: 60_000 } } });
    const alice = await h.user('alice');
    expect((await h.request('GET', '/map/tiles/4/0/0.png', { token: alice.token })).status).toBe(200);
    expect((await h.request('GET', '/map/tiles/4/0/1.png', { token: alice.token })).status).toBe(200);
    expect((await h.request('GET', '/map/tiles/4/0/2.png', { token: alice.token })).status).toBe(429);
    // A cached tile costs the provider nothing.
    expect((await h.request('GET', '/map/tiles/4/0/0.png', { token: alice.token })).status).toBe(200);
  });

  test('a provider that answers with too much is cut off', async () => {
    const big = new Uint8Array(600 * 1024);
    const provider = fakeProvider(() => new Response(big, { headers: { 'content-type': 'image/png' } }));
    const h = await createHarness({ mapTiles: { fetch: provider.fetch } });
    const alice = await h.user('alice');
    expect((await h.request('GET', '/map/tiles/5/0/0.png', { token: alice.token })).status).toBe(502);
  });
});
