/**
 * Reading a body that came off a socket, and ending the read.
 *
 * Nothing here trusts `Content-Length`: a body sent in chunks has none, and Bun will take hundreds
 * of megabytes of it. A body is counted as it arrives and the read stops at the caller's limit.
 * That goes for the answers of servers we call as much as for requests sent to us: a person's PDS
 * is theirs to run.
 *
 * Bun's own request stream is not the stream the standard describes at the edges (Bun 1.3.14):
 * `releaseLock` throws a bare TypeError when the body is let go before its end has been read, and
 * `cancel` can make Bun answer the request itself, so the person never sees why their upload was
 * refused. A stream made in JavaScript does neither, which is why a test through `app.request`
 * passes where the same request over a socket fails. So a body is ended only through `stopReading`.
 *
 * Not cancelling costs nothing: once the handler has answered, Bun closes a connection whose body
 * was not read to the end and drops what is still arriving without buffering it.
 */

/** Lets go of `reader`, whether or not the stream was read to its end. Never throws; safe in a `finally`. */
export function stopReading(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try {
    reader.releaseLock();
  } catch {
    // See the file comment. Nothing else reads this stream, so a lock that stays held harms nothing.
  }
}

/**
 * The request's body as text, or null when it is longer than `maxBytes`. The read stops at the
 * limit, so a body of any length costs at most `maxBytes` of memory. Throws only if the read fails.
 */
export async function readTextCapped(request: Request, maxBytes: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  try {
    return await textUpTo(reader, maxBytes);
  } finally {
    stopReading(reader);
  }
}

/**
 * The body of an answer to a request we made, as text, or null when it is longer than `maxBytes`.
 * An answer that is too long is hung up on, so the rest of it is never downloaded.
 */
export async function readResponseCapped(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const text = Number(response.headers.get('content-length') ?? 0) > maxBytes ? null : await textUpTo(reader, maxBytes);
  // Unlike a request's stream (see the file comment), a fetched one may be cancelled. Bun goes on
  // receiving the rest and throws it away, so what ends the download is the request's own timeout.
  if (text === null) await reader.cancel().catch(() => undefined);
  return text;
}

/** As `readResponseCapped`, for an answer that is not text. */
export async function readResponseBytesCapped(response: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const bytes = Number(response.headers.get('content-length') ?? 0) > maxBytes ? null : await bytesUpTo(reader, maxBytes);
  if (bytes === null) await reader.cancel().catch(() => undefined);
  return bytes;
}

async function textUpTo(reader: ReadableStreamDefaultReader<Uint8Array>, maxBytes: number): Promise<string | null> {
  const bytes = await bytesUpTo(reader, maxBytes);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

async function bytesUpTo(reader: ReadableStreamDefaultReader<Uint8Array>, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) return null;
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}
