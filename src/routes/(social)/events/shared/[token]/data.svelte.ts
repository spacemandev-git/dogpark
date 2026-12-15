// Data for an event's share link: the preview (which anyone holding the link may see), and RSVP as a guest once signed in.
import { isApiError, type EventDetail, type Loadable } from '@dogpark/client';
import type { RsvpStatus, SharedEventPreview } from '@dogpark/shared';
import { act } from '#lib/social/data/act.ts';
import { social, live } from '#lib/social/data/client.ts';
import { handleOf } from '#lib/social/data/groups.svelte.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { eventPath, loginPath } from '#lib/social/paths.ts';
import type { LoadStatus } from '#lib/social/types.ts';

export function sharedEventData(token: string) {
  const state = $state({ preview: null as SharedEventPreview | null, status: 'loading' as LoadStatus, askedAs: '' as '' | 'visitor' | 'person', rsvpBusy: false });
  // Once the event is known, its live detail carries the ticket (a guest's RSVP puts the event in their list).
  let detail: { readonly current: Loadable<EventDetail> } | null = null;

  return {
    /** Asks for the preview once it is known whether someone is signed in, and again when that changes; call from an effect. */
    load() {
      const s = session.state.status;
      // While the API cannot be reached the layout shows that instead, and asks again until it answers.
      if (s === 'unknown' || s === 'unavailable' || (s === 'signedIn' && !session.me?.onboarded)) return;
      const as = s === 'signedIn' ? 'person' : 'visitor';
      if (state.askedAs === as) return;
      state.askedAs = as;
      social.events.sharedPreview(token).then(
        (p) => {
          // Only someone signed in has an RSVP, and so a ticket, to follow.
          detail = p.viewer ? live(social.events.event(p.event.uri)) : null;
          state.preview = p;
          state.status = 'ready';
        },
        (error: unknown) => {
          // A token that names nothing is "this link doesn't work", not a failure to load.
          state.status = isApiError(error, 'NotFound') ? 'ready' : 'error';
        },
      );
    },
    get preview() {
      return state.preview;
    },
    get status(): LoadStatus {
      const s = session.state.status;
      return s === 'unknown' || s === 'unavailable' ? 'loading' : state.status;
    },
    get signedIn() {
      return session.state.status === 'signedIn';
    },
    get viewerName() {
      return session.me?.displayName ?? '';
    },
    get ticketCode() {
      return state.preview ? (detail?.current.data.ticketCode ?? null) : null;
    },
    get memberHref() {
      const e = state.preview?.event;
      return e ? eventPath(handleOf(e.groupDid), e.uri) : undefined;
    },
    get rsvpBusy() {
      return state.rsvpBusy;
    },
    async onrsvp(status: Exclude<RsvpStatus, 'requested'>) {
      state.rsvpBusy = true;
      const done = await act(() => social.events.rsvpShared(token, status));
      state.rsvpBusy = false;
      if (done && state.preview) state.preview = { ...state.preview, viewer: { isGroupMember: state.preview.viewer?.isGroupMember ?? false, rsvp: done.status } };
    },
    onsignin() {
      // The site's sign-in, which comes back to this page.
      location.assign(loginPath(`/events/shared/${encodeURIComponent(token)}`));
    },
  };
}
