/**
 * Events: lists, one event with its RSVPs, my RSVP and ticket, and every event action, including
 * the share-link preview for people outside the group and check-in by scanned QR code.
 */

import { derived, readable, type Readable } from 'svelte/store';
import {
  LIMITS,
  RSVP_STATUSES,
  type CheckInResult,
  type EventInput,
  type EventLocation,
  type RsvpResponse,
  type RsvpStatus,
  type SharedEventPreview,
} from '@dogpark/shared';
import type { EventRow, RsvpRow } from '@dogpark/index';
import { groupView, type GroupDetail, type GroupView, type Groups } from './groups.ts';
import { combine, ready, switchOn, type Loadable, type RealtimeHub } from './live.ts';
import { parseLocation, parseStringArray } from './parse.ts';
import { personFrom, type People, type Person } from './people.ts';
import { invalid, type Session } from './session.ts';

export interface EventView {
  uri: string;
  groupDid: string;
  /** Null when the group is not one of mine (an event I joined as a guest) or has not loaded. */
  group: GroupView | null;
  name: string;
  description: string;
  bannerUrl: string;
  startsAt: number;
  /** 0 when the event has no end time. */
  endsAt: number;
  timezone: string;
  location: EventLocation | null;
  showAttendees: boolean;
  shareable: boolean;
  requiresApproval: boolean;
  /** 0 for no limit. */
  capacity: number;
  hosts: string[];
  createdBy: string;
  goingCount: number;
  cancelled: boolean;
  /** True when the event has a capacity and it is reached. */
  full: boolean;
}

export interface RsvpView {
  attendee: Person;
  status: RsvpStatus;
  isGuest: boolean;
  /** 0 until checked in. */
  checkedInAt: number;
  checkedInBy: string;
  updatedAt: number;
}

export interface EventDetail {
  event: EventView | null;
  /** What the viewer may see: everyone for event admins, `going` and `interested` otherwise (if shown), always their own. */
  rsvps: RsvpView[];
  counts: { going: number; interested: number; requested: number; checkedIn: number };
  myRsvp: RsvpStatus | null;
  /** The text to show as my QR code, once I am going. */
  ticketCode: string | null;
  /** Hosts and holders of `manageEvents`: may edit, cancel, decide requests and check people in. */
  isAdmin: boolean;
}

export function eventView(row: EventRow, group: GroupView | null): EventView {
  return {
    uri: row.uri,
    groupDid: row.groupDid,
    group,
    name: row.name,
    description: row.description,
    bannerUrl: row.bannerUrl,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    timezone: row.timezone || 'UTC',
    location: parseLocation(row.location),
    showAttendees: row.showAttendees,
    shareable: row.shareable,
    requiresApproval: row.requiresApproval,
    capacity: row.capacity,
    hosts: parseStringArray(row.hosts),
    createdBy: row.createdBy,
    goingCount: row.goingCount,
    cancelled: row.cancelled,
    full: row.capacity > 0 && row.goingCount >= row.capacity,
  };
}

function rsvpStatus(value: string): RsvpStatus | null {
  return (RSVP_STATUSES as readonly string[]).includes(value) ? (value as RsvpStatus) : null;
}

const STATUS_ORDER: Record<RsvpStatus, number> = { going: 0, requested: 1, interested: 2, declined: 3 };

/** Checks an event's fields before sending. Times are ISO 8601 instants. */
export function checkEventInput(input: Partial<EventInput>, creating: boolean): void {
  if (creating || input.name !== undefined) {
    const name = (input.name ?? '').trim();
    if (!name) throw invalid('Give the event a name.');
    if (name.length > LIMITS.eventNameMax) throw invalid(`Event names can be at most ${LIMITS.eventNameMax} characters.`);
  }
  if ((input.description ?? '').length > LIMITS.eventDescriptionMax) throw invalid(`Descriptions can be at most ${LIMITS.eventDescriptionMax} characters.`);
  const start = input.startsAt !== undefined ? Date.parse(input.startsAt) : NaN;
  if ((creating || input.startsAt !== undefined) && Number.isNaN(start)) throw invalid('Choose when the event starts.');
  if (input.endsAt) {
    const end = Date.parse(input.endsAt);
    if (Number.isNaN(end)) throw invalid('That end time is not a valid date.');
    if (!Number.isNaN(start) && end <= start) throw invalid('The event has to end after it starts.');
  }
  if (input.capacity !== undefined && input.capacity !== null && (!Number.isInteger(input.capacity) || input.capacity < 1)) {
    throw invalid('Capacity has to be a whole number of people, or empty for no limit.');
  }
  if (creating && !input.timezone) throw invalid('Choose the time zone the event is in.');
}

export class Events {
  private readonly events: Readable<Loadable<EventRow[]>>;
  /** My RSVP to each event I answered, by event URI, for lists that show it next to each event. */
  readonly myRsvps: Readable<Loadable<ReadonlyMap<string, RsvpStatus>>>;

  constructor(
    private readonly hub: RealtimeHub,
    private readonly session: Session,
    private readonly people: People,
    private readonly groups: Groups,
  ) {
    this.events = hub.view('my_events', []);
    this.myRsvps = derived(hub.view('my_rsvps', []), (s) => {
      const map = new Map<string, RsvpStatus>();
      for (const r of s.data) {
        const status = rsvpStatus(r.status);
        if (status) map.set(r.eventUri, status);
      }
      return { status: s.status, error: s.error, data: map };
    });
  }

  /** Events of my groups (or one group) and events I RSVP'd to as a guest: upcoming soonest first, past newest first. */
  list(groupDid?: string): Readable<Loadable<{ upcoming: EventView[]; past: EventView[] }>> {
    return combine([this.events, this.hub.view('my_groups', [])] as const, ([events, groups]) => {
      const byDid = new Map(groups.map((g) => [g.did, groupView(g)]));
      const now = Date.now();
      const views = events.filter((e) => !groupDid || e.groupDid === groupDid).map((e) => eventView(e, byDid.get(e.groupDid) ?? null));
      const ended = (e: EventView) => (e.endsAt || e.startsAt + 6 * 3600_000) < now;
      return {
        upcoming: views.filter((e) => !ended(e)).sort((a, b) => a.startsAt - b.startsAt || a.uri.localeCompare(b.uri)),
        past: views.filter(ended).sort((a, b) => b.startsAt - a.startsAt || a.uri.localeCompare(b.uri)),
      };
    });
  }

  /** One event with its RSVPs, my RSVP and my ticket. */
  event(uri: string): Readable<Loadable<EventDetail>> {
    const base = combine(
      [this.events, this.hub.view('event_rsvps', [uri]), this.hub.view('my_rsvps', []), this.hub.view('my_tickets', [])] as const,
      ([events, rsvps, mine, tickets]) => ({ row: events.find((e) => e.uri === uri) ?? null, rsvps, mine: mine.find((r) => r.eventUri === uri) ?? null, tickets }),
    );
    // The group (for the viewer's powers) is known only once the event row is.
    const groupDid = derived(base, (s) => s.data.row?.groupDid ?? '');
    const distinctGroupDid = distinct(groupDid);
    const group = switchOn(
      distinctGroupDid,
      (did): Readable<Loadable<GroupDetail | null>> => (did ? this.groups.group(did) : readable(ready(null))),
      null,
    );
    const raw = derived([base, group, this.session.me], ([b, g, me]) => ({ b, g, me: me?.did ?? null }));
    return this.people.attach(
      raw,
      ({ b }) => b.data.rsvps.map((r) => r.attendeeDid),
      ({ b, g, me }, users) => {
        const row = b.data.row;
        const detail = g.data;
        const event = row ? eventView(row, detail?.group ?? null) : null;
        const isAdmin = !!event && !!me && (event.hosts.includes(me) || !!detail?.viewer.can.manageEvents);
        const rsvps = b.data.rsvps
          .filter((r: RsvpRow) => r.eventUri === uri)
          .map((r): RsvpView | null => {
            const status = rsvpStatus(r.status);
            if (!status) return null;
            return { attendee: personFrom(r.attendeeDid, users.get(r.attendeeDid)), status, isGuest: r.isGuest, checkedInAt: r.checkedInAt, checkedInBy: r.checkedInBy, updatedAt: r.updatedAt };
          })
          .filter((r): r is RsvpView => r !== null)
          .sort((x, y) => STATUS_ORDER[x.status] - STATUS_ORDER[y.status] || x.attendee.displayName.localeCompare(y.attendee.displayName));
        const counts = { going: 0, interested: 0, requested: 0, checkedIn: 0 };
        for (const r of rsvps) {
          if (r.status === 'going') counts.going++;
          if (r.status === 'interested') counts.interested++;
          if (r.status === 'requested') counts.requested++;
          if (r.checkedInAt) counts.checkedIn++;
        }
        // The index's count covers attendees this viewer may not see.
        if (event) counts.going = Math.max(counts.going, event.goingCount);
        const ticket = b.data.tickets.find((t) => t.eventUri === uri);
        const status = b.status === 'error' || g.status === 'error' ? 'error' : b.status === 'loading' ? 'loading' : 'ready';
        return {
          status,
          error: b.error ?? g.error,
          data: { event, rsvps, counts, myRsvp: b.data.mine ? rsvpStatus(b.data.mine.status) : null, ticketCode: ticket?.code ?? null, isAdmin },
        };
      },
    );
  }

  async create(groupDid: string, input: EventInput): Promise<string> {
    checkEventInput(input, true);
    return (await this.session.api.call('POST /api/events', { body: { ...input, name: input.name.trim(), groupDid } })).uri;
  }

  async edit(uri: string, input: Partial<EventInput>): Promise<void> {
    checkEventInput(input, false);
    await this.session.api.call('PATCH /api/events', { body: { ...input, uri } });
  }

  /** Cancels the event; attendees keep seeing it, marked cancelled. */
  async cancel(uri: string): Promise<void> {
    await this.session.api.call('DELETE /api/events', { query: { uri } });
  }

  /** RSVPs as a member (or a guest who already RSVP'd). */
  rsvp(eventUri: string, status: Exclude<RsvpStatus, 'requested'>): Promise<RsvpResponse> {
    return this.session.api.call('POST /api/events/rsvp', { body: { eventUri, status } });
  }

  /** RSVPs through a share link, as someone outside the group. */
  rsvpShared(shareToken: string, status: Exclude<RsvpStatus, 'requested'>): Promise<RsvpResponse> {
    return this.session.api.call('POST /api/events/rsvp', { body: { shareToken, status } });
  }

  async decide(eventUri: string, attendeeDid: string, accept: boolean): Promise<void> {
    await this.session.api.call('POST /api/events/rsvp/decide', { body: { eventUri, attendeeDid, accept } });
  }

  /** Takes a guest off the list; the share link changes, so they cannot come back by it. */
  async removeGuest(eventUri: string, attendeeDid: string): Promise<void> {
    await this.session.api.call('POST /api/events/rsvp/remove', { body: { eventUri, attendeeDid } });
  }

  async shareLink(uri: string): Promise<string> {
    return (await this.session.api.call('GET /api/events/share-link', { query: { uri } })).url;
  }

  /** What a share link shows to someone who may not be in the group, or not signed in (`viewer` is then null). */
  sharedPreview(token: string): Promise<SharedEventPreview> {
    return this.session.api.call('GET /api/events/shared/:token', { params: { token } });
  }

  /** The share token from a share link (`…/e/<token>`), or null if it is not one. */
  shareTokenFromUrl(url: string): string | null {
    const match = /\/e\/([A-Za-z0-9_-]{8,256})(?:[?#].*)?$/.exec(url.trim());
    return match ? match[1]! : null;
  }

  /**
   * Checks someone in from the text of their scanned QR code. Pass the event whose check-in
   * screen is open: a ticket for another event is then refused instead of quietly accepted.
   */
  checkIn(code: string, eventUri?: string): Promise<CheckInResult> {
    const trimmed = code.trim();
    if (!trimmed) return Promise.reject(invalid('That QR code is empty.'));
    return this.session.api.call('POST /api/events/checkin', { body: { code: trimmed, ...(eventUri ? { eventUri } : {}) } });
  }

  async undoCheckIn(eventUri: string, attendeeDid: string): Promise<void> {
    await this.session.api.call('POST /api/events/checkin/undo', { body: { eventUri, attendeeDid } });
  }
}

/** Emits only when the value changes. */
function distinct<T>(source: Readable<T>): Readable<T> {
  return readable<T>(undefined as unknown as T, (set) => {
    let first = true;
    let last: T;
    return source.subscribe((value) => {
      if (!first && value === last) return;
      first = false;
      last = value;
      set(value);
    });
  });
}

