/**
 * Who is signed in, for the screens and for the gate in the social layout. Signing in is the site's
 * own (`/login?returnTo=<path>`): a visitor whose session has ended is sent there. People who have
 * not finished onboarding go to /onboarding and come back afterwards to the page they asked for.
 * A member whose account cannot use groups yet (see `blockedReason`) stays where they are and the
 * layout shows why instead of the page; so does anyone while the social API cannot be reached.
 */

import type { BlockedReason, SessionState } from '@dogpark/client';
import type { MeResponse } from '@dogpark/shared';
import { viewerOf } from './adapt.ts';
import { social, live } from './client.ts';
import { isPublicSocialPath, loginPath } from '../paths.ts';
import type { Viewer } from '../types.ts';

const state = live(social.session.session);
const RETURN_KEY = 'dogpark.returnTo';

export type { BlockedReason };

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
  get blocked(): BlockedReason | null {
    return blockedReason(state.current);
  },
  /** What failed, while the social API cannot be reached (see `SessionState`); null otherwise. */
  get unavailable(): string | null {
    const s = state.current;
    return s.status === 'unavailable' ? s.message : null;
  },
};

/**
 * Why a signed-in member cannot use the social space, as the API says it (`SocialConsentNeeded`,
 * `SocialUnsupported`): `consent` means their sign-in has not granted the group permissions yet,
 * `unsupported` that their account's server refused them. Null when nothing blocks them.
 */
export function blockedReason(s: SessionState): BlockedReason | null {
  return s.status === 'blocked' ? s.reason : null;
}

/** Remembers a page to open once onboarding finishes. */
export function rememberReturn(path: string): void {
  try {
    sessionStorage.setItem(RETURN_KEY, path);
  } catch {
    // Without storage the person lands on Home instead.
  }
}

let leaving = false;

/**
 * Signing out: from here the page is on its way out, so the gate must not send it to sign-in when
 * the session it watches turns signed out. `leaveFor` then loads the page to go to; if signing out
 * fails, `stayAfterAll` lets the gate work again.
 */
export function holdGate(): void {
  leaving = true;
}
export function stayAfterAll(): void {
  leaving = false;
}
export function leaveFor(to: string): void {
  leaving = true;
  location.assign(to);
}

/** Whether the page is on its way out (`leaveFor`), so nothing should move it meanwhile. */
export const isLeaving = () => leaving;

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

/**
 * Where the gate sends someone who is on `path` (with its query), or null to stay. Pure, so it is
 * tested directly. /onboarding stays open after onboarding: its encrypted-chat step comes after,
 * and the page itself moves on once the profile step is done.
 */
export function gateRedirect(s: SessionState, path: string, search = ''): string | null {
  if (path.startsWith('/dev/')) return null;
  // Unavailable says nothing about who is signed in, so nobody is moved until it is known.
  if (s.status === 'unknown' || s.status === 'unavailable' || blockedReason(s)) return null;
  if (s.status === 'signedOut') return isPublicSocialPath(path) ? null : loginPath(`${path}${search}`);
  if (s.status === 'signedIn' && !s.me.onboarded) return path === '/onboarding' ? null : '/onboarding';
  return null;
}
