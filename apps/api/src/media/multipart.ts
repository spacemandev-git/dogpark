/**
 * A streaming `multipart/form-data` reader. `Request.formData()` holds the whole body in memory,
 * which is not acceptable for a 500 MB upload, so the file part is written to disk chunk by chunk
 * and the read stops as soon as a limit is crossed.
 */

import { ApiError } from '../errors.ts';
import { stopReading } from '../http/streams.ts';

export interface PartInfo {
  name: string;
  filename: string | null;
  contentType: string;
}

export interface PartSink {
  write(chunk: Uint8Array): void | Promise<void>;
  end(): void | Promise<void>;
}

const encoder = new TextEncoder();
const CRLF = encoder.encode('\r\n');
const HEADER_END = encoder.encode('\r\n\r\n');

/** Node's native `indexOf` over a view of the same memory: much faster than a JS loop. */
const find = (hay: Uint8Array, needle: Uint8Array): number =>
  Buffer.from(hay.buffer, hay.byteOffset, hay.byteLength).indexOf(needle);

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
const MAX_HEADER_BYTES = 16 * 1024;

export function boundaryOf(contentType: string): string | null {
  if (!/^multipart\/form-data\b/i.test(contentType)) return null;
  const match = /;\s*boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

/**
 * A quoted parameter's value. The closing quote is the one followed by the end or by another
 * parameter, because some clients (Bun's own FormData among them) put unescaped quotes in names.
 */
function quotedParam(header: string, param: string): string | undefined {
  const open = new RegExp(`(?:^|;)\\s*${param}="`, 'i').exec(header);
  if (!open) return undefined;
  const start = open.index + open[0].length;
  const closing = /"\s*(?:$|;\s*[A-Za-z*-]+=)/g;
  closing.lastIndex = start;
  const end = closing.exec(header);
  return end ? header.slice(start, end.index) : undefined;
}

function parseHeaders(raw: string): PartInfo {
  let name = '';
  let filename: string | null = null;
  let contentType = '';
  for (const line of raw.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'content-disposition') {
      name = /(?:^|;)\s*name="([^"]*)"/i.exec(value)?.[1] ?? /(?:^|;)\s*name=([^;\s]+)/i.exec(value)?.[1] ?? '';
      const star = /\bfilename\*=(?:UTF-8|utf-8)''([^;\s]+)/.exec(value)?.[1];
      if (star) {
        try {
          filename = decodeURIComponent(star);
        } catch {
          filename = star;
        }
      } else {
        const quoted = quotedParam(value, 'filename');
        const plain = quoted ?? /\bfilename=([^;\s]+)/i.exec(value)?.[1];
        // Browsers percent-encode quotes and line breaks in names; some clients backslash-escape instead.
        if (plain !== undefined) {
          filename = plain.replace(/\\(.)/g, '$1').replace(/%22/gi, '"').replace(/%0d/gi, '\r').replace(/%0a/gi, '\n');
        }
      }
    } else if (key === 'content-type') {
      contentType = value;
    }
  }
  return { name, filename, contentType };
}

/**
 * Reads `body` as multipart with `boundary`, asking `onPart` where each part's bytes go. Throws
 * `ApiError('InvalidRequest')` on a malformed body. Whatever `onPart` or a sink throws (a size
 * limit, say) stops the read there; the rest of the body is never received.
 */
export async function readMultipart(
  body: ReadableStream<Uint8Array>,
  boundary: string,
  onPart: (part: PartInfo) => PartSink,
): Promise<void> {
  // Prefixing CRLF lets the first boundary match the same delimiter as all the others.
  const delimiter = encoder.encode(`\r\n--${boundary}`);
  let buf: Uint8Array = CRLF.slice();
  let state: 'preamble' | 'afterDelimiter' | 'headers' | 'body' | 'done' = 'preamble';
  let sink: PartSink | null = null;
  const reader = body.getReader();
  const malformed = () => new ApiError('InvalidRequest', 'The upload was not a well-formed form. Try again.');

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value && value.length) buf = buf.length ? concat(buf, value) : value;
      // Advance through as many states as the buffered bytes allow.
      for (let progressed = true; progressed && state !== 'done'; ) {
        progressed = false;
        if (state === 'preamble') {
          const at = find(buf, delimiter);
          if (at < 0) {
            if (buf.length > MAX_HEADER_BYTES) throw malformed();
            break;
          }
          buf = buf.subarray(at + delimiter.length);
          state = 'afterDelimiter';
          progressed = true;
        } else if (state === 'afterDelimiter') {
          if (buf.length < 2) break;
          if (buf[0] === 0x2d && buf[1] === 0x2d) {
            state = 'done';
          } else if (buf[0] === 0x0d && buf[1] === 0x0a) {
            buf = buf.subarray(2);
            state = 'headers';
          } else {
            throw malformed();
          }
          progressed = true;
        } else if (state === 'headers') {
          const at = find(buf, HEADER_END);
          if (at < 0) {
            if (buf.length > MAX_HEADER_BYTES) throw malformed();
            break;
          }
          sink = onPart(parseHeaders(new TextDecoder().decode(buf.subarray(0, at))));
          buf = buf.subarray(at + HEADER_END.length);
          state = 'body';
          progressed = true;
        } else if (state === 'body') {
          const at = find(buf, delimiter);
          if (at >= 0) {
            if (at > 0) await sink!.write(buf.subarray(0, at));
            await sink!.end();
            sink = null;
            buf = buf.subarray(at + delimiter.length);
            state = 'afterDelimiter';
            progressed = true;
          } else {
            // Keep a tail that could be the start of a delimiter split across chunks.
            const safe = buf.length - (delimiter.length - 1);
            if (safe > 0) {
              await sink!.write(buf.subarray(0, safe));
              buf = buf.subarray(safe);
            }
            break;
          }
        }
      }
      if (state === 'done') break;
      if (done) throw malformed();
      // Copy the small remainder off the large chunk it views, so that chunk can be collected.
      if (buf.length < 256 * 1024 && buf.byteOffset !== 0) buf = buf.slice();
    }
  } finally {
    // On success too: an epilogue after the last boundary is never read.
    stopReading(reader);
  }
}
