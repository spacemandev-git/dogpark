/**
 * How the notification settings screens read and word settings: which chat choice is on, the
 * lengths a chat can be muted for, and the reminder choices. Pure, so it is tested under Bun.
 */

import type { ChatNotifySettings, RemindBefore } from '@dogpark/shared';

const HOUR = 60 * 60_000;

/** The lengths a chat can be muted for, as the menu lists them. */
export const MUTE_CHOICES: readonly { label: string; mute: number | 'forever' }[] = [
  { label: '1 hour', mute: HOUR },
  { label: '8 hours', mute: 8 * HOUR },
  { label: '1 day', mute: 24 * HOUR },
  { label: '1 week', mute: 7 * 24 * HOUR },
  { label: 'Until I turn it back on', mute: 'forever' },
];

/** The reminder choices, in minutes before the event starts. */
export const REMIND_LABELS: readonly { value: RemindBefore; label: string }[] = [
  { value: 0, label: 'None' },
  { value: 15, label: '15 min' },
  { value: 60, label: '1 hour' },
  { value: 180, label: '3 hours' },
  { value: 1440, label: '1 day' },
];

/**
 * Which of a chat's choices is on. `muted` is the chat member's own flag; once the server reports
 * the effective mute there, a mute that ends at `mutedUntil` reads as `timed` all the same.
 */
export type ChatChoice = { kind: 'all' } | { kind: 'badge' } | { kind: 'timed'; until: number } | { kind: 'forever' };

export function chatChoice(muted: boolean, settings: ChatNotifySettings, now = Date.now()): ChatChoice {
  if (settings.mutedUntil > now) return { kind: 'timed', until: settings.mutedUntil };
  if (muted) return { kind: 'forever' };
  return settings.push ? { kind: 'all' } : { kind: 'badge' };
}

/** Whether two settings objects of the same scope hold the same values. */
export function sameSettings(a: object, b: object): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const k of keys) if (x[k] !== y[k]) return false;
  return true;
}
