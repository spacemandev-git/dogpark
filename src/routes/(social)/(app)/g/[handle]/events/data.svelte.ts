// Data for a group event and its pages: detail, edit, manage and check-in. Each page builds its data
// once per event (inside `{#key}`), so everything here reads the live stores through getters.
import type { EventDetail, RsvpView, SocialClient } from '@dogpark/client';
import { NSID, recordUri, type EventInput, type EventNotifySettings, type RsvpStatus } from '@dogpark/shared';
import type { TicketRow } from '@dogpark/index';
import { act } from '#lib/social/data/act.ts';
import { eventRow, userRow } from '#lib/social/data/adapt.ts';
import { live } from '#lib/social/data/client.ts';
import { clientFor, remoteGroups } from '#lib/social/data/remote.svelte.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { uploadImage } from '#lib/social/data/images.ts';
import { notifySettingsOf, saveNotifySettings } from '#lib/social/data/notify.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import { fromLocalInput } from '#lib/social/format.ts';
import type { ScanResult } from '#lib/social/scan.ts';
import type { EventDraft } from '#lib/social/screens/drafts.ts';
import type { AttendeeView, GroupView, LoadStatus } from '#lib/social/types.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';

/** Events are written by the group, into its events space, so the URI follows from the record key. */
export const eventUri = (groupDid: string, rkey: string) => recordUri({ authority: groupDid, type: NSID.eventsSpace, skey: 'self', repo: groupDid, collection: NSID.event, rkey });

const attendeeOf = (r: RsvpView): AttendeeView => ({ user: userRow(r.attendee), status: r.status, isGuest: r.isGuest, checkedInAt: r.checkedInAt });

/** One live event, shared by the data builders below. */
function liveEvent(uri: string, social: SocialClient) {
  const detail = live(social.events.event(uri));
  return {
    get detail(): EventDetail {
      return detail.current.data;
    },
    get status(): LoadStatus {
      return detail.current.status;
    },
    get row() {
      const e = detail.current.data.event;
      return e ? eventRow(e) : null;
    },
    get attendees() {
      return detail.current.data.rsvps.map(attendeeOf);
    },
  };
}

export function eventData(did: string, getView: () => GroupView, rkey: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const uri = eventUri(did, rkey);
  const ev = liveEvent(uri, social);
  const state = $state({ rsvpBusy: false, shareUrl: null as string | null });
  // Plain, not state: it is set while the page renders.
  let shareAsked = false;

  function share(): string | null {
    // The link is fetched once, the first time a member looks at a shareable event.
    const e = ev.detail.event;
    if (!shareAsked && e?.shareable && !e.cancelled && getView().status === 'member') {
      shareAsked = true;
      social.events.shareLink(uri).then(
        (url) => (state.shareUrl = url),
        () => {
          // Without a link the share box simply does not show.
        },
      );
    }
    return state.shareUrl;
  }

  return {
    get event() {
      return ev.row;
    },
    get status() {
      return ev.status;
    },
    get group() {
      return getView().group;
    },
    get viewer() {
      return session.viewer!;
    },
    get rsvp(): RsvpStatus | null {
      return ev.detail.myRsvp;
    },
    get ticket(): TicketRow | null {
      const code = ev.detail.ticketCode;
      const me = session.me?.did ?? '';
      return code ? { id: `${uri}#${me}`, eventUri: uri, attendeeDid: me, code, issuedAt: 0 } : null;
    },
    get attendees() {
      return ev.attendees;
    },
    get isEventAdmin() {
      // Running an event elsewhere is done in its group's own app.
      return ev.detail.isAdmin && !remoteGroups.byDid(did);
    },
    get shareUrl() {
      return share();
    },
    get rsvpBusy() {
      return state.rsvpBusy;
    },
    get now() {
      return clock.now;
    },
    get notify() {
      return notifySettingsOf('event', uri, social);
    },
    onnotifychange: (change: Partial<EventNotifySettings>) => saveNotifySettings('event', uri, change, social),
    async onrsvp(status: Exclude<RsvpStatus, 'requested'>) {
      state.rsvpBusy = true;
      const done = await act(() => social.events.rsvp(uri, status));
      state.rsvpBusy = false;
      if (done?.status === 'requested') toasts.show('Request sent. A host will let you know.', 'success');
    },
    oncopyshare() {
      const url = state.shareUrl;
      if (!url) return;
      navigator.clipboard.writeText(url).then(
        () => toasts.show('Link copied.', 'success'),
        () => toasts.show('Copying was blocked. Select the link and copy it yourself.', 'danger'),
      );
    },
    onretry: retry,
  };
}

export function eventAdminData(did: string, getView: () => GroupView, rkey: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const uri = eventUri(did, rkey);
  const ev = liveEvent(uri, social);
  return {
    get event() {
      return ev.row;
    },
    get status() {
      return ev.status;
    },
    get group() {
      return getView().group;
    },
    get attendees() {
      return ev.attendees;
    },
    get isEventAdmin() {
      // Running an event elsewhere is done in its group's own app.
      return ev.detail.isAdmin && !remoteGroups.byDid(did);
    },
    ondecide(attendeeDid: string, accept: boolean) {
      void act(() => social.events.decide(uri, attendeeDid, accept), accept ? 'Accepted.' : 'Declined.');
    },
    onundocheckin(attendeeDid: string) {
      void act(() => social.events.undoCheckIn(uri, attendeeDid), 'Check-in undone.');
    },
    onremoveguest(attendeeDid: string) {
      void act(() => social.events.removeGuest(uri, attendeeDid), 'Guest removed. The share link has changed.');
    },
  };
}

export function checkInData(did: string, getView: () => GroupView, rkey: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const uri = eventUri(did, rkey);
  const ev = liveEvent(uri, social);
  const state = $state({ result: null as ScanResult | null, checking: false });
  return {
    get event() {
      return ev.row;
    },
    get status() {
      return ev.status;
    },
    get group() {
      return getView().group;
    },
    get isEventAdmin() {
      // Running an event elsewhere is done in its group's own app.
      return ev.detail.isAdmin && !remoteGroups.byDid(did);
    },
    get checkedIn() {
      return ev.detail.counts.checkedIn;
    },
    get going() {
      return ev.detail.counts.going;
    },
    get result() {
      return state.result;
    },
    get checking() {
      return state.checking;
    },
    async oncode(code: string) {
      if (state.checking) return;
      state.checking = true;
      try {
        // Naming this event makes the API refuse a ticket for any other, rather than check it in there.
        const r = await social.events.checkIn(code, uri);
        const a = r.attendee;
        if (r.alreadyCheckedInAt) state.result = { kind: 'already', name: a.displayName, did: a.did, avatarUrl: a.avatarUrl, firstAt: r.alreadyCheckedInAt };
        else state.result = { kind: 'checkedIn', name: a.displayName, did: a.did, avatarUrl: a.avatarUrl, at: r.checkedInAt };
      } catch (error) {
        state.result = { kind: 'invalid', message: messageOf(error) };
      } finally {
        state.checking = false;
      }
    },
    onnext() {
      state.result = null;
    },
  };
}

/** Turns the editor's form into an API request, uploading a new banner first. */
export async function eventInput(draft: EventDraft): Promise<EventInput> {
  const startsAt = fromLocalInput(draft.startsLocal, draft.timezone);
  if (Number.isNaN(startsAt)) throw new Error('Choose when the event starts.');
  const endsAt = draft.endsLocal ? fromLocalInput(draft.endsLocal, draft.timezone) : NaN;
  if (draft.endsLocal && !(endsAt > startsAt)) throw new Error('The event has to end after it starts.');
  const input: EventInput = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    startsAt: new Date(startsAt).toISOString(),
    endsAt: Number.isNaN(endsAt) ? null : new Date(endsAt).toISOString(),
    timezone: draft.timezone,
    location: draft.location,
    showAttendees: draft.showAttendees,
    shareable: draft.shareable,
    requiresApproval: draft.requiresApproval,
    capacity: draft.capacity,
  };
  if (draft.banner) input.bannerMediaId = await uploadImage(draft.banner, { kind: 'group', id: draft.groupDid });
  return input;
}

/** Saving state for the event editor (new and edit). */
export function eventEditor(save: (draft: EventDraft) => Promise<void>) {
  const state = $state({ saving: false, error: null as string | null });
  return {
    get saving() {
      return state.saving;
    },
    get error() {
      return state.error;
    },
    async onsave(draft: EventDraft) {
      state.saving = true;
      state.error = null;
      try {
        await save(draft);
      } catch (error) {
        state.error = messageOf(error);
      } finally {
        state.saving = false;
      }
    },
  };
}
