/**
 * Running ffmpeg and ffprobe: a bounded queue (each job can use every core for minutes), a hard
 * timeout per process, and a typed reading of ffprobe's JSON. The same kind of queue bounds image
 * work in `process.ts`.
 */

/** Two jobs at once keeps a 2–4 CPU machine responsive; more only makes each job slower. */
export const FFMPEG_CONCURRENCY = 2;
/** Uploads waiting beyond this are refused. A phone clip takes seconds, so this many is a short wait. */
export const FFMPEG_MAX_WAITING = 12;

export class JobQueue {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly concurrency: number,
    private readonly maxWaiting: number,
  ) {}

  /** False when the queue is full: the caller should refuse the work rather than wait. */
  canAccept(): boolean {
    return this.running < this.concurrency || this.waiting.length < this.maxWaiting;
  }

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      return await job();
    } finally {
      // A finished job hands its place straight to whoever waited longest. Giving the place up
      // first would let a job that arrives at that moment start as well, one over the bound.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}

export class ToolError extends Error {
  override readonly name = 'ToolError';
}

/**
 * Runs a command with no shell, discarding stdout unless asked for, and keeping the end of stderr
 * for diagnostics. Rejects on a non-zero exit or when `timeoutMs` passes.
 */
export async function run(
  cmd: string[],
  options: { timeoutMs: number; captureStdout?: boolean; maxStdoutBytes?: number },
): Promise<string> {
  const proc = Bun.spawn(cmd, {
    stdin: 'ignore',
    stdout: options.captureStdout ? 'pipe' : 'ignore',
    stderr: 'pipe',
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill('SIGKILL');
  }, options.timeoutMs);
  try {
    const [stdout, stderr] = await Promise.all([
      options.captureStdout ? readCapped(proc.stdout as ReadableStream<Uint8Array>, options.maxStdoutBytes ?? 4 * 1024 * 1024) : '',
      readCapped(proc.stderr, 64 * 1024, true),
    ]);
    const code = await proc.exited;
    if (timedOut) throw new ToolError(`${cmd[0]} took longer than ${Math.round(options.timeoutMs / 1000)} s and was stopped.`);
    if (code !== 0) throw new ToolError(`${cmd[0]} exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
    return stdout;
  } finally {
    clearTimeout(timer);
  }
}

/** Reads a stream to text, keeping at most `max` bytes (the head, or the tail with `keepTail`). */
async function readCapped(stream: ReadableStream<Uint8Array>, max: number, keepTail = false): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    if (keepTail) {
      chunks.push(chunk);
      size += chunk.length;
      while (size > max && chunks.length > 1) size -= chunks.shift()!.length;
    } else if (size < max) {
      chunks.push(chunk.subarray(0, max - size));
      size += Math.min(chunk.length, max - size);
    }
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c.subarray(0, size - at), at);
    at += Math.min(c.length, size - at);
  }
  return new TextDecoder().decode(all);
}

export interface ProbeResult {
  durationMs: number;
  formatName: string;
  video: { codec: string; width: number; height: number; rotation: number; fps: number } | null;
  audio: { codec: string; channels: number } | null;
}

interface RawStream {
  codec_type?: unknown;
  codec_name?: unknown;
  width?: unknown;
  height?: unknown;
  channels?: unknown;
  avg_frame_rate?: unknown;
  disposition?: { attached_pic?: unknown };
  side_data_list?: { rotation?: unknown }[];
  tags?: { rotate?: unknown };
}

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
};

const rate = (value: unknown): number => {
  if (typeof value !== 'string') return 0;
  const [a, b] = value.split('/').map(Number);
  return a && b ? a / b : 0;
};

/**
 * `demuxer` forces the input format, so a crafted file cannot select a playlist or concat demuxer.
 * `decoder` is input options for the frames ffprobe decodes to fill in what a header leaves out.
 */
export async function probe(ffprobe: string, path: string, demuxer?: string, decoder: string[] = []): Promise<ProbeResult> {
  const out = await run(
    [ffprobe, '-v', 'error', ...decoder, '-protocol_whitelist', 'file', ...(demuxer ? ['-f', demuxer] : []), '-print_format', 'json', '-show_format', '-show_streams', '-i', path],
    { timeoutMs: 60_000, captureStdout: true },
  );
  let json: { format?: { duration?: unknown; format_name?: unknown }; streams?: RawStream[] };
  try {
    json = JSON.parse(out) as typeof json;
  } catch {
    throw new ToolError('ffprobe returned unreadable output.');
  }
  const streams = Array.isArray(json.streams) ? json.streams : [];
  // Cover art in audio files shows up as a one-frame video stream; it is not a video.
  const v = streams.find((s) => s.codec_type === 'video' && !num(s.disposition?.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  const rotation = v ? num(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate) : 0;
  return {
    durationMs: Math.round(num(json.format?.duration) * 1000),
    formatName: typeof json.format?.format_name === 'string' ? json.format.format_name : '',
    video: v
      ? { codec: String(v.codec_name ?? ''), width: num(v.width), height: num(v.height), rotation, fps: rate(v.avg_frame_rate) }
      : null,
    audio: a ? { codec: String(a.codec_name ?? ''), channels: num(a.channels) } : null,
  };
}
