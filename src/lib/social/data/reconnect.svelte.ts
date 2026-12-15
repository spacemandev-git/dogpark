/**
 * Tries the social API again while it cannot be reached (the session is `unavailable`): on its
 * own after a few seconds, waiting longer each time (`retryDelay`), at once when the browser says the
 * network is back, and whenever the person presses "Try again". Each try is `startClient`'s
 * `social.init()`, which moves the session on (signed in, signed out, blocked) once the API answers.
 */

import { social } from './client.ts';
import { retryDelay } from './retry.ts';

export function reconnector() {
  const state = $state({ trying: false, nextAt: 0, now: Date.now() });
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  function schedule() {
    clearTimeout(timer);
    const wait = retryDelay(attempt++);
    // Written, never read here: `start` runs inside an effect, which must not come to depend on the clock.
    const now = Date.now();
    state.now = now;
    state.nextAt = now + wait;
    timer = setTimeout(() => void tryNow(), wait);
  }

  async function tryNow() {
    if (!running || state.trying) return;
    clearTimeout(timer);
    state.nextAt = 0;
    state.trying = true;
    try {
      await social.init();
    } finally {
      state.trying = false;
      // Still unavailable if this is still running: `stop` is called as soon as the session moves on.
      if (running) schedule();
    }
  }

  return {
    /**
     * Starts trying; the returned function stops (call it when the session is no longer
     * unavailable). Reads no state, so an effect that calls it does not run again on every tick.
     */
    start(): () => void {
      running = true;
      attempt = 0;
      schedule();
      const tick = setInterval(() => (state.now = Date.now()), 1_000);
      const online = () => void tryNow();
      addEventListener('online', online);
      return () => {
        running = false;
        clearTimeout(timer);
        clearInterval(tick);
        removeEventListener('online', online);
        state.nextAt = 0;
      };
    },
    get trying() {
      return state.trying;
    },
    /** Whole seconds until the next automatic try, or null when none is waiting. */
    get retryIn(): number | null {
      if (state.trying || !state.nextAt) return null;
      return Math.max(1, Math.ceil((state.nextAt - state.now) / 1_000));
    },
    retry: () => void tryNow(),
  };
}
