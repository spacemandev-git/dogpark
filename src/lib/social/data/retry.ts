/**
 * Trying again: the button on a list whose live subscription failed, and the wait between the
 * automatic tries while the social API cannot be reached.
 */

/** The first automatic try waits this long; each one after waits twice as long, up to `RETRY_MAX_DELAY_MS`. */
export const RETRY_FIRST_DELAY_MS = 5_000;
export const RETRY_MAX_DELAY_MS = 60_000;

/**
 * The wait before automatic try number `attempt` (from 0), give or take a tenth, so that many open
 * tabs do not all ask at the same moment when the server comes back.
 */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(RETRY_FIRST_DELAY_MS * 2 ** Math.max(0, attempt), RETRY_MAX_DELAY_MS);
  return Math.round(base * (0.9 + 0.2 * random()));
}

/**
 * "Try again" for a list whose live subscription failed. The realtime hub already resubscribes when
 * the connection comes back; when the person asks, reloading the page starts everything afresh.
 */
export function retry(): void {
  location.reload();
}
