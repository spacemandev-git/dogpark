/**
 * Android HTTP for client-core. Requests run in NativeScript's own background task
 * (`org.nativescript.widgets.Async.Http`, an `HttpURLConnection` on a worker thread), which reads
 * the whole response natively and calls back on the main thread. JavaScript never touches the
 * socket, so the UI stays responsive during uploads. Bodies are built as Java byte arrays here,
 * because the core `Http` module copies an `ArrayBuffer` into Java one element at a time.
 *
 * Upload progress: `HttpURLConnection` writes a byte array in one call and reports nothing while it
 * does, so Android can only say that an upload has started. The UI shows that as "Uploading…".
 */

import { Screen } from '@nativescript/core';
import type { HttpRequest, HttpResponse } from '@dogpark/client-core';
import { multipartPieces, newBoundary } from '../multipart.ts';
import { fromJavaBytes, toJavaBytes } from './bytes.ts';

const JSON_TIMEOUT_MS = 60_000;
/** Uploads include the server compressing a large file before it answers. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

type Pending = { resolve: (r: HttpResponse) => void; reject: (e: Error) => void };
const pending = new Map<number, Pending>();
let nextId = 1;
let callback: org.nativescript.widgets.Async.CompleteCallback | null = null;

function ensureCallback(): org.nativescript.widgets.Async.CompleteCallback {
  callback ??= new org.nativescript.widgets.Async.CompleteCallback({
    onComplete(result: org.nativescript.widgets.Async.Http.RequestResult, context: unknown) {
      const id = Number(context);
      const waiting = pending.get(id);
      pending.delete(id);
      if (!waiting) return;
      if (result.error) {
        waiting.reject(new Error(String(result.error)));
        return;
      }
      waiting.resolve(responseOf(result));
    },
    onError(error: string, context: unknown) {
      const id = Number(context);
      const waiting = pending.get(id);
      pending.delete(id);
      waiting?.reject(new Error(String(error)));
    },
  });
  return callback;
}

function responseOf(result: org.nativescript.widgets.Async.Http.RequestResult): HttpResponse {
  const headers = new Map<string, string>();
  const list = result.headers;
  if (list) {
    for (let i = 0; i < list.size(); i++) {
      const pair = list.get(i) as org.nativescript.widgets.Async.Http.KeyValuePair;
      if (!pair.key) continue;
      const key = String(pair.key).toLowerCase();
      headers.set(key, headers.has(key) ? `${headers.get(key)}, ${pair.value}` : String(pair.value));
    }
  }
  const raw = result.raw;
  return {
    status: result.statusCode,
    header: (name) => headers.get(name.toLowerCase()) ?? null,
    text: async () => (raw ? String(raw.toString('UTF-8')) : ''),
    bytes: async () => (raw ? fromJavaBytes(raw.toByteArray()) : new Uint8Array(0)),
  };
}

function utf8(text: string): androidNative.Array<number> {
  return new java.lang.String(text).getBytes('UTF-8');
}

export async function httpRequest(request: HttpRequest): Promise<HttpResponse> {
  const headers = { ...request.headers };
  let content: java.nio.ByteBuffer | null = null;
  let total = 0;
  const body = request.body;
  if (typeof body === 'string') {
    const bytes = utf8(body);
    content = java.nio.ByteBuffer.wrap(bytes);
    total = bytes.length;
  } else if (body instanceof Uint8Array) {
    content = java.nio.ByteBuffer.wrap(toJavaBytes(body));
    total = body.length;
  } else if (body) {
    const { file } = body.file;
    const form = multipartPieces(body.fields, { field: body.file.field, name: file.name, type: file.type, bytes: await file.bytes() }, newBoundary());
    const out = new java.io.ByteArrayOutputStream();
    for (const piece of form.pieces) out.write(typeof piece === 'string' ? utf8(piece) : toJavaBytes(piece));
    const bytes = out.toByteArray();
    content = java.nio.ByteBuffer.wrap(bytes);
    total = bytes.length;
    headers['content-type'] = form.contentType;
  }
  if (request.cancel?.cancelled) throw new Error('Cancelled.');

  return new Promise<HttpResponse>((resolve, reject) => {
    const id = nextId++;
    const options = new org.nativescript.widgets.Async.Http.RequestOptions();
    options.url = request.url;
    options.method = request.method;
    options.timeout = content && total > 64 * 1024 ? UPLOAD_TIMEOUT_MS : JSON_TIMEOUT_MS;
    options.dontFollowRedirects = false;
    const list = new java.util.ArrayList<org.nativescript.widgets.Async.Http.KeyValuePair>();
    for (const [key, value] of Object.entries(headers)) list.add(new org.nativescript.widgets.Async.Http.KeyValuePair(key, value));
    options.headers = list;
    if (content) options.content = content;
    // Only used when a response is an image; the media we download are not decoded here.
    options.screenWidth = Screen.mainScreen.widthPixels;
    options.screenHeight = Screen.mainScreen.heightPixels;

    pending.set(id, { resolve, reject });
    // HttpURLConnection cannot be interrupted from here; a cancelled request is forgotten and its
    // answer, when it comes, is dropped.
    request.cancel?.onCancel(() => {
      if (pending.delete(id)) reject(new Error('Cancelled.'));
    });
    if (request.onUploadProgress && total > 0) request.onUploadProgress(0, total);
    org.nativescript.widgets.Async.Http.MakeRequest(options, ensureCallback(), new java.lang.Integer(id));
  });
}
