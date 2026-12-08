/** Clears a composer's draft once its send succeeded, and keeps it when sending failed. */
import type { SendResult } from './types.ts';

export function afterSend(result: SendResult, clear: () => void): void {
  void Promise.resolve(result).then((ok) => {
    if (ok !== false) clear();
  });
}
