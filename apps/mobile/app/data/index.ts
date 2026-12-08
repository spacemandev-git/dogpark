/**
 * THE SEAM FOR DATA. Every screen gets its data from `data` and performs actions through `actions`,
 * both wired in `nav/routes.ts`. Both are built on `@dogpark/client-core` (`data/live`); the
 * fixtures in this folder are for tests only.
 */

import { liveSource, retryLive } from './live/source.ts';
import { liveActions } from './live/actions.ts';
import { dp } from './live/client.ts';
import type { Actions, DataSource } from './types.ts';

export const data: DataSource = liveSource;

export const actions: Actions = liveActions;

/** Called by "Try again" on an error screen: every open screen resubscribes, and `me` is reloaded. */
export function retry(): void {
  retryLive();
  if (dp.session.current.status === 'signedIn') void dp.session.refreshMe().catch(() => undefined);
}
