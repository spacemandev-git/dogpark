/**
 * How a device opens a decrypted chat file. The sender chooses the type, so the device decides
 * from a fixed list, never from what the payload claims.
 */

import { describe, expect, test } from 'bun:test';
import { chatFileOpening, validateChatPayload } from './payload.ts';

const key = Buffer.alloc(32).toString('base64url');
const nonce = Buffer.alloc(24).toString('base64url');
const file = (kind: string, mime: string) =>
  validateChatPayload({ v: 1, text: '', media: [{ id: 'x', kind, mime, size: 10, key, nonce, name: 'photo.jpg' }] }).media![0]!;

describe('opening a chat file', () => {
  test('pictures and video open in a tab as what they are', () => {
    expect(chatFileOpening(file('image', 'image/jpeg'))).toEqual({ tab: true, type: 'image/jpeg' });
    expect(chatFileOpening(file('image', 'IMAGE/PNG'))).toEqual({ tab: true, type: 'image/png' });
    expect(chatFileOpening(file('video', 'video/mp4'))).toEqual({ tab: true, type: 'video/mp4' });
  });

  test('a "photo" that is a page, an SVG or anything else is saved as bytes, not opened', () => {
    for (const mime of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'application/pdf', 'text/xml']) {
      expect(chatFileOpening(file('image', mime))).toEqual({ tab: false, type: 'application/octet-stream' });
    }
    // The kind and the type must agree: a video type on an "image" is not opened either.
    expect(chatFileOpening(file('image', 'video/mp4')).tab).toBe(false);
    expect(chatFileOpening(file('file', 'image/png'))).toEqual({ tab: false, type: 'application/octet-stream' });
  });

  test('older messages with any type still decrypt, and their files can still be saved', () => {
    const old = file('image', 'text/html');
    expect(old.mime).toBe('text/html');
    expect(chatFileOpening(old).type).toBe('application/octet-stream');
  });
});
