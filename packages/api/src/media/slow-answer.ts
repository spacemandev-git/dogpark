/**
 * Answering an upload whose file takes long to process. The answer waits until the file is ready,
 * which for a video can be minutes after its last byte arrived, and a proxy on the way (Fly's, a
 * phone network's) cuts a connection that has been silent for half a minute.
 *
 * So when the work outlasts `quietMs`, the answer starts early: a 200 and a space every `quietMs`,
 * then the JSON, which may have spaces before it. The status is spent by then, so a failure is told
 * in the body, as a `MediaInfo` whose status is `failed`; clients treat that as a refusal.
 */

import type { MediaInfo } from '@dogpark/shared';
import { ApiError } from '../errors.ts';

export const QUIET_MS = 10_000;

/** `received` settles once the whole request has arrived: nothing is answered before that. */
export async function slowAnswer(work: Promise<MediaInfo>, received: Promise<void>, quietMs = QUIET_MS): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = received.then(() => new Promise<null>((resolve) => (timer = setTimeout(resolve, quietMs, null))));
  try {
    const quick = await Promise.race([work, quiet]);
    if (quick) return Response.json(quick);
  } finally {
    clearTimeout(timer);
  }

  const encoder = new TextEncoder();
  let beat: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const say = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // The person left. The work goes on; its result is theirs when they look again.
        }
      };
      say(' ');
      beat = setInterval(say, quietMs, ' ');
      const result = await work.catch(failure);
      clearInterval(beat);
      say(JSON.stringify(result));
      try {
        controller.close();
      } catch {
        // Already closed by the person leaving.
      }
    },
    cancel: () => clearInterval(beat),
  });
  return new Response(body, { headers: { 'Content-Type': 'application/json' } });
}

const failure = (error: unknown): MediaInfo => ({
  id: '',
  kind: 'file',
  mime: '',
  size: 0,
  width: 0,
  height: 0,
  durationMs: 0,
  name: '',
  status: 'failed',
  error: error instanceof ApiError ? error.message : 'This file could not be processed.',
  url: '',
  thumbUrl: '',
  compressed: false,
});
