/**
 * A group's home on another deployment, seen through this app at `/remote/<home host>`. Its rows
 * carry paths of that home (`/media/<id>`, `/avatars/<id>`, `/api/embed/image?…`), which on this
 * origin would name this app's own files; they are rebased here, once, for every answer and every
 * live row, so no screen has to know where a row came from.
 */

import type { RealtimeClient } from '@dogpark/index';
import type { ConnectRealtime } from './session.ts';

// A whole string and nothing more, so words in a post that merely mention a path stay as written.
const HOME_PATH = /^\/(?:media\/[^/?#\s]+(?:\/thumb)?|avatars\/[^/?#\s]+(?:\?v=[^&#\s]*)?|api\/embed\/image\?url=[^#\s]+)$/;

/** `value` with every home path in it put under `prefix` (`/remote/<home host>`). */
export function rebasePaths<T>(value: T, prefix: string): T {
  return rebase(value, prefix) as T;
}

function rebase(value: unknown, prefix: string): unknown {
  if (typeof value === 'string') return HOME_PATH.test(value) ? `${prefix}${value}` : value;
  if (Array.isArray(value)) return value.map((v) => rebase(v, prefix));
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, rebase(v, prefix)]));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = rebase(v, prefix);
    return out;
  }
  return value;
}

/** `connect`, with every row its connection delivers rebased under `prefix`. */
export function rebasedRealtime(connect: ConnectRealtime, prefix: string): ConnectRealtime {
  return async (options) => {
    const client = await connect(options);
    const wrapped: RealtimeClient = {
      status: () => client.status(),
      onStatus: (listener) => client.onStatus(listener),
      subscribe: (view, args, onRows, onError) => client.subscribe(view, args, (rows) => onRows(rebasePaths(rows, prefix)), onError),
      subscribeUsers: (dids, onRows) => client.subscribeUsers(dids, (rows) => onRows(rebasePaths(rows, prefix))),
      call: (reducer, args) => client.call(reducer, args),
      close: () => client.close(),
    };
    return wrapped;
  };
}
