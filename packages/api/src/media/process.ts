/**
 * Turns an uploaded file into what is stored, small: every picture becomes a WebP, video becomes
 * 720p H.264 unless it is already light, and audio is remuxed or transcoded under the attachment
 * limit. Metadata, location included, is dropped from all of them. Documents are kept as they are.
 * Stored bytes are paid for every month and again each time somebody looks at them. Every output and thumbnail is written into `work`, a directory the caller removes.
 */

import { join } from 'node:path';
import { LIMITS, type MediaKind } from '@dogpark/shared';
import sharp, { type Metadata, type OutputInfo } from 'sharp';
import { ApiError } from '../errors.ts';
import { JobQueue, type ProbeResult, ToolError, probe, run } from './ffmpeg.ts';

export interface ProcessInput {
  path: string;
  /** The sniffed type (or the declared one for plain text, which has no signature). */
  mime: string;
  kind: MediaKind;
  size: number;
  work: string;
}

export interface ProcessOutput {
  path: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  durationMs: number;
  thumbPath: string | null;
  /** True when the upload was over the attachment limit and was shrunk to fit. */
  compressed: boolean;
}

export interface ProcessTools {
  ffmpeg: string;
  ffprobe: string;
  /** libheif's `heif-dec`. Without it only HEIC files that are not a grid of tiles can be read. */
  heifDec?: string;
  /** Bounds ffmpeg and heif-dec work. */
  queue: JobQueue;
  /** Bounds image decoding and encoding, which costs memory in proportion to the picture. */
  images: JobQueue;
  /** Bytes an output may have. The attachment limit, lowered in tests. */
  limit?: number;
}

/**
 * Pixels in a stored still image: a 4:3 photo becomes 2560 by 1920, which fills any phone or laptop
 * screen. Counted in pixels, not by the long edge, so a long screenshot stays readable.
 */
const IMAGE_MAX_PIXELS = 2560 * 1920;
/** WebP itself stops at 16383. */
const IMAGE_MAX_EDGE = 8192;
const THUMB_EDGE = 480;
/**
 * Decoding beyond this many pixels is refused: a decompression bomb, not a photo. It admits a
 * phone's 108-megapixel mode and nothing larger, because a picture that cannot be shrunk while it
 * is read costs four bytes of memory a pixel, and `IMAGE_CONCURRENCY` of them are decoded at once.
 */
const MAX_INPUT_PIXELS = 120_000_000;
/** Pictures decoded at once. With `MAX_INPUT_PIXELS` this is what bounds the memory images can take. */
export const IMAGE_CONCURRENCY = 2;
/**
 * An image takes a second or so, so a longer line than ffmpeg's is still a short wait, and a page
 * of link previews asks for a couple of dozen at once. Beyond it the work is refused: each one
 * waiting holds a file on disk or up to 8 MB of a fetched picture in memory.
 */
export const IMAGE_MAX_WAITING = 32;

/**
 * Every picture the API decodes waits its turn here, whatever it is for (an upload, or the
 * preview image of a link): the bound is on the machine's memory. One queue per process.
 */
export const imageQueue = new JobQueue(IMAGE_CONCURRENCY, IMAGE_MAX_WAITING);

// One thread per picture: the queue already runs as many pictures as the machine has cores to
// spare, and libvips' default of a thread per core for each would starve the request loop.
sharp.concurrency(1);
// libvips keeps recent operations and their files open to reuse them. No upload is seen twice.
sharp.cache(false);
/** Per ffmpeg process. A 500 MB video at `veryfast` takes a few minutes; this is the backstop. */
export const TRANSCODE_TIMEOUT_MS = 20 * 60_000;

const failed = (message: string) => new ApiError('UnsupportedMedia', message);

export async function processUpload(input: ProcessInput, tools: ProcessTools): Promise<ProcessOutput> {
  const limit = tools.limit ?? LIMITS.attachmentMaxBytes;
  switch (input.kind) {
    case 'image':
      return tools.images.run(() => processImage(input, tools, limit));
    case 'video':
      return tools.queue.run(() => processVideo(input, tools, limit));
    case 'audio':
      return tools.queue.run(() => processAudio(input, tools, limit));
    case 'file':
      if (input.size > limit) throw new ApiError('PayloadTooLarge', 'Documents over 25 MB cannot be attached.');
      return { path: input.path, mime: input.mime, size: input.size, width: 0, height: 0, durationMs: 0, thumbPath: null, compressed: false };
  }
}

const FFMPEG_BASE = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error'];

/**
 * Pixels in a frame of video that is decoded: 4K either way up (3840 by 2160, and the 4096-wide
 * cinema size) with room to spare, and nothing larger. A decoder holds several frames at once, so a
 * tiny file that says 8192 by 8192 costs gigabytes. Checked from the probe, and given to every
 * decoder too, since a stream can change size after the header the probe read.
 */
export const MAX_VIDEO_PIXELS = 4096 * 2304;
/** Decoder threads per ffmpeg run: each holds frames of its own, and two runs share the machine. */
const DECODE_THREADS = '2';
/** Input options for any run that decodes: bounded threads, and pictures no larger than `pixels`. */
const decodeLimits = (pixels: number): string[] => ['-threads', DECODE_THREADS, '-max_pixels', String(pixels)];
const tooLarge = () => failed('Videos larger than 4K cannot be attached. Export it at 4K or smaller and try again.');

// ----- Images ------------------------------------------------------------------------------------

/**
 * Decodes a HEIC photo to PNG. Phone cameras store a photo as a grid of 512-pixel tiles.
 * libheif's `heif-dec` puts the grid together; ffmpeg's command line (8.0 included) decodes one
 * tile of it and reports success. So ffmpeg is trusted only with a file that has no grid, and a
 * grid without `heif-dec` is refused rather than stored as its top-left corner.
 */
async function decodeHeic(path: string, png: string, tools: ProcessTools): Promise<void> {
  if (tools.heifDec) {
    try {
      await run([tools.heifDec, path, png], { timeoutMs: 120_000 });
      // A file holding several pictures is written as numbered files instead; treat it as unread.
      if (await Bun.file(png).exists()) return;
    } catch {
      // Not installed, or it could not read this file. ffmpeg may still manage a simple one.
    }
  }
  const groups = await run([tools.ffprobe, '-v', 'error', ...decodeLimits(MAX_INPUT_PIXELS), '-protocol_whitelist', 'file', '-show_entries', 'stream_group=index', '-of', 'csv=p=0', '-i', path], {
    timeoutMs: 30_000,
    captureStdout: true,
  });
  if (groups.trim()) throw new ToolError('This HEIC file is a tile grid, which needs heif-dec.');
  await run([tools.ffmpeg, ...FFMPEG_BASE, ...decodeLimits(MAX_INPUT_PIXELS), '-protocol_whitelist', 'file', '-i', path, '-frames:v', '1', '-map_metadata', '-1', '-c:v', 'png', '-f', 'image2', png], {
    timeoutMs: 120_000,
  });
}

async function processImage(input: ProcessInput, tools: ProcessTools, limit: number): Promise<ProcessOutput> {
  try {
    return await encodeImage(input.path, input, limit);
  } catch (error) {
    // The prebuilt libvips reads HEIF containers but has no HEVC decoder, so a HEIC photo that
    // sharp cannot decode is decoded into a lossless PNG first.
    if (input.mime !== 'image/heic' || (error instanceof ApiError && error.code === 'PayloadTooLarge')) throw error;
    const png = join(input.work, 'heic.png');
    await tools.queue
      .run(() => decodeHeic(input.path, png, tools))
      .catch(() => {
        throw failed('This HEIC photo could not be read. Try exporting it as JPEG.');
      });
    return encodeImage(png, input, limit);
  }
}

async function encodeImage(source: string, input: ProcessInput, limit: number): Promise<ProcessOutput> {
  let meta: Metadata;
  try {
    meta = await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw failed('This image could not be read. It may be damaged.');
  }
  const pages = meta.pages ?? 1;
  const animated = pages > 1 && (meta.format === 'gif' || meta.format === 'webp');
  const { width = 1, height = 1 } = meta;
  // The first step is nearly always the one kept; the rest are for pictures that barely compress.
  const steps = animated
    ? [720, 540, 400, 280].map((edge, i) => ({ edge, quality: 70 - i * 10 }))
    : [1, 0.75, 0.5, 0.3].map((share, i) => ({
        edge: Math.round(Math.min(IMAGE_MAX_EDGE, Math.max(width, height) * Math.min(1, share * Math.sqrt(IMAGE_MAX_PIXELS / (width * height))))),
        quality: 80 - i * 10,
      }));

  for (let i = 0; i < steps.length; i++) {
    const { edge, quality } = steps[i]!;
    let pipeline = sharp(source, { animated, limitInputPixels: MAX_INPUT_PIXELS });
    // Auto-orient from EXIF; animated images carry no orientation. Metadata is dropped by default.
    if (!animated) pipeline = pipeline.rotate();
    const target = join(input.work, `image-${i}.webp`);
    let info: OutputInfo;
    try {
      info = await pipeline
        .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
        // A PNG is mostly a screenshot or a drawing, whose coloured text blurs without the better subsampling.
        .webp({ quality, effort: animated ? 3 : 4, smartSubsample: meta.format === 'png' })
        .toFile(target);
    } catch {
      throw failed('This image could not be processed. It may be damaged.');
    }
    if (info.size <= limit) {
      const thumbPath = join(input.work, 'thumb.webp');
      await sharp(target, { limitInputPixels: MAX_INPUT_PIXELS })
        .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 75 })
        .toFile(thumbPath);
      return {
        path: target,
        mime: 'image/webp',
        size: info.size,
        width: info.width,
        // An animated output is a vertical strip of its frames.
        height: animated ? Math.round(info.height / pages) : info.height,
        durationMs: 0,
        thumbPath,
        compressed: input.size > limit,
      };
    }
  }
  throw new ApiError('PayloadTooLarge', 'This image could not be made small enough to attach. Try a smaller image.');
}

// ----- Video -------------------------------------------------------------------------------------

/** The demuxer to force for each sniffed type, so an input can never pick a playlist or concat demuxer. */
const DEMUXER: Record<string, string> = {
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/3gpp': 'mov',
  'audio/mp4': 'mov',
  'video/webm': 'matroska',
  'video/x-matroska': 'matroska',
  'audio/webm': 'matroska',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
};

const inputArgs = (input: ProcessInput): string[] => {
  const demuxer = DEMUXER[input.mime];
  if (!demuxer) throw failed('This kind of file cannot be processed.');
  return [...decodeLimits(MAX_VIDEO_PIXELS), '-protocol_whitelist', 'file', '-f', demuxer, '-i', input.path];
};

/** Global and per-stream metadata (GPS location, device, owner) and chapters are not carried over. */
const STRIP = ['-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn'];

/**
 * A video lighter than this (kbit/s, sound included) is kept as it is if every browser plays it:
 * it is about what our own encoding may reach at most, so encoding it again would save little.
 * A phone records at 10,000 and up.
 */
const LIGHT_KBPS = 3000;

/** x264's constant quality. Most clips come out well under their rung's `maxKbps`. */
const VIDEO_CRF = 24;

/** Short edge, and the least video bitrate (kbit/s) that still looks acceptable at it. */
const LADDER = [
  { edge: 720, minKbps: 1000, maxKbps: 2500 },
  { edge: 540, minKbps: 650, maxKbps: 1600 },
  { edge: 480, minKbps: 450, maxKbps: 1200 },
  { edge: 360, minKbps: 280, maxKbps: 800 },
  { edge: 240, minKbps: 150, maxKbps: 400 },
] as const;

async function probeOrFail(tools: ProcessTools, input: ProcessInput): Promise<ProbeResult> {
  try {
    return await probe(tools.ffprobe, input.path, DEMUXER[input.mime], decodeLimits(MAX_VIDEO_PIXELS));
  } catch (error) {
    // Some ffprobe versions stop at a frame over the limit instead of reporting its size.
    if (input.kind === 'video' && error instanceof Error && /max pixel count/.test(error.message)) throw tooLarge();
    throw failed(`This ${input.kind} could not be read. It may be damaged or in a format that is not supported.`);
  }
}

async function processVideo(input: ProcessInput, tools: ProcessTools, limit: number): Promise<ProcessOutput> {
  const info = await probeOrFail(tools, input);
  if (!info.video) throw failed('This file has no video in it.');
  if (info.video.width * info.video.height > MAX_VIDEO_PIXELS) throw tooLarge();
  // A size of nothing is what ffprobe reports when the frame it decoded to learn the size was over the limit.
  if (!info.video.width || !info.video.height) throw failed('The size of this video could not be read. Videos larger than 4K cannot be attached.');
  if (info.durationMs <= 0) throw failed('The length of this video could not be read. It may be damaged.');

  const isoContainer = ['video/mp4', 'video/quicktime', 'video/3gpp'].includes(input.mime);
  const webmContainer = input.mime === 'video/webm';
  const audioOk = (codecs: string[]) => !info.audio || codecs.includes(info.audio.codec);
  const seconds = info.durationMs / 1000;
  const light = (input.size * 8) / seconds / 1000 <= LIGHT_KBPS;
  // H.264 in MP4 and VP8/VP9/AV1 in WebM play in every browser the site supports, so a light one is only remuxed.
  // HEVC (the iPhone default) does not play in every browser, so it is transcoded like the rest.
  const remuxMp4 = isoContainer && info.video.codec === 'h264' && audioOk(['aac', 'mp3']);
  // Not Vorbis in WebM: its header keeps the tags of the file it was first in, and a copy takes them along.
  const remuxWebm = webmContainer && ['vp8', 'vp9', 'av1'].includes(info.video.codec) && audioOk(['opus']);

  if (light && input.size <= limit && (remuxMp4 || remuxWebm)) {
    const out = join(input.work, remuxMp4 ? 'video.mp4' : 'video.webm');
    await run(
      [
        tools.ffmpeg, ...FFMPEG_BASE, ...inputArgs(input),
        '-map', '0:v:0', '-map', '0:a:0?', ...STRIP, '-c', 'copy',
        ...(remuxMp4 ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'webm']),
        out,
      ],
      { timeoutMs: 5 * 60_000 },
    ).catch(() => {
      throw failed('This video could not be processed. It may be damaged.');
    });
    const size = Bun.file(out).size;
    if (size <= limit) return finishVideo(out, remuxMp4 ? 'video/mp4' : 'video/webm', size, input, tools, false);
  }

  // What would fill the limit. Quality decides the size of a short video; this bounds a long one.
  const totalKbps = (limit * 0.92 * 8) / seconds / 1000;
  const audioKbps = !info.audio ? 0 : totalKbps > 1200 ? 128 : totalKbps > 500 ? 96 : 64;
  let videoKbps = totalKbps - audioKbps;
  const shortEdge = Math.min(info.video.width, info.video.height) || 720;
  const rung = LADDER.find((r) => videoKbps >= r.minKbps);
  if (!rung) {
    const maxMinutes = Math.floor((limit * 0.92 * 8) / ((LADDER[LADDER.length - 1]!.minKbps + 64) * 1000) / 60);
    throw new ApiError(
      'PayloadTooLarge',
      `This video is too long to fit in 25 MB at a watchable quality. Videos up to about ${maxMinutes} minutes can be attached; trim it and try again.`,
    );
  }
  videoKbps = Math.floor(Math.min(videoKbps, rung.maxKbps));
  const edge = Math.min(rung.edge, shortEdge);
  const out = join(input.work, 'video.mp4');

  let attempt = 0;
  for (;;) {
    // ffmpeg rotates by the display matrix before filters run, so iw/ih are as the viewer sees them.
    const scale = `scale='if(gt(iw,ih),-2,min(${edge},iw))':'if(gt(iw,ih),min(${edge},ih),-2)',format=yuv420p`;
    await run(
      [
        tools.ffmpeg, ...FFMPEG_BASE, ...inputArgs(input),
        '-map', '0:v:0', '-map', '0:a:0?', ...STRIP,
        '-vf', scale, '-fpsmax', '30',
        '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high',
        '-crf', String(VIDEO_CRF), '-maxrate', `${videoKbps}k`, '-bufsize', `${videoKbps * 2}k`,
        ...(info.audio ? ['-c:a', 'aac', '-b:a', `${audioKbps}k`, '-ac', '2'] : []),
        '-max_muxing_queue_size', '1024',
        '-movflags', '+faststart', '-f', 'mp4', out,
      ],
      { timeoutMs: TRANSCODE_TIMEOUT_MS },
    ).catch((error: unknown) => {
      throw failed(
        error instanceof Error && error.message.includes('took longer')
          ? 'This video took too long to process. Try a shorter clip.'
          : 'This video could not be converted. It may be damaged or use an unsupported format.',
      );
    });
    const size = Bun.file(out).size;
    if (size <= limit) return finishVideo(out, 'video/mp4', size, input, tools, input.size > limit);
    // Rate control overshot: aim lower by the overshoot, once.
    if (attempt++ >= 1) throw new ApiError('PayloadTooLarge', 'This video could not be made small enough to attach. Try a shorter clip.');
    videoKbps = Math.floor(videoKbps * (limit / size) * 0.9);
  }
}

async function finishVideo(
  path: string,
  mime: string,
  size: number,
  input: ProcessInput,
  tools: ProcessTools,
  compressed: boolean,
): Promise<ProcessOutput> {
  const info = await probe(tools.ffprobe, path, undefined, decodeLimits(MAX_VIDEO_PIXELS));
  const v = info.video!;
  const turned = Math.abs(v.rotation) % 180 === 90;
  const poster = join(input.work, 'poster.png');
  const at = Math.min(1, info.durationMs / 3000);
  let thumbPath: string | null = join(input.work, 'thumb.webp');
  try {
    await run(
      [tools.ffmpeg, ...FFMPEG_BASE, ...decodeLimits(MAX_VIDEO_PIXELS), '-protocol_whitelist', 'file', '-ss', at.toFixed(2), '-i', path, '-frames:v', '1', '-map_metadata', '-1', '-f', 'image2', '-c:v', 'png', poster],
      { timeoutMs: 60_000 },
    );
    await sharp(poster).resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toFile(thumbPath);
  } catch {
    // A video without a poster still plays; the client shows a plain tile.
    thumbPath = null;
  }
  return {
    path,
    mime,
    size,
    width: turned ? v.height : v.width,
    height: turned ? v.width : v.height,
    durationMs: info.durationMs,
    thumbPath,
    compressed,
  };
}

// ----- Audio -------------------------------------------------------------------------------------

/** Output muxer and type for audio that is only remuxed. */
const AUDIO_REMUX: Record<string, { muxer: string; ext: string; mime: string; extra?: string[] }> = {
  'audio/mpeg': { muxer: 'mp3', ext: 'mp3', mime: 'audio/mpeg', extra: ['-write_xing', '1', '-id3v2_version', '0'] },
  'audio/ogg': { muxer: 'ogg', ext: 'ogg', mime: 'audio/ogg' },
  'audio/wav': { muxer: 'wav', ext: 'wav', mime: 'audio/wav' },
  'audio/aac': { muxer: 'adts', ext: 'aac', mime: 'audio/aac' },
  'audio/mp4': { muxer: 'ipod', ext: 'm4a', mime: 'audio/mp4', extra: ['-movflags', '+faststart'] },
  'video/mp4': { muxer: 'ipod', ext: 'm4a', mime: 'audio/mp4', extra: ['-movflags', '+faststart'] },
  'audio/webm': { muxer: 'webm', ext: 'webm', mime: 'audio/webm' },
  'video/webm': { muxer: 'webm', ext: 'webm', mime: 'audio/webm' },
};

async function processAudio(input: ProcessInput, tools: ProcessTools, limit: number): Promise<ProcessOutput> {
  const info = await probeOrFail(tools, input);
  if (!info.audio) throw failed('This file has no audio in it.');
  if (info.durationMs <= 0) throw failed('The length of this recording could not be read. It may be damaged.');

  const remux = AUDIO_REMUX[input.mime];
  // `ipod` (m4a) only carries AAC and ALAC; anything else in an MP4 is transcoded. So is Vorbis in
  // WebM, whose header keeps the tags (a location, say) of the file it was first in.
  const remuxable = remux && !(remux.muxer === 'ipod' && !['aac', 'alac'].includes(info.audio.codec))
    && !(remux.muxer === 'webm' && info.audio.codec !== 'opus');
  if (input.size <= limit && remuxable) {
    const out = join(input.work, `audio.${remux.ext}`);
    const ok = await run(
      [tools.ffmpeg, ...FFMPEG_BASE, ...inputArgs(input), '-map', '0:a:0', '-vn', ...STRIP, '-c', 'copy', ...(remux.extra ?? []), '-f', remux.muxer, out],
      { timeoutMs: 5 * 60_000 },
    ).then(() => true, () => false);
    const size = ok ? Bun.file(out).size : Infinity;
    if (size <= limit) return { path: out, mime: remux.mime, size, width: 0, height: 0, durationMs: info.durationMs, thumbPath: null, compressed: false };
  }

  const seconds = info.durationMs / 1000;
  const kbps = Math.floor(Math.min(128, (limit * 0.93 * 8) / seconds / 1000));
  if (kbps < 24) {
    const maxMinutes = Math.floor((limit * 0.93 * 8) / (24 * 1000) / 60);
    throw new ApiError('PayloadTooLarge', `This recording is too long to fit in 25 MB. Recordings up to about ${maxMinutes} minutes can be attached.`);
  }
  const out = join(input.work, 'audio.m4a');
  await run(
    [
      tools.ffmpeg, ...FFMPEG_BASE, ...inputArgs(input),
      '-map', '0:a:0', '-vn', ...STRIP,
      '-c:a', 'aac', '-b:a', `${kbps}k`, ...(kbps < 64 ? ['-ac', '1'] : ['-ac', '2']),
      '-movflags', '+faststart', '-f', 'ipod', out,
    ],
    { timeoutMs: TRANSCODE_TIMEOUT_MS },
  ).catch(() => {
    throw failed('This recording could not be converted. It may be damaged or use an unsupported format.');
  });
  const size = Bun.file(out).size;
  if (size > limit) throw new ApiError('PayloadTooLarge', 'This recording could not be made small enough to attach.');
  return { path: out, mime: 'audio/mp4', size, width: 0, height: 0, durationMs: info.durationMs, thumbPath: null, compressed: input.size > limit };
}
