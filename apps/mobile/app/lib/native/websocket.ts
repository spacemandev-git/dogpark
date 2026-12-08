/**
 * The WebSocket constructor for the realtime client. NativeScript has no global WebSocket, so this is
 * @valor/nativescript-websockets (OkHttp on Android, SocketRocket on iOS), imported directly so
 * nothing global is patched. It supports text frames and binary frames as ArrayBuffer
 * (`binaryType = 'arraybuffer'`); it does not support `binaryType = 'blob'`.
 *
 * Two parts of its Android bridge are replaced here:
 * - `protocol`: it reports the HTTP protocol of the upgrade response ("http/1.1") instead of the
 *   negotiated WebSocket subprotocol. The SpacetimeDB SDK then decodes frames as v2 (one message
 *   each) while the server speaks v3 and packs several messages into one frame when the client
 *   reads slowly, so every message after the first in a frame was dropped and most subscriptions
 *   never answered. The negotiated value is read from the `Sec-WebSocket-Protocol` header.
 * - `send`: it sizes its Java array by a view's `byteLength` but copies the view's whole underlying
 *   buffer into it, so a Uint8Array that is a window into a larger buffer (which the SDK sends)
 *   overflows the array and aborts the app. Binary frames go straight to OkHttp instead, through the
 *   same Base64 conversion the rest of the app uses for Java byte arrays.
 */

import { WebSocket as NativeWebSocket } from '@valor/nativescript-websockets/websocket';
import { toJavaBytes } from './bytes.ts';

/** The parts of the Android bridge (`bridge.android.js`) this wrapper replaces or calls. */
interface AndroidBridge {
  nativeWs?: okhttp3.WebSocket;
  onOpen(ws: okhttp3.WebSocket, response: okhttp3.Response): void;
  isCorrectThread(): boolean;
  scheduleToThread(action: () => void): void;
  ws: { _websocketOpen(protocol: string): void };
}

class ExactWebSocket extends NativeWebSocket {
  constructor(url: string, protocols?: string | string[]) {
    super(url, protocols);
    const bridge = __ANDROID__ ? this.androidBridge() : undefined;
    if (bridge) {
      bridge.onOpen = (_ws, response) => {
        const open = () => bridge.ws._websocketOpen(response.header('Sec-WebSocket-Protocol') ?? '');
        if (bridge.isCorrectThread()) open();
        else bridge.scheduleToThread(open);
      };
    }
  }

  private androidBridge(): AndroidBridge | undefined {
    return (this as unknown as { nativeBridge?: AndroidBridge }).nativeBridge;
  }

  override send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const socket = __ANDROID__ ? this.androidBridge()?.nativeWs : undefined;
      if (socket && this.readyState === this.OPEN) {
        socket.send(okio.ByteString.of(toJavaBytes(bytes)));
        return;
      }
      super.send(bytes.slice().buffer);
      return;
    }
    super.send(data);
  }
}

export const WebSocketImpl: typeof globalThis.WebSocket = ExactWebSocket as unknown as typeof globalThis.WebSocket;
