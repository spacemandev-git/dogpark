/**
 * The few OkHttp and Okio classes the WebSocket wrapper calls directly (`websocket.ts`). The
 * Android platform typings do not cover third-party libraries.
 */

declare namespace okio {
  class ByteString {
    static of(bytes: androidNative.Array<number>): ByteString;
  }
}

declare namespace okhttp3 {
  interface WebSocket {
    send(bytes: okio.ByteString): boolean;
  }
  interface Response {
    header(name: string): string | null;
  }
}
