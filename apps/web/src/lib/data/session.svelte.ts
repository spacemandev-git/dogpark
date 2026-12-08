/**
 * Who is signed in, for the screens and for the gate in the root layout: signed-out visitors go to
 * /welcome, people who have not finished onboarding go to /onboarding. Also carries the sign-in
 * error the API reports by redirecting to `/?authError=<message>`, and where to go after signing in.
 */

import type { SessionState } from '@dogpark/client-core';
import type { MeResponse } from '@dogpark/shared';
import { viewerOf } from './adapt.ts';
import { dp, live } from './client.ts';
import type { Viewer } from '../types.ts';

const state = live(dp.session.session);
const RETURN_KEY = 'dogpark.returnTo';

let authError = $state<string | null>(null);

export const session = {
  get state(): SessionState {
    return state.current;
  },
  get me(): MeResponse | null {
    const s = state.current;
    return s.status === 'signedIn' ? s.me : null;
  },
  get viewer(): Viewer | null {
    const me = this.me;
    return me ? viewerOf(me) : null;
  },
  /** Why the last sign-in failed, for the person; null once read or dismissed. */
  get authError(): string | null {
    if (authError) return authError;
    const s = state.current;
    return s.status === 'signedOut' ? s.error : null;
  },
  set authError(message: string | null) {
    authError = message;
  },
};

/** Remembers a page to open once sign-in finishes, such as a shared event's link. */
export function rememberReturn(path: string): void {
  try {
    sessionStorage.setItem(RETURN_KEY, path);
  } catch {
    // Without storage the person lands on Home instead.
  }
}

/** The page remembered by `rememberReturn`, once. Only same-site paths are honoured. */
export function takeReturn(): string | null {
  try {
    const path = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return path && path.startsWith('/') && !path.startsWith('//') ? path : null;
  } catch {
    return null;
  }
}

/** Paths anyone may open without being signed in. */
export function isPublicPath(path: string): boolean {
  return path === '/welcome' || path.startsWith('/e/') || path.startsWith('/events/shared/') || path.startsWith('/dev/');
}

/**
 * Where the gate sends someone who is on `path`, or null to stay. Pure, so it is tested directly.
 * /onboarding stays open after onboarding: its encrypted-chat step comes after, and the page itself
 * moves on once the profile step is done.
 */
export function gateRedirect(s: SessionState, path: string): string | null {
  if (path.startsWith('/dev/')) return null;
  if (s.status === 'unknown') return null;
  if (s.status === 'signedOut') return isPublicPath(path) ? null : '/welcome';
  if (!s.me.onboarded) return path === '/onboarding' ? null : '/onboarding';
  return path === '/welcome' ? '/' : null;
}
