/**
 * Event reminders: once a minute, an `eventReminder` notification to each signed-in person going
 * to or interested in an event whose reminder time (its start less their event setting's
 * `remindBefore`) has come since the last sweep.
 *
 * The sweep remembers only a watermark in memory, starting when the API boots, so a reminder that
 * fell due while the API was down is not sent late. That is deliberate: a reminder after the
 * event has started is noise, and one process means no other copy could have sent it.
 */

import { readNotifySettings } from '@dogpark/shared';
import type { NotificationInput } from '@dogpark/stdb';
import type { Deps } from '../context.ts';
import { excerpt } from '../domain/content.ts';

export interface Reminders {
  start(): void;
  stop(): void;
  /** One sweep at `now()`. Exposed so tests drive it with their own clock. */
  tick(): Promise<void>;
}

const MINUTE_MS = 60_000;
/** The longest `remindBefore` there is (a day), so the sweep looks no further ahead. */
const LOOKAHEAD_MS = 1440 * MINUTE_MS;

function lead(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? '1 day' : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour' : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

export function createReminders(deps: Pick<Deps, 'index' | 'log' | 'now'>, options: { intervalMs?: number } = {}): Reminders {
  const { index, log, now } = deps;
  const intervalMs = options.intervalMs ?? MINUTE_MS;
  let watermark = now();
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<void> | undefined;

  async function sweep(): Promise<void> {
    const until = now();
    if (until <= watermark) return;
    const from = watermark;
    const items: NotificationInput[] = [];
    for (const group of index.allGroups()) {
      for (const event of index.listEvents(group.did)) {
        if (event.cancelled || event.startsAt <= from || event.startsAt - LOOKAHEAD_MS > until) continue;
        for (const rsvp of index.listRsvps(event.uri)) {
          if (rsvp.status !== 'going' && rsvp.status !== 'interested') continue;
          if (!index.getUser(rsvp.attendeeDid)) continue;
          const { remindBefore } = readNotifySettings('event', index.getNotifySetting(rsvp.attendeeDid, 'event', event.uri)?.settings);
          if (remindBefore === 0) continue;
          const due = event.startsAt - remindBefore * MINUTE_MS;
          if (due <= from || due > until) continue;
          items.push({
            recipientDid: rsvp.attendeeDid,
            kind: 'eventReminder',
            // Nobody did this; the module drops a notification only when its recipient is its actor.
            actorDid: '',
            groupDid: event.groupDid,
            subjectUri: event.uri,
            preview: `${excerpt(event.name, 100)} starts in ${lead(remindBefore)}`,
            createdAt: until,
          });
        }
      }
    }
    // Moved on before the write: a failed write loses those reminders rather than repeating them
    // to everyone else on the next sweep.
    watermark = until;
    await index.notify(items);
  }

  const tick = (): Promise<void> => {
    // Never two sweeps at once, or both would read the same watermark.
    sweeping ??= sweep().finally(() => {
      sweeping = undefined;
    });
    return sweeping;
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        tick().catch((error: unknown) => log.error('reminders: sweep failed', { error: String(error) }));
      }, intervalMs);
      (timer as { unref?: () => void }).unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    tick,
  };
}
