/**
 * Work a request starts but does not wait for: telling everyone in a large group about something.
 * A request answers once what it changed is saved; fanning out to thousands of people must not
 * hold it, and a failure there is logged, never the request's.
 */

import type { NotificationInput } from '@dogpark/index';
import type { Deps } from '../context.ts';

/** At or under this many, notifications are written before the request answers, as they always were. */
const INLINE_MAX = 50;
/** Written in batches of this many, so one transaction never grows with the group. */
const BATCH = 500;

const pending = new Set<Promise<void>>();

export function notifyMany(deps: Pick<Deps, 'index' | 'log'>, items: NotificationInput[]): Promise<void> {
  if (items.length === 0) return Promise.resolve();
  if (items.length <= INLINE_MAX) return deps.index.notify(items);
  const work = (async () => {
    for (let i = 0; i < items.length; i += BATCH) {
      try {
        await deps.index.notify(items.slice(i, i + BATCH));
      } catch (error) {
        deps.log.warn('notifications: a batch could not be written', { error: String(error), size: Math.min(BATCH, items.length - i) });
      }
    }
  })();
  pending.add(work);
  void work.finally(() => pending.delete(work));
  return Promise.resolve();
}

/** Resolves once every notification started so far is written. For tests and shutdown. */
export async function backgroundSettled(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}
