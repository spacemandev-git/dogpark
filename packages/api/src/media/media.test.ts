/**
 * Media end to end through the routes, with the fs driver and the real sharp, ffmpeg and ffprobe.
 * Fixtures are generated here: sharp for images, ffmpeg's lavfi sources for video and audio.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS, type MediaInfo } from '@dogpark/shared';
import sharp from 'sharp';
import type { Deps } from '../context.ts';
import { ApiError } from '../errors.ts';
import { fakeAuth, fakeIndex, mount, testConfig, testDeps, type FakeIndex } from './fakes.ts';
import { JobQueue, probe, run } from './ffmpeg.ts';
import { createMediaCore, createMediaRoutes } from './index.ts';
import { parseRange } from './routes.ts';
import { UPLOADS_PER_PERSON } from './service.ts';
import { slowAnswer } from './slow-answer.ts';

/** The attachment limit for these tests, in place of 25 MB, so that files over it are quick to make. */
const LIMIT = 3 * 1024 * 1024;
const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
const CAROL = 'did:plc:carol';
const PRIVATE_GROUP = 'did:plc:privategroup';
const PUBLIC_GROUP = 'did:plc:publicgroup';
const CHAT = 'chat-1';

let dir: string;
let index: FakeIndex;
let deps: Deps;
let app: ReturnType<typeof mount>;
let core: ReturnType<typeof createMediaCore>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dogpark-media-test-'));
  index = fakeIndex();
  index.addGroup(PRIVATE_GROUP, 'Private', 'private');
  index.addGroup(PUBLIC_GROUP, 'Public', 'public');
  index.addMember(PRIVATE_GROUP, ALICE);
  index.addMember(PUBLIC_GROUP, ALICE);
  index.addChatMember(CHAT, ALICE);
  index.addChatMember(CHAT, BOB);
  const base = testDeps(index, testConfig((c) => {
    c.media.driver = 'fs';
    c.media.fsDir = join(dir, 'store');
  }));
  core = createMediaCore(base, { tmpDir: dir, attachmentMaxBytes: LIMIT });
  deps = { ...base, media: core.service };
  app = mount(createMediaRoutes(deps, fakeAuth));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const ffmpeg = (args: string[]) => run(['ffmpeg', '-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { timeoutMs: 120_000 });

async function upload(
  bytes: Uint8Array,
  opts: { type: string; name?: string; did?: string; scopeKind?: string; scopeId?: string; alt?: string },
): Promise<Response> {
  const form = new FormData();
  form.append('scopeKind', opts.scopeKind ?? 'group');
  form.append('scopeId', opts.scopeId ?? PRIVATE_GROUP);
  if (opts.alt !== undefined) form.append('alt', opts.alt);
  form.append('file', new File([bytes as Uint8Array<ArrayBuffer>], opts.name ?? 'upload', { type: opts.type }));
  return app.request('/api/media', { method: 'POST', body: form, headers: { 'x-test-did': opts.did ?? ALICE } });
}

async function uploadOk(bytes: Uint8Array, opts: Parameters<typeof upload>[1]) {
  const res = await upload(bytes, opts);
  const body = (await res.json()) as { id: string; status: string; size: number; mime: string; width: number; height: number; compressed: boolean; durationMs: number; thumbUrl: string; url: string; message?: string };
  if (res.status !== 200) throw new Error(`upload failed ${res.status}: ${body.message}`);
  return body;
}

async function download(id: string, did = ALICE, path = `/media/${id}`): Promise<Uint8Array> {
  const res = await app.request(path, { headers: { 'x-test-did': did } });
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

async function saveTemp(bytes: Uint8Array, name: string): Promise<string> {
  const path = join(dir, name);
  await Bun.write(path, bytes);
  return path;
}

/** Top-level ISO BMFF box types, in order. */
function topBoxes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let at = 0; at + 8 <= bytes.length; ) {
    let size = view.getUint32(at);
    out.push(new TextDecoder().decode(bytes.subarray(at + 4, at + 8)));
    if (size === 1) size = Number(view.getBigUint64(at + 8));
    if (size < 8) break;
    at += size;
  }
  return out;
}

describe('images', () => {
  test('EXIF GPS is gone, orientation is applied, a thumbnail is made', async () => {
    const jpeg = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#88ccaa' } })
      .jpeg()
      .withExif({
        IFD0: { Make: 'TestCam' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 30/1', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 10/1' },
      })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const before = await sharp(jpeg).metadata();
    expect(before.exif && new TextDecoder('latin1').decode(before.exif)).toContain('TestCam');
    expect(before.orientation).toBe(6);
    // The GPS IFD pointer (tag 0x8825, little-endian) is in the fixture.
    const hasGpsPointer = (bytes: Uint8Array) => Buffer.from(bytes).includes(Buffer.from([0x25, 0x88, 0x04, 0x00]));
    expect(hasGpsPointer(new Uint8Array(jpeg))).toBe(true);

    const info = await uploadOk(new Uint8Array(jpeg), { type: 'image/jpeg', name: 'photo.jpg' });
    expect(info.status).toBe('ready');
    expect(info.mime).toBe('image/webp');
    // Orientation 6 is a quarter turn: 600x400 is shown as 400x600.
    expect([info.width, info.height]).toEqual([400, 600]);

    const stored = await download(info.id);
    const after = await sharp(stored).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect(new TextDecoder('latin1').decode(stored)).not.toContain('TestCam');
    expect(hasGpsPointer(stored)).toBe(false);

    const thumb = await download(info.id, ALICE, `/media/${info.id}/thumb`);
    const thumbMeta = await sharp(thumb).metadata();
    expect(thumbMeta.format).toBe('webp');
    expect(Math.max(thumbMeta.width!, thumbMeta.height!)).toBeLessThanOrEqual(480);
  });

  test('an image over the limit is compressed under it', async () => {
    const noise = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#000000', noise: { type: 'gaussian', mean: 128, sigma: 70 } } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    expect(noise.length).toBeGreaterThan(LIMIT);
    const info = await uploadOk(new Uint8Array(noise), { type: 'image/png', name: 'noise.png' });
    expect(info.compressed).toBe(true);
    expect(info.size).toBeLessThanOrEqual(LIMIT);
    const stored = await download(info.id);
    expect(stored.length).toBe(info.size);
    expect((await sharp(stored).metadata()).format).toBe('webp');
  }, 60_000);

  test('a big photo is stored at 2560 by 1920, and a long screenshot keeps a width that can be read', async () => {
    const photo = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#88ccaa' } }).jpeg().toBuffer();
    const stored = await uploadOk(new Uint8Array(photo), { type: 'image/jpeg', name: 'photo.jpg' });
    expect([stored.width, stored.height]).toEqual([2560, 1920]);
    const tall = await sharp({ create: { width: 720, height: 8000, channels: 3, background: '#fafafa' } }).png().toBuffer();
    const info = await uploadOk(new Uint8Array(tall), { type: 'image/png', name: 'thread.png' });
    expect(info.mime).toBe('image/webp');
    expect(info.width).toBeGreaterThan(600);
  });

  test('an animated GIF stays animated', async () => {
    const frames = await Promise.all(
      ['#ff0000', '#00ff00', '#0000ff'].map((background) => sharp({ create: { width: 40, height: 30, channels: 3, background } }).png().toBuffer()),
    );
    const gif = await sharp(frames, { join: { animated: true } }).gif({ delay: [100, 100, 100], loop: 0 }).toBuffer();
    const info = await uploadOk(new Uint8Array(gif), { type: 'image/gif', name: 'a.gif' });
    expect(info.mime).toBe('image/webp');
    expect([info.width, info.height]).toEqual([40, 30]);
    const meta = await sharp(await download(info.id)).metadata();
    expect(meta.pages).toBe(3);
  });

  test('a portrait HEIC, which a phone stores on its side with a note to turn it, comes out upright and is turned once', async () => {
    // The HEIC carries the turn twice, as an iPhone's does: in the container (`irot`) and in EXIF.
    // heif-dec applies the first and sharp the second, so a decoder that left the EXIF note in
    // place would turn the photo twice.
    // macOS's sips is the only HEIC encoder available here; skip elsewhere.
    if (!Bun.which('sips') || !Bun.which('heif-dec')) return;
    const corner = await sharp({ create: { width: 150, height: 100, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const sideways = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#2f8f65' } })
      .composite([{ input: corner, left: 0, top: 0 }])
      .jpeg({ quality: 95 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const jpegPath = await saveTemp(new Uint8Array(sideways), 'portrait.jpg');
    const heicPath = join(dir, 'portrait.heic');
    await run(['sips', '-s', 'format', 'heic', jpegPath, '--out', heicPath], { timeoutMs: 30_000 });
    const info = await uploadOk(new Uint8Array(await Bun.file(heicPath).arrayBuffer()), { type: 'image/heic', name: 'IMG_0003.HEIC' });
    expect(info.mime).toBe('image/webp');
    expect([info.width, info.height]).toEqual([400, 600]);
    // A quarter turn clockwise takes the stored top-left corner to the top-right.
    const { data, info: raw } = await sharp(await download(info.id)).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * raw.width + x) * raw.channels, (y * raw.width + x) * raw.channels + 3)];
    const [r, g, b] = pixel(raw.width - 20, 20);
    expect(r!).toBeGreaterThan(200);
    expect(g! + b!).toBeLessThan(80);
    expect(pixel(20, 20)[0]!).toBeLessThan(120);
  });

  test('a full-size HEIC, stored as a grid of tiles, is read whole or refused, never cropped to one tile', async () => {
    if (!Bun.which('sips')) return;
    const png = await saveTemp(new Uint8Array(await sharp({ create: { width: 2048, height: 1536, channels: 3, background: '#aabbcc' } }).png().toBuffer()), 'grid.png');
    const heicPath = join(dir, 'grid.heic');
    await run(['sips', '-s', 'format', 'heic', png, '--out', heicPath], { timeoutMs: 30_000 });
    const res = await upload(new Uint8Array(await Bun.file(heicPath).arrayBuffer()), { type: 'image/heic', name: 'IMG_0002.HEIC' });
    const body = (await res.json()) as { width?: number; height?: number; message?: string };
    if (Bun.which('heif-dec')) {
      expect(res.status).toBe(200);
      expect([body.width, body.height]).toEqual([2048, 1536]);
    } else {
      // ffmpeg alone would have answered 200 with a 512 by 512 corner of the photo.
      expect(res.status).toBe(415);
      expect(body.message).toContain('HEIC');
    }
  });
});

describe('video and audio', () => {
  test('a video over the limit is transcoded under it, playable, faststart, without location', async () => {
    const src = join(dir, 'big.mov');
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', '2', '-vf', 'noise=alls=60:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '32M',
      '-c:a', 'aac', '-metadata', 'location=+37.7749-122.4194/', '-f', 'mov', src,
    ]);
    const bytes = new Uint8Array(await Bun.file(src).arrayBuffer());
    expect(bytes.length).toBeGreaterThan(LIMIT);
    expect(await run(['ffprobe', '-v', 'error', '-show_format', src], { timeoutMs: 30_000, captureStdout: true })).toContain('location');

    const info = await uploadOk(bytes, { type: 'video/quicktime', name: 'big.mov' });
    expect(info.mime).toBe('video/mp4');
    expect(info.compressed).toBe(true);
    expect(info.size).toBeLessThanOrEqual(LIMIT);
    expect(Math.abs(info.durationMs - 2_000)).toBeLessThan(200);
    expect(info.thumbUrl).not.toBe('');

    const stored = await download(info.id);
    const boxes = topBoxes(stored);
    expect(boxes.indexOf('moov')).toBeLessThan(boxes.indexOf('mdat'));
    const out = await saveTemp(stored, 'out.mp4');
    const probed = await probe('ffprobe', out);
    expect(probed.video?.codec).toBe('h264');
    expect(probed.audio?.codec).toBe('aac');
    expect(Math.min(probed.video!.width, probed.video!.height)).toBeLessThanOrEqual(720);
    const format = await run(['ffprobe', '-v', 'error', '-show_format', '-show_streams', out], { timeoutMs: 30_000, captureStdout: true });
    expect(format).not.toMatch(/TAG:.*location/i);
    expect(format).not.toContain('37.7749');
    // Decodes end to end without errors.
    await run(['ffmpeg', '-v', 'error', '-xerror', '-i', out, '-f', 'null', '-'], { timeoutMs: 120_000 });
  }, 180_000);

  test('a phone clip under the limit is made smaller too, not kept at the size it was filmed', async () => {
    const src = join(dir, 'clip.mp4');
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60', '-t', '1', '-vf', 'noise=alls=20:allf=t',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '16M', '-maxrate', '16M', '-bufsize', '4M', '-f', 'mp4', src,
    ]);
    const bytes = new Uint8Array(await Bun.file(src).arrayBuffer());
    expect(bytes.length).toBeLessThan(LIMIT);
    const info = await uploadOk(bytes, { type: 'video/mp4', name: 'clip.mp4' });
    expect([info.width, info.height]).toEqual([1280, 720]);
    expect(info.size).toBeLessThan(bytes.length / 3);
  }, 60_000);

  test('a small H.264 video is remuxed with faststart and its location dropped', async () => {
    const src = join(dir, 'small.mp4');
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast',
      '-metadata', 'location=+37.7749-122.4194/', '-f', 'mov', src,
    ]);
    const bytes = new Uint8Array(await Bun.file(src).arrayBuffer());
    expect(topBoxes(bytes).indexOf('moov')).toBeGreaterThan(topBoxes(bytes).indexOf('mdat'));
    const info = await uploadOk(bytes, { type: 'video/mp4', name: 'small.mp4' });
    expect(info.compressed).toBe(false);
    expect([info.width, info.height]).toEqual([320, 240]);
    const stored = await download(info.id);
    const boxes = topBoxes(stored);
    expect(boxes.indexOf('moov')).toBeLessThan(boxes.indexOf('mdat'));
    expect(new TextDecoder('latin1').decode(stored)).not.toContain('37.7749');
  }, 60_000);

  test('a video larger than 4K is refused before it is decoded; 4K filmed upright is kept', async () => {
    const big = join(dir, 'huge.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:size=4608x2592:rate=2', '-t', '0.5', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mp4', big]);
    const res = await upload(new Uint8Array(await Bun.file(big).arrayBuffer()), { type: 'video/mp4', name: 'huge.mp4' });
    expect(res.status).toBe(415);
    expect(((await res.json()) as { message: string }).message).toContain('larger than 4K');

    const phone = join(dir, 'portrait4k.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=2160x3840:rate=2', '-t', '1', '-vf', 'noise=alls=40:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '20M', '-f', 'mp4', phone]);
    const info = await uploadOk(new Uint8Array(await Bun.file(phone).arrayBuffer()), { type: 'video/mp4', name: 'portrait4k.mp4' });
    expect([info.width, info.height]).toEqual([720, 1280]);
  }, 60_000);

  test('frames that grow larger than the probe said are not decoded', async () => {
    // Raw H.264 can change size at any key frame: a small header first, then frames over 4K.
    const small = join(dir, 'grow-a.h264');
    const large = join(dir, 'grow-b.h264');
    await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10', '-t', '1', '-vf', 'noise=alls=60:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-f', 'h264', small]);
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:size=4608x2592:rate=10', '-t', '0.3', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'h264', large]);
    const joined = join(dir, 'grow.h264');
    await Bun.write(joined, new Blob([await Bun.file(small).arrayBuffer(), await Bun.file(large).arrayBuffer()]));
    const mov = join(dir, 'grow.mov');
    await ffmpeg(['-r', '10', '-f', 'h264', '-i', joined, '-c', 'copy', '-f', 'mov', mov]);
    expect((await probe('ffprobe', mov)).video).toMatchObject({ width: 320, height: 240 });

    const info = await uploadOk(new Uint8Array(await Bun.file(mov).arrayBuffer()), { type: 'video/quicktime', name: 'grow.mov' });
    const out = await saveTemp(await download(info.id), 'grow-out.mp4');
    const sizes = await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=width,height', '-of', 'csv=p=0', out], { timeoutMs: 30_000, captureStdout: true });
    // The ten small frames, and none of the large ones scaled down.
    // (ffprobe 7 ends a line with a comma when the frame has side data.)
    expect(sizes.trim().split('\n').map((line) => line.replace(/,$/, ''))).toEqual(Array(10).fill('320,240'));
  }, 60_000);

  test('a video too long to fit at a watchable bitrate is refused with a clear message', async () => {
    // 30 minutes at 1 fps and tiny size encodes fast but is still 30 minutes long.
    const src = join(dir, 'long.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=1', '-t', '1800', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mp4', src]);
    // Pad past the limit with a free box so the upload counts as oversized.
    const body = new Uint8Array(await Bun.file(src).arrayBuffer());
    const padded = new Uint8Array(body.length + LIMIT);
    padded.set(body);
    new DataView(padded.buffer).setUint32(body.length, LIMIT);
    padded.set(new TextEncoder().encode('free'), body.length + 4);
    const res = await upload(padded, { type: 'video/mp4', name: 'long.mp4' });
    expect(res.status).toBe(413);
    const json = (await res.json()) as { message: string };
    expect(json.message).toContain('too long');
    expect([...index.media.values()].some((m) => m.name === 'long.mp4' && m.status === 'failed')).toBe(true);
  }, 120_000);

  test('Vorbis in WebM is encoded again, never copied: its header holds tags a copy would keep', async () => {
    for (const [name, source, kind] of [
      ['sound', ['-f', 'lavfi', '-i', 'sine=f=440:d=1'], 'audio/webm'],
      ['clip', ['-f', 'lavfi', '-i', 'sine=f=440:d=1', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=5:d=1', '-c:v', 'libvpx'], 'video/webm'],
    ] as const) {
      const src = join(dir, `${name}.webm`);
      await ffmpeg([...source, '-ac', '2', '-c:a', 'vorbis', '-strict', '-2', '-f', 'webm', src]);
      const info = await uploadOk(new Uint8Array(await Bun.file(src).arrayBuffer()), { type: kind, name: `${name}.webm` });
      const out = await saveTemp(await download(info.id), `${name}-out.mp4`);
      expect((await probe('ffprobe', out)).audio?.codec).toBe('aac');
    }
  }, 60_000);

  test('audio over the limit is transcoded to AAC under it', async () => {
    const src = join(dir, 'big.wav');
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-ac', '2', '-t', '20', '-c:a', 'pcm_s16le', src]);
    const bytes = new Uint8Array(await Bun.file(src).arrayBuffer());
    expect(bytes.length).toBeGreaterThan(LIMIT);
    const info = await uploadOk(bytes, { type: 'audio/wav', name: 'talk.wav' });
    expect(info.mime).toBe('audio/mp4');
    expect(info.size).toBeLessThanOrEqual(LIMIT);
    const out = await saveTemp(await download(info.id), 'out.m4a');
    expect((await probe('ffprobe', out)).audio?.codec).toBe('aac');
  }, 60_000);
});

describe('refusals', () => {
  test('a PDF over the limit is refused', async () => {
    const pdf = new Uint8Array(LIMIT + 1024);
    pdf.set(new TextEncoder().encode('%PDF-1.7\n'));
    const res = await upload(pdf, { type: 'application/pdf', name: 'huge.pdf' });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { message: string }).message).toContain('Documents over 25 MB');
  });

  test('a file whose bytes do not match its declared type is refused', async () => {
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).png().toBuffer();
    const res = await upload(new Uint8Array(png), { type: 'application/pdf', name: 'fake.pdf' });
    expect(res.status).toBe(415);
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    expect((await upload(html, { type: 'text/plain', name: 'notes.txt' })).status).toBe(415);
    expect((await upload(html, { type: 'image/jpeg', name: 'x.jpg' })).status).toBe(415);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect((await upload(svg, { type: 'image/svg+xml', name: 'x.svg' })).status).toBe(415);
  });

  test('a picture named as another picture format is stored as what it is', async () => {
    // A WebP saved as `.png`: the browser declares image/png from the name.
    const webp = new Uint8Array(await sharp({ create: { width: 12, height: 10, channels: 3, background: '#b3e5fc' } }).webp().toBuffer());
    const info = await uploadOk(webp, { type: 'image/png', name: 'saved-from-the-web.png' });
    expect(info.mime).toBe('image/webp');
    // Still refused: a picture declared as a document, or a document declared as a picture.
    expect((await upload(webp, { type: 'application/pdf', name: 'x.pdf' })).status).toBe(415);
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    expect((await upload(pdf, { type: 'image/png', name: 'x.png' })).status).toBe(415);
  });

  test('the hard cap stops reading an upload early', async () => {
    const base = { ...deps };
    const small = mount(createMediaRoutes(base, fakeAuth, createMediaCore(base, { tmpDir: dir, uploadHardMaxBytes: 1024 * 1024 })));
    let produced = 0;
    const boundary = 'testboundary';
    const head = new TextEncoder().encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="scopeKind"\r\n\r\nprofile\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-`,
    );
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        // An endless body: only the server stopping the read ends this test.
        if (produced === 0) controller.enqueue(head);
        produced += chunk.length;
        controller.enqueue(chunk);
        if (produced > 64 * 1024 * 1024) controller.close();
      },
    });
    const res = await small.request('/api/media', {
      method: 'POST',
      body,
      headers: { 'x-test-did': ALICE, 'content-type': `multipart/form-data; boundary=${boundary}` },
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
    // The read simply stops (see http/streams.ts for why the stream is not cancelled).
    expect(produced).toBeLessThan(2 * 1024 * 1024);
  });

  test('a declared Content-Length over the hard cap is refused before reading', async () => {
    const res = await app.request('/api/media', {
      method: 'POST',
      body: 'x',
      headers: { 'x-test-did': ALICE, 'content-type': 'multipart/form-data; boundary=b', 'content-length': String(LIMITS.uploadHardMaxBytes + 10_000_000) },
    });
    expect(res.status).toBe(413);
  });
});

describe('scopes', () => {
  const png = async () => new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } }).png().toBuffer());

  test('group uploads need membership; profile uploads are open; chat scope is refused here', async () => {
    expect((await upload(await png(), { type: 'image/png', did: BOB })).status).toBe(403);
    expect((await upload(await png(), { type: 'image/png', scopeId: 'did:plc:nosuchgroup' })).status).toBe(404);
    expect((await upload(await png(), { type: 'image/png', scopeKind: 'chat', scopeId: CHAT })).status).toBe(400);
    expect((await upload(await png(), { type: 'image/png', scopeKind: 'profile', scopeId: '', did: BOB })).status).toBe(200);
    expect((await app.request('/api/media', { method: 'POST' })).status).toBe(401);
  });

  test('reads follow the scope: private group, public group, profile, chat', async () => {
    const priv = await uploadOk(await png(), { type: 'image/png' });
    const pub = await uploadOk(await png(), { type: 'image/png', scopeId: PUBLIC_GROUP });
    const prof = await uploadOk(await png(), { type: 'image/png', scopeKind: 'profile', scopeId: '' });
    const status = async (id: string, did?: string) =>
      (await app.request(`/media/${id}`, { headers: did ? { 'x-test-did': did } : {} })).status;

    expect(await status(priv.id, ALICE)).toBe(200);
    expect(await status(priv.id, CAROL)).toBe(404);
    expect((await app.request(`/api/media/${priv.id}`, { headers: { 'x-test-did': CAROL } })).status).toBe(404);
    expect(await status(pub.id, CAROL)).toBe(200);
    expect(await status(prof.id, CAROL)).toBe(200);
    expect(await status(prof.id)).toBe(401);

    const cipher = new Uint8Array(1000).fill(7);
    const enc = await app.request(`/api/media/encrypted?chatId=${CHAT}&kind=image`, { method: 'POST', body: cipher, headers: { 'x-test-did': ALICE } });
    expect(enc.status).toBe(200);
    const { id } = (await enc.json()) as { id: string };
    expect(index.media.get(id)?.encrypted).toBe(true);
    expect(await status(id, BOB)).toBe(200);
    expect(await status(id, CAROL)).toBe(404);
    const res = await app.request(`/media/${id}`, { headers: { 'x-test-did': BOB } });
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toStartWith('attachment');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(cipher);

    const outsider = await app.request(`/api/media/encrypted?chatId=${CHAT}&kind=image`, { method: 'POST', body: cipher, headers: { 'x-test-did': CAROL } });
    expect(outsider.status).toBe(403);
  });

  test('an event banner: its share link shows it to anyone, and a guest who answers keeps seeing it', async () => {
    const banner = await uploadOk(await png(), { type: 'image/png' });
    const other = await uploadOk(await png(), { type: 'image/png' });
    const uri = `at://${PRIVATE_GROUP}/space.dogpark.events/self/space.dogpark.event/3kbanner`;
    const event = {
      uri, groupDid: PRIVATE_GROUP, name: 'Pack walk', description: '', bannerUrl: banner.url, startsAt: 1, endsAt: 0, timezone: 'UTC', location: '',
      showAttendees: true, shareable: true, requiresApproval: false, capacity: 0, hosts: '[]', shareToken: 'share-token-0123456789', createdBy: ALICE,
      goingCount: 0, createdAt: 0, updatedAt: 0, cancelled: false,
    };
    index.events.set(uri, event);
    const status = async (path: string, did?: string) => (await app.request(path, { headers: did ? { 'x-test-did': did } : {} })).status;

    // The link is the permission: no session needed, for the banner and its thumbnail and nothing else.
    expect(await status(`/media/${banner.id}?share=share-token-0123456789`)).toBe(200);
    expect(await status(`/media/${banner.id}/thumb?share=share-token-0123456789`)).toBe(200);
    expect(await status(`/media/${other.id}?share=share-token-0123456789`)).toBe(401);
    expect(await status(`/media/${other.id}?share=share-token-0123456789`, CAROL)).toBe(404);
    expect(await status(`/media/${banner.id}?share=not-the-token`)).toBe(401);
    expect(await status(`/media/${banner.id}`, CAROL)).toBe(404);
    // The file's details stay for people who can read the group.
    expect(await status(`/api/media/${banner.id}?share=share-token-0123456789`, CAROL)).toBe(404);

    // Carol answers the invitation. Her events list has the banner without the token.
    index.rsvps.set(`${uri}#${CAROL}`, { id: `${uri}#${CAROL}`, eventUri: uri, attendeeDid: CAROL, status: 'going', isGuest: true, updatedAt: 0, checkedInAt: 0, checkedInBy: '' });
    expect(await status(`/media/${banner.id}`, CAROL)).toBe(200);
    expect(await status(`/media/${other.id}`, CAROL)).toBe(404);

    // The hosts stop sharing: the link is dead, and Carol, who is coming, still sees her event.
    index.events.set(uri, { ...event, shareable: false });
    expect(await status(`/media/${banner.id}?share=share-token-0123456789`)).toBe(401);
    expect(await status(`/media/${banner.id}`, CAROL)).toBe(200);
    index.events.delete(uri);
    index.rsvps.clear();
    expect(await status(`/media/${banner.id}`, CAROL)).toBe(404);
  });

  test('files in chats and in groups outside a community count against the person who sends them', async () => {
    const small = createMediaCore({ ...deps, limits: { ...deps.limits, personalStorageBytes: 1500 } }, { tmpDir: dir });
    const send = (did: string, size: number) => small.uploadEncrypted(did, CHAT, 'file', new Response(new Uint8Array(size)).body!);
    for (const row of [...index.media.values()]) if (row.ownerDid === BOB) index.media.delete(row.id);
    const first = await send(BOB, 1000);
    await expect(send(BOB, 600)).rejects.toThrow('outside a community');
    // Someone else's files are not his, and what he deletes makes room.
    await small.service.remove([first.id]);
    await small.service.remove([(await send(BOB, 600)).id]);
  });

  test('only its uploader deletes an encrypted attachment; group and profile uploads are not deleted this way', async () => {
    const remove = (id: string, did: string) => app.request(`/api/media/${id}`, { method: 'DELETE', headers: { 'x-test-did': did } });
    const enc = await app.request(`/api/media/encrypted?chatId=${CHAT}&kind=file`, { method: 'POST', body: new Uint8Array(500).fill(9), headers: { 'x-test-did': ALICE } });
    const { id } = (await enc.json()) as { id: string };
    const key = index.media.get(id)!.storageKey;
    expect(await core.storage.open(key)).not.toBeNull();
    // Bob is in the chat and can read the file, but it is not his to delete.
    expect((await remove(id, BOB)).status).toBe(404);
    expect((await remove(id, CAROL)).status).toBe(404);
    expect(index.media.has(id)).toBe(true);
    expect((await remove(id, ALICE)).status).toBe(200);
    expect(index.media.has(id)).toBe(false);
    expect(await core.storage.open(key)).toBeNull();
    expect((await remove(id, ALICE)).status).toBe(404);

    // A post may still name a group upload, so its owner cannot delete it from under the post.
    const inGroup = await uploadOk(await png(), { type: 'image/png' });
    expect((await remove(inGroup.id, ALICE)).status).toBe(404);
    expect(index.media.has(inGroup.id)).toBe(true);
  });

  test('an encrypted upload over the limit is refused', async () => {
    const res = await app.request(`/api/media/encrypted?chatId=${CHAT}&kind=video`, {
      method: 'POST',
      body: new Uint8Array(LIMIT + 64 * 1024),
      headers: { 'x-test-did': ALICE },
    });
    expect(res.status).toBe(413);
  });
});

const BOUNDARY = 'dogparktestboundary';
type FormPart = { field: string; value: string } | { file: string; type: string; bytes: Uint8Array };

/** A form sent by hand, so a test decides the order of its parts and when, or whether, it ends. */
function openForm(parts: FormPart[], to: { request: typeof app.request } = app) {
  const text = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      parts.forEach((part, i) => {
        const head = 'field' in part ? `name="${part.field}"` : `name="file"; filename="${part.file}"\r\nContent-Type: ${part.type}`;
        c.enqueue(text.encode(`${i ? '\r\n' : ''}--${BOUNDARY}\r\nContent-Disposition: form-data; ${head}\r\n\r\n`));
        c.enqueue('field' in part ? text.encode(part.value) : part.bytes);
      });
    },
  });
  return {
    /** Sends what there is so far. The answer may come before the form ends. */
    send: (did: string, session = 'test-session') =>
      to.request('/api/media', {
        method: 'POST',
        body,
        headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, 'x-test-did': did, 'x-test-session': session },
        duplex: 'half',
      } as RequestInit),
    finish() {
      controller.enqueue(text.encode(`\r\n--${BOUNDARY}--\r\n`));
      controller.close();
    },
  };
}

const smallPng = async () => new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#d1c4e9' } }).png().toBuffer());
const into = (group: string): FormPart[] => [
  { field: 'scopeKind', value: 'group' },
  { field: 'scopeId', value: group },
];

describe('bounds on uploads', () => {
  test('where a file goes is said before the file, and checked before any of it is kept', async () => {
    // Out of order: the file cannot be placed when it starts to arrive.
    const backwards = openForm([{ file: 'a.png', type: 'image/png', bytes: await smallPng() }, ...into(PRIVATE_GROUP)]);
    backwards.finish();
    const first = await backwards.send(ALICE);
    expect(first.status).toBe(400);
    expect(((await first.json()) as { message: string }).message).toContain('where this file will be posted');

    // Carol is not in the group. She is answered while her file is still arriving: the form is
    // never finished, so an answer that waited for the whole file would never come.
    const form = openForm([...into(PRIVATE_GROUP), { file: 'big.bin', type: 'video/mp4', bytes: new Uint8Array(256 * 1024) }]);
    const res = await form.send(CAROL);
    expect(res.status).toBe(403);
    form.finish();
  });

  test('the form has only its own fields, once each and short in all, refused as they arrive', async () => {
    const refused = async (parts: FormPart[], message: string) => {
      // Never finished: an answer that waited for the end of the form would never come.
      const res = await openForm(parts).send(ALICE);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { message: string }).message).toContain(message);
    };
    await refused([...into(PRIVATE_GROUP), { field: 'x0', value: 'a' }], 'fields it should not have');
    await refused([...into(PRIVATE_GROUP), { field: 'scopeId', value: PRIVATE_GROUP }], 'fields it should not have');
    await refused([{ field: '', value: 'a' }], 'fields it should not have');
    await refused([...into(PRIVATE_GROUP), { field: 'file', value: 'not a file' }], 'Choose a file');
    // Each field under its own cap, all of them together over the total.
    await refused([{ field: 'scopeKind', value: '€'.repeat(2000) }, { field: 'scopeId', value: '€'.repeat(2000) }], 'too long');
    // A form as the app sends it is still taken.
    const ok = openForm([...into(PRIVATE_GROUP), { field: 'alt', value: 'ü'.repeat(1000) }, { file: 'a.png', type: 'image/png', bytes: await smallPng() }]);
    ok.finish();
    expect((await ok.send(ALICE)).status).toBe(200);
  });

  test('a member of another deployment uploads to groups here, not to a profile', async () => {
    const png = await smallPng();
    // The federation home's sessions are the ones whose ID starts `fed:`.
    const federated = (scope: FormPart[]) => {
      const form = openForm([...scope, { file: 'a.png', type: 'image/png', bytes: png }]);
      form.finish();
      return form.send(ALICE, 'fed:abc');
    };
    expect((await federated([{ field: 'scopeKind', value: 'profile' }, { field: 'scopeId', value: '' }])).status).toBe(403);
    expect((await federated(into(PRIVATE_GROUP))).status).toBe(200);
  });

  test('a person has only so many uploads under way', async () => {
    const png = await smallPng();
    const open = Array.from({ length: UPLOADS_PER_PERSON }, () => openForm([...into(PRIVATE_GROUP), { file: 'a.png', type: 'image/png', bytes: png }]));
    const pending = open.map((form) => form.send(ALICE));
    await Bun.sleep(30);
    const extra = await upload(png, { type: 'image/png' });
    expect(extra.status).toBe(429);
    expect(((await extra.json()) as { message: string }).message).toContain('several uploads going');
    const encrypted = await app.request(`/api/media/encrypted?chatId=${CHAT}&kind=file`, { method: 'POST', body: new Uint8Array(64), headers: { 'x-test-did': ALICE } });
    expect(encrypted.status).toBe(429);
    // Nobody else is held up by it.
    expect((await upload(png, { type: 'image/png', did: BOB, scopeKind: 'profile', scopeId: '' })).status).toBe(200);
    for (const form of open) form.finish();
    expect((await Promise.all(pending)).map((res) => res.status)).toEqual(open.map(() => 200));
    // And each upload that ends makes room for the next.
    expect((await upload(png, { type: 'image/png' })).status).toBe(200);
  });

  test('uploads share one budget of disk, counted as the bytes arrive', async () => {
    const tight = createMediaCore(deps, { tmpDir: dir, spoolBudgetBytes: 256 * 1024 });
    const routes = mount(createMediaRoutes({ ...deps, media: tight.service }, fakeAuth, tight));
    const text = (bytes: number) => {
      const form = new FormData();
      form.append('scopeKind', 'profile');
      form.append('scopeId', '');
      form.append('file', new File([new Uint8Array(bytes).fill(0x61)], 'notes.txt', { type: 'text/plain' }));
      return routes.request('/api/media', { method: 'POST', body: form, headers: { 'x-test-did': ALICE } });
    };
    const over = await text(512 * 1024);
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toBe('RateLimited');
    // What a refused upload had taken is given back.
    expect((await text(128 * 1024)).status).toBe(200);
    expect((await text(128 * 1024)).status).toBe(200);
  });

  test('a queue never runs more than its bound while places change hands', async () => {
    const queue = new JobQueue(2, 1000);
    let active = 0;
    let peak = 0;
    let done = 0;
    const job = (ticks: number) => async () => {
      active++;
      peak = Math.max(peak, active);
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      active--;
      done++;
    };
    // Jobs of uneven length arriving a tick or two apart: some land in the moment between one
    // job ending and a waiting one starting, which is when a place can be taken twice.
    const all: Promise<void>[] = [];
    for (let i = 0; i < 60; i++) {
      all.push(queue.run(job(1 + (i % 5))));
      await Promise.resolve();
      if (i % 3 === 0) await Promise.resolve();
    }
    await Promise.all(all);
    expect({ done, peak }).toEqual({ done: 60, peak: 2 });
  });
});

// `app.request` hands the routes a stream made in JavaScript. A real server hands them Bun's own
// request stream, which behaves differently at the edges, so uploads are checked over a socket too.
describe('over a real socket', () => {
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;

  beforeAll(() => {
    server = Bun.serve({ port: 0, fetch: (request, srv) => app.fetch(request, { server: srv }) });
    origin = `http://localhost:${server.port}`;
  });

  afterAll(async () => {
    await server.stop(true);
  });

  test('a form upload is stored and served back', async () => {
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#c8e6c9' } }).png().toBuffer();
    const form = new FormData();
    form.append('scopeKind', 'group');
    form.append('scopeId', PRIVATE_GROUP);
    form.append('file', new File([png as Uint8Array<ArrayBuffer>], 'park.png', { type: 'image/png' }));
    const res = await fetch(`${origin}/api/media`, { method: 'POST', body: form, headers: { 'x-test-did': ALICE } });
    const body = (await res.json()) as { id: string; status: string; width: number; message?: string };
    expect({ status: res.status, message: body.message }).toEqual({ status: 200, message: undefined });
    expect(body.status).toBe('ready');
    expect(body.width).toBe(40);
    const served = await fetch(`${origin}/media/${body.id}`, { headers: { 'x-test-did': ALICE } });
    expect(served.status).toBe(200);
    expect((await sharp(Buffer.from(await served.arrayBuffer())).metadata()).width).toBe(40);
  });

  test('an upload refused while its form is being read still answers with its own reason', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffe0b2' } }).png().toBuffer();
    const form = new FormData();
    form.append('scopeKind', 'group');
    form.append('scopeId', PRIVATE_GROUP);
    form.append('file', new File([png as Uint8Array<ArrayBuffer>], 'one.png', { type: 'image/png' }));
    // The second file is what gets the upload refused, with the rest of the form unread.
    form.append('file', new File([png as Uint8Array<ArrayBuffer>], 'two.png', { type: 'image/png' }));
    const res = await fetch(`${origin}/api/media`, { method: 'POST', body: form, headers: { 'x-test-did': ALICE } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe('Attach one file per upload.');
  });

  test('an encrypted upload is stored byte for byte', async () => {
    const cipher = crypto.getRandomValues(new Uint8Array(48 * 1024));
    const res = await fetch(`${origin}/api/media/encrypted?chatId=${CHAT}&kind=file`, { method: 'POST', body: cipher, headers: { 'x-test-did': ALICE } });
    const body = (await res.json()) as { id: string; message?: string };
    expect({ status: res.status, message: body.message }).toEqual({ status: 200, message: undefined });
    const served = await fetch(`${origin}/media/${body.id}`, { headers: { 'x-test-did': BOB } });
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(cipher);
  });

  // Last here: the server closes the connection it refuses on, and Bun's `fetch` has been seen to
  // answer the next request on that pooled connection with a bare 400 instead of reconnecting.
  test('an encrypted upload that outgrows the limit while streaming is refused with its own reason', async () => {
    // A streamed body declares no length, so the route cannot refuse it up front: the read itself must.
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= LIMIT + 2 * chunk.length) return controller.close();
        sent += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const res = await fetch(`${origin}/api/media/encrypted?chatId=${CHAT}&kind=file`, { method: 'POST', body, headers: { 'x-test-did': ALICE } });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe('PayloadTooLarge');
  });
});

describe('serving', () => {
  let id: string;
  let size: number;
  beforeAll(async () => {
    const txt = new TextEncoder().encode('hello range world, this is a plain text file for range tests\n');
    const info = await uploadOk(txt, { type: 'text/plain', name: 'notes "q".txt' });
    id = info.id;
    size = info.size;
  });

  test('documents download as attachments with safe headers', async () => {
    const res = await app.request(`/media/${id}`, { headers: { 'x-test-did': ALICE } });
    expect(res.headers.get('content-disposition')).toStartWith('attachment; filename="notes q.txt"');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/);
  });

  test('Range requests', async () => {
    const get = (range: string) => app.request(`/media/${id}`, { headers: { 'x-test-did': ALICE, range } });
    const first = await get('bytes=0-4');
    expect(first.status).toBe(206);
    expect(first.headers.get('content-range')).toBe(`bytes 0-4/${size}`);
    expect(await first.text()).toBe('hello');
    const tail = await get('bytes=-6');
    expect(await tail.text()).toBe('tests\n');
    const open = await get(`bytes=${size - 3}-`);
    expect(open.headers.get('content-length')).toBe('3');
    expect((await get(`bytes=${size}-`)).status).toBe(416);
    expect((await get('bytes=0-1,4-5')).status).toBe(200);
    expect(parseRange('bytes=5-2', 10)).toBeNull();
  });

  test('conditional GET answers 304 for the same ETag', async () => {
    const first = await app.request(`/media/${id}`, { headers: { 'x-test-did': ALICE } });
    const etag = first.headers.get('etag')!;
    const again = await app.request(`/media/${id}`, { headers: { 'x-test-did': ALICE, 'if-none-match': etag } });
    expect(again.status).toBe(304);
  });

  test('refsFor and remove', async () => {
    const refs = deps.media.refsFor([id], ALICE, { kind: 'group', id: PRIVATE_GROUP });
    expect(refs[0]).toMatchObject({ id, kind: 'file', mime: 'text/plain' });
    expect(() => deps.media.refsFor([id], BOB, { kind: 'group', id: PRIVATE_GROUP })).toThrow();
    expect(() => deps.media.refsFor([id], ALICE, { kind: 'group', id: PUBLIC_GROUP })).toThrow();
    expect(deps.media.url(id)).toBe(`/media/${id}`);
    expect(deps.media.url('')).toBe('');
    await deps.media.remove([id, 'unknown']);
    expect(index.media.has(id)).toBe(false);
    expect((await app.request(`/media/${id}`, { headers: { 'x-test-did': ALICE } })).status).toBe(404);
  });

  test('alt text is kept with the upload, trimmed and capped, and travels in the reference', async () => {
    const described = await uploadOk(new TextEncoder().encode('notes'), { type: 'text/plain', name: 'notes.txt', alt: '  Minutes of the\u0000 June meeting  ' });
    expect(deps.media.refsFor([described.id], ALICE, { kind: 'group', id: PRIVATE_GROUP })[0]?.alt).toBe('Minutes of the June meeting');
    const long = await uploadOk(new TextEncoder().encode('notes'), { type: 'text/plain', name: 'long.txt', alt: 'a'.repeat(1500) });
    expect(deps.media.refsFor([long.id], ALICE, { kind: 'group', id: PRIVATE_GROUP })[0]?.alt).toHaveLength(LIMITS.altTextMax);
    const plain = await uploadOk(new TextEncoder().encode('notes'), { type: 'text/plain', name: 'plain.txt' });
    expect(deps.media.refsFor([plain.id], ALICE, { kind: 'group', id: PRIVATE_GROUP })[0]).not.toHaveProperty('alt');
  });
});

test('an upload that takes long to process is answered in time, and its failure still reaches the person', async () => {
  const work = Promise.withResolvers<MediaInfo>();
  const res = await slowAnswer(work.promise, Promise.resolve(), 5);
  expect(res.status).toBe(200);
  await Bun.sleep(20);
  work.reject(new ApiError('UnsupportedMedia', 'This video could not be read.'));
  const text = await res.text();
  expect(text).toMatch(/^ {2,}\{/);
  expect(JSON.parse(text)).toMatchObject({ status: 'failed', error: 'This video could not be read.' });

  // Quick work keeps its own status, and nothing is said while the file is still arriving.
  await expect(slowAnswer(Promise.reject(new ApiError('Forbidden', 'No.')), new Promise(() => {}), 5)).rejects.toThrow('No.');
});
