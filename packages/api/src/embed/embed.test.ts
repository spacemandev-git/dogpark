/**
 * Embeds against a local HTTP server standing in for remote sites. The test resolver maps a few
 * made-up names to addresses and refuses everything else, so no test ever reaches the internet;
 * the allow hook lets `site.test` (and only it) reach 127.0.0.1.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import net from 'node:net';
import sharp from 'sharp';
import { PLAYER_ORIGINS } from '@dogpark/shared';
import type { Deps } from '../context.ts';
import { fakeAuth, fakeIndex, mount, testDeps } from '../media/fakes.ts';
import { createEmbedRoutes } from './index.ts';
import { parsePage } from './parse.ts';
import { matchProvider } from './providers.ts';
import { isPublicAddress, parseIPv6 } from './ssrf.ts';

const hits: string[] = [];
let server: ReturnType<typeof Bun.serve>;
/** A raw HTTP server for the endless body: it sees exactly when the client hangs up. */
let endless: net.Server;
let endlessPort = 0;
let endlessSent = 0;
let base: string;
let app: ReturnType<typeof mount>;
let photo: Uint8Array;

const RESOLVE: Record<string, string[]> = {
  'site.test': ['127.0.0.1'],
  'private.test': ['10.0.0.5'],
  'mixed.test': ['93.184.216.34', '192.168.1.1'],
  'metadata.test': ['169.254.169.254'],
  'v6private.test': ['fd00:ec2::254'],
  'huge.test': ['127.0.0.1'],
};

const ARTICLE = `<!doctype html><html><head>
<meta charset="utf-8">
<title>Fallback title</title>
<meta property="og:title" content="Dogs &amp; Parks: a &quot;guide&quot;">
<meta property="og:description" content="Where to   take
your dog this weekend.">
<meta property="og:site_name" content="Park News">
<meta property="og:image" content="/img/cover.jpg">
<meta property="og:image" content="/img/second.jpg">
<script>document.title = 'not this'</script>
</head><body><svg><title>icon</title></svg>Hello</body></html>`;

beforeAll(async () => {
  photo = new Uint8Array(
    await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#a0c4ff' } })
      .jpeg()
      .withExif({ IFD0: { Make: 'SecretCam' } })
      .toBuffer(),
  );
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const url = new URL(req.url);
      hits.push(`${req.headers.get('host')}${url.pathname}`);
      const origin = `http://site.test:${url.port}`;
      switch (url.pathname) {
        case '/article':
          return new Response(ARTICLE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        case '/plain':
          return new Response('<html><head><title> Plain  page </title><meta name="description" content="Just text."></head></html>', {
            headers: { 'content-type': 'text/html' },
          });
        case '/empty':
          return new Response('<html><body>nothing</body></html>', { headers: { 'content-type': 'text/html' } });
        case '/redirect-ok':
          return new Response(null, { status: 302, headers: { location: '/article' } });
        case '/redirect-private':
          return new Response(null, { status: 302, headers: { location: 'http://private.test/admin' } });
        case '/redirect-ip':
          return new Response(null, { status: 301, headers: { location: `http://127.0.0.1:${url.port}/article` } });
        case '/redirect-mapped':
          return new Response(null, { status: 307, headers: { location: 'http://[::ffff:169.254.169.254]/latest/meta-data/' } });
        case '/redirect-youtube':
          return new Response(null, { status: 302, headers: { location: 'https://youtu.be/dQw4w9WgXcQ' } });
        case '/loop':
          return new Response(null, { status: 302, headers: { location: `${origin}/loop` } });
        case '/photo.jpg':
          return new Response(photo as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'image/jpeg' } });
        case '/clip.mp4':
          return new Response(new Uint8Array(1000), { headers: { 'content-type': 'video/mp4' } });
        case '/page.png':
          return new Response('<html><title>not an image</title></html>', { headers: { 'content-type': 'text/html' } });
        case '/drawing.svg':
          return new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', { headers: { 'content-type': 'image/svg+xml' } });
        case '/broken.png':
          return new Response(new TextEncoder().encode('definitely not a png'), { headers: { 'content-type': 'image/png' } });
        case '/svg-as-png':
          return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>', { headers: { 'content-type': 'image/png' } });
        default:
          return new Response('not found', { status: 404 });
      }
    },
  });
  base = `http://site.test:${server.port}`;
  const pad = new Uint8Array(64 * 1024).fill(0x20);
  endless = net.createServer((socket) => {
    let closed = false;
    socket.on('error', () => {});
    socket.on('close', () => {
      closed = true;
    });
    socket.once('data', async () => {
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: text/html\r\n\r\n<html><head><meta property="og:title" content="Huge page">');
      // Up to 200 MB, with backpressure, until the client hangs up.
      while (!closed && endlessSent < 200 * 1024 * 1024) {
        if (!socket.write(pad)) await new Promise<void>((resolve) => socket.once('drain', () => resolve()).once('close', () => resolve()));
        endlessSent += pad.length;
      }
      if (!closed) socket.end();
    });
  });
  await new Promise<void>((resolve) => endless.listen(0, '127.0.0.1', resolve));
  endlessPort = (endless.address() as net.AddressInfo).port;
  const deps = { ...testDeps(fakeIndex()), media: {} as Deps['media'] };
  app = mount(
    createEmbedRoutes(deps, fakeAuth, {
      resolve: async (host) => {
        const found = RESOLVE[host];
        if (!found) throw new Error(`ENOTFOUND ${host}`);
        return found;
      },
      allow: (host, address, port) =>
        (address === '' || address === '127.0.0.1') &&
        ((host === 'site.test' && port === String(server.port)) || (host === 'huge.test' && port === String(endlessPort))),
    }),
  );
});

afterAll(() => {
  server.stop(true);
  endless.close();
});

async function embed(url: string, did = 'did:plc:viewer') {
  const res = await app.request(`/api/embed?url=${encodeURIComponent(url)}`, { headers: { 'x-test-did': did } });
  return { status: res.status, body: (await res.json()) as { embed: Record<string, unknown> | null; error?: string } };
}

describe('metadata', () => {
  test('OpenGraph wins, entities are decoded, whitespace collapsed, relative images made absolute', async () => {
    const { status, body } = await embed(`${base}/article`);
    expect(status).toBe(200);
    expect(body.embed).toEqual({
      url: `${base}/article`,
      kind: 'link',
      title: 'Dogs & Parks: a "guide"',
      description: 'Where to take your dog this weekend.',
      siteName: 'Park News',
      image: `${base}/img/cover.jpg`,
    });
  });

  test('plain HTML title and description; an svg title is ignored', async () => {
    const meta = await parsePage('<html><head><title> Plain &#x26; simple </title></head><body><svg><title>icon</title></svg></body></html>', new URL('https://x.test/'));
    expect(meta.title).toBe('Plain & simple');
    const { body } = await embed(`${base}/plain`);
    expect(body.embed).toMatchObject({ kind: 'link', title: 'Plain page', description: 'Just text.', siteName: 'site.test' });
  });

  test('a page with nothing to show yields null', async () => {
    expect((await embed(`${base}/empty`)).body.embed).toBeNull();
  });

  test('a direct link to an image or video yields the matching kind without downloading it', async () => {
    expect((await embed(`${base}/photo.jpg`)).body.embed).toMatchObject({ kind: 'link', image: `${base}/photo.jpg`, title: 'photo.jpg' });
    expect((await embed(`${base}/clip.mp4`)).body.embed).toMatchObject({ kind: 'video', title: 'clip.mp4' });
  });

  test('an oversized body is cut off, the connection dropped, and what was read still parsed', async () => {
    const { body } = await embed(`http://huge.test:${endlessPort}/`);
    expect(body.embed).toMatchObject({ title: 'Huge page' });
    // The reader stops at 512 KB and aborts. Bun's fetch would otherwise keep draining the body
    // (it does after a plain cancel); give it time to, then check the server could send no more
    // than what fits in the socket buffers.
    await Bun.sleep(500);
    expect(endlessSent).toBeGreaterThan(512 * 1024);
    expect(endlessSent).toBeLessThan(16 * 1024 * 1024);
  });
});

describe('SSRF', () => {
  test('a redirect on the same site is followed', async () => {
    expect((await embed(`${base}/redirect-ok`)).body.embed).toMatchObject({ title: 'Dogs & Parks: a "guide"' });
  });

  test('redirects into private, loopback, metadata or mapped addresses are refused', async () => {
    hits.length = 0;
    for (const path of ['/redirect-private', '/redirect-ip', '/redirect-mapped']) {
      expect((await embed(`${base}${path}`)).body.embed).toBeNull();
    }
    // Only the three redirecting requests reached the server; none of their targets did.
    expect(hits.map((h) => h.split('/').slice(1).join('/'))).toEqual(['redirect-private', 'redirect-ip', 'redirect-mapped']);
  });

  test('private, mixed, metadata and IPv6 private hosts are refused outright', async () => {
    for (const url of ['http://private.test/', 'http://mixed.test/', 'http://metadata.test/latest', 'http://v6private.test/', 'http://localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'http://app.internal/']) {
      expect((await embed(url)).body.embed).toBeNull();
    }
  });

  test('too many redirects are refused', async () => {
    expect((await embed(`${base}/loop`)).body.embed).toBeNull();
  });

  test('non-http schemes and credentials are invalid requests', async () => {
    expect((await embed('file:///etc/passwd')).status).toBe(400);
    expect((await embed('http://user:pw@site.test/')).status).toBe(400);
    expect((await embed('javascript:alert(1)')).status).toBe(400);
  });

  test('address classification', () => {
    const blocked = ['10.1.2.3', '127.0.0.1', '0.0.0.0', '100.64.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.0.0.8', '198.18.0.1', '224.0.0.1', '255.255.255.255',
      '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', 'fe80::1', 'fc00::1', 'fdaa::3', 'ff02::1', '2001:db8::1', '2002:7f00:1::', '2001::1', '::127.0.0.1', '3fff::1', '3fff:fff::1', '192.88.99.1'];
    const open = ['93.184.216.34', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '3fff:1000::1'];
    for (const ip of blocked) expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    for (const ip of open) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
    expect(parseIPv6('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    expect(parseIPv6('1::2::3')).toBeNull();
  });
});

describe('providers', () => {
  test('players are rebuilt from IDs on the provider’s embed host', () => {
    const cases: [string, string | null][] = [
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
      ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
      ['https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ"><script>', null],
      ['https://www.youtube.com/watch?v=bad', null],
      ['https://vimeo.com/76979871', 'https://player.vimeo.com/video/76979871'],
      ['https://vimeo.com/76979871/abcdef1234', 'https://player.vimeo.com/video/76979871?h=abcdef1234'],
      ['https://open.spotify.com/intl-de/track/4cOdK2wGLETKBW3PvgPWqT', 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT'],
      ['https://soundcloud.com/artist/track-name', 'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fartist%2Ftrack-name&visual=false'],
      ['https://www.loom.com/share/0123456789abcdef0123456789abcdef', 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef'],
      ['https://evil.test/embed/dQw4w9WgXcQ', null],
      ['https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ', null],
    ];
    for (const [url, player] of cases) expect([url, matchProvider(new URL(url))?.player.url ?? null]).toEqual([url, player]);
    expect(matchProvider(new URL('https://youtube.com/shorts/dQw4w9WgXcQ'))?.player).toMatchObject({ width: 315, height: 560 });
  });

  test('the providers build players on exactly the shared PLAYER_ORIGINS', () => {
    // One link per provider: every origin in the list is one a player is built on, and no other.
    const links = [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://vimeo.com/76979871',
      'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
      'https://soundcloud.com/artist/track',
      'https://www.loom.com/share/0123456789abcdef0123456789abcdef',
    ];
    const built = new Set(links.map((link) => new URL(matchProvider(new URL(link))!.player.url).origin));
    expect(built).toEqual(new Set<string>(PLAYER_ORIGINS));
  });

  test('a provider link gets its player even when its oEmbed cannot be reached', async () => {
    const { body } = await embed('https://youtu.be/dQw4w9WgXcQ');
    expect(body.embed).toEqual({
      url: 'https://youtu.be/dQw4w9WgXcQ',
      kind: 'video',
      siteName: 'YouTube',
      player: { url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', width: 560, height: 315 },
    });
  });

  test('a redirect that lands on a provider gets the provider’s player', async () => {
    const { body } = await embed(`${base}/redirect-youtube`);
    expect((body.embed?.player as { url: string }).url).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });
});

describe('image proxy', () => {
  const get = (url: string, did = 'did:plc:viewer') => app.request(`/api/embed/image?url=${encodeURIComponent(url)}`, { headers: { 'x-test-did': did } });

  test('re-encodes an image to bounded WebP without metadata', async () => {
    const res = await get(`${base}/photo.jpg`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toContain('max-age');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const meta = await sharp(new Uint8Array(await res.arrayBuffer())).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width!, meta.height!)).toBe(1200);
    expect(meta.exif).toBeUndefined();
  });

  test('refuses what is not an image, SVG, undecodable bytes and private hosts', async () => {
    expect((await get(`${base}/page.png`)).status).toBe(415);
    expect((await get(`${base}/drawing.svg`)).status).toBe(415);
    expect((await get(`${base}/broken.png`)).status).toBe(415);
    expect((await get(`${base}/svg-as-png`)).status).toBe(415);
    expect((await get('http://private.test/x.png')).status).toBe(403);
    expect((await get('ftp://site.test/x.png')).status).toBe(400);
  });

  test('requires a signed-in viewer', async () => {
    expect((await app.request(`/api/embed/image?url=${encodeURIComponent(`${base}/photo.jpg`)}`)).status).toBe(401);
    expect((await app.request(`/api/embed?url=${encodeURIComponent(`${base}/article`)}`)).status).toBe(401);
  });
});

describe('limits', () => {
  test('previews are rate limited per person', async () => {
    const did = 'did:plc:busy';
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await embed(`${base}/article?n=${i % 3}`, did)).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
    expect((await embed(`${base}/article`, 'did:plc:other')).status).toBe(200);
  });

  test('results are cached', async () => {
    hits.length = 0;
    await embed(`${base}/plain?cache=1`);
    await embed(`${base}/plain?cache=1`);
    expect(hits.filter((h) => h.endsWith('/plain'))).toHaveLength(1);
  });
});
