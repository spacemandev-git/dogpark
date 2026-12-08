/**
 * Moves bytes between JavaScript and the platform without copying them one element at a time
 * through the bridge: local files into a Uint8Array, and Uint8Arrays into Java byte arrays or
 * NSData for native requests.
 */

import { File, Utils } from '@nativescript/core';
import { toBase64url } from '@dogpark/crypto';

export function readFileBytes(path: string): Uint8Array {
  // NativeScript's reader for content:// URIs (what the photo and document pickers return) hands
  // back a whole number of 16 KB chunks, zero-filled past the end of the file, so read those here.
  if (__ANDROID__ && path.startsWith('content://')) return readContentUri(path);
  const native = File.fromPath(path).readSync();
  if (__ANDROID__) return fromJavaBytes(native as androidNative.Array<number>);
  return fromNSData(native as NSData);
}

function readContentUri(uri: string): Uint8Array {
  const resolver = Utils.android.getApplicationContext().getContentResolver();
  const input = resolver.openInputStream(android.net.Uri.parse(uri));
  if (!input) throw new Error('This file could not be read.');
  const out = new java.io.ByteArrayOutputStream();
  const buffer = Array.create('byte', 64 * 1024);
  try {
    for (;;) {
      const n = input.read(buffer);
      if (n < 0) break;
      out.write(buffer, 0, n);
    }
  } finally {
    input.close();
  }
  return fromJavaBytes(out.toByteArray());
}

/** A Java byte[] as a Uint8Array the JavaScript side owns. */
export function fromJavaBytes(javaBytes: androidNative.Array<number>): Uint8Array {
  const direct = java.nio.ByteBuffer.allocateDirect(javaBytes.length);
  direct.put(javaBytes);
  direct.rewind();
  // ArrayBuffer.from wraps a direct ByteBuffer (NativeScript Android); copy so the JS side owns it.
  return new Uint8Array((ArrayBuffer as unknown as { from(b: java.nio.ByteBuffer): ArrayBuffer }).from(direct)).slice();
}

export function fromNSData(data: NSData): Uint8Array {
  return new Uint8Array(interop.bufferFromData(data)).slice();
}

/**
 * A Uint8Array as a Java byte[]. Base64 is decoded natively; encoding it is one pass in JavaScript.
 * Passing an ArrayBuffer where Java expects a ByteBuffer is not used: on NativeScript Android 9 the
 * buffer it builds can report more bytes than it holds, and the Java exception that follows is left
 * pending where JavaScript cannot catch it, so ART aborts the app.
 */
export function toJavaBytes(bytes: Uint8Array): androidNative.Array<number> {
  if (bytes.length === 0) return Array.create('byte', 0);
  const flags = android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING;
  return android.util.Base64.decode(toBase64url(bytes), flags);
}

/** A Uint8Array as NSData (copied once, natively). */
export function toNSData(bytes: Uint8Array): NSData {
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
  // NativeScript iOS passes an ArrayBuffer as a pointer to its bytes.
  return NSData.dataWithBytesLength(own.buffer as unknown as interop.Pointer, own.byteLength);
}

const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/x-m4a', aac: 'audio/aac', ogg: 'audio/ogg', wav: 'audio/wav',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function mimeForName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MIME[ext] ?? 'application/octet-stream';
}

/** A file extension for a MIME type, for files the app writes to open them. */
export function extensionForMime(mime: string): string {
  for (const [ext, m] of Object.entries(EXT_MIME)) if (m === mime) return ext;
  return 'bin';
}
