/**
 * Events: create, edit, cancel; share links and the guest preview; RSVPs with approval and
 * capacity; tickets and check-in. The event itself is an atproto record the group writes; RSVPs,
 * tickets and check-ins live only in the index.
 *
 * A ticket code is a token signed by `secrets.issueToken('ticket', …)` naming the event and the
 * attendee. Check-in trusts nothing else in the code: it must verify, and it must equal the code
 * the index holds for that attendee, so a code from a cancelled RSVP no longer works.
 */

import {
  RAW_PATHS,
  isDid,
  isHttpUrl,
  LIMITS,
  NSID,
  parseRecordUri,
  tid,
  type EventLocation,
  eventLocationRecord,
  type EventRecord,
  type MediaRef,
  type NotificationKind,
  type RsvpStatus,
  type SharedEventPreview,
} from '@dogpark/shared';
import type { EventRow, RsvpRow } from '@dogpark/index';
import { Hono } from 'hono';
import { viewerIfAny, type AppEnv, type AuthMiddleware, type Deps, type RequestCommunity } from '../context.ts';
import { requestCommunity } from '../domain/community.ts';
import { notifyMany } from '../domain/background.ts';
import { ApiError, conflict, forbidden, invalid, notFound } from '../errors.ts';
import { isEventAdmin, isMember, jsonStrings, requireGroup, requireMember, requirePower } from '../domain/access.ts';
import { excerpt } from '../domain/content.ts';
import { mediaIdFromUrl, mediaRefFromRow } from '../domain/groups.ts';
import { eventSummary, userSummary } from '../domain/views.ts';
import { readJson, readQuery, type Fields } from '../http/validate.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOSTS_MAX = 20;

interface TicketClaims {
  e: string;
  a: string;
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function parseInstant(value: string, name: string): number {
  const ms = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(ms)) throw invalid(`${name} must be an ISO 8601 date and time.`);
  return ms;
}

function readLocation(raw: unknown): EventLocation | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('location must be an object.');
  const v = raw as Record<string, unknown>;
  if (typeof v.name !== 'string' || v.name.trim() === '' || v.name.length > 200) throw invalid('Give the location a name of at most 200 characters.');
  const location: EventLocation = { name: v.name.trim() };
  if (v.address !== undefined && v.address !== null && v.address !== '') {
    if (typeof v.address !== 'string' || v.address.length > 500) throw invalid('The address must be at most 500 characters.');
    location.address = v.address.trim();
  }
  if (v.url !== undefined && v.url !== null && v.url !== '') {
    if (!isHttpUrl(v.url)) throw invalid('The location link must be an http or https URL.');
    location.url = v.url;
  }
  const lat = v.latitude;
  const lon = v.longitude;
  if (lat !== undefined && lat !== null) {
    if (typeof lat !== 'number' || lat < -90 || lat > 90) throw invalid('latitude must be between -90 and 90.');
    location.latitude = lat;
  }
  if (lon !== undefined && lon !== null) {
    if (typeof lon !== 'number' || lon < -180 || lon > 180) throw invalid('longitude must be between -180 and 180.');
    location.longitude = lon;
  }
  return location;
}

export function eventRoutes(deps: Deps, auth: AuthMiddleware): Hono<AppEnv> {
  const { index, gateway, secrets, config, media, now } = deps;
  const app = new Hono<AppEnv>();

  const eventByUri = (uri: string): EventRow => {
    const ref = parseRecordUri(uri);
    if (!ref || ref.collection !== NSID.event || ref.type !== NSID.eventsSpace) throw notFound('That event');
    const event = index.getEvent(uri);
    if (!event || event.groupDid !== ref.authority) throw notFound('That event');
    return event;
  };

  /**
   * A share link leaves the app, so it is absolute: on the host the member asked from, so it opens
   * in the app they share from, or the event's own community's on the platform's site.
   */
  const shareUrl = (event: EventRow, from: RequestCommunity | null) => {
    const owner = deps.communities.communityOf(event.groupDid);
    const origin = from?.origin ?? (owner ? deps.communities.originOf(owner.id) : config.publicUrl);
    return `${origin}${RAW_PATHS.sharedEvent(event.shareToken)}`;
  };

  /** A ticket lasts until a week after the event ends, so late scans still read clearly. */
  const issueTicket = (event: EventRow, attendeeDid: string): string => {
    const end = Math.max(event.endsAt || 0, event.startsAt);
    const ttl = Math.max(end + 7 * DAY_MS - now(), DAY_MS);
    const claims: TicketClaims = { e: event.uri, a: attendeeDid };
    return secrets.issueToken('ticket', { ...claims }, ttl);
  };

  /** Going attendees other than `did`, for the capacity check: the event's own count, less theirs. */
  const goingOthers = (event: EventRow, did: string) => event.goingCount - (index.getRsvp(event.uri, did)?.status === 'going' ? 1 : 0);

  const requireRoom = (event: EventRow, did: string) => {
    if (event.capacity > 0 && goingOthers(event, did) >= event.capacity) throw conflict('This event is full.');
  };

  /**
   * `index.setRsvp`, with the index's own capacity check (made under the event's lock, so that
   * many answers at once cannot pass it together) told as the route's.
   */
  const setRsvp = (input: Parameters<typeof index.setRsvp>[0]) =>
    index.setRsvp(input).catch((error: unknown) => {
      if (error instanceof Error && error.message === 'This event is full.') throw conflict('This event is full.');
      throw error;
    });

  /** A new share link for an event, so that the one handed out before opens nothing. */
  const newShareToken = (event: EventRow) => index.updateEvent(event.uri, { shareToken: secrets.randomToken(18) });

  // ----- Create and edit ------------------------------------------------------------------------

  interface EventFields {
    name: string;
    description: string;
    banner: { ref: MediaRef; url: string } | null;
    startsAt: number;
    endsAt: number;
    timezone: string;
    location: EventLocation | null;
    showAttendees: boolean;
    shareable: boolean;
    requiresApproval: boolean;
    capacity: number;
    hosts: string[];
  }

  /** Reads an event body over `base` (the event as it stands, for an edit). */
  const readEventFields = (body: Fields, groupDid: string, actor: string, base: EventFields | null): EventFields => {
    const required = base === null;
    const name = required ? body.string('name', { max: LIMITS.eventNameMax }) : (body.optString('name', { max: LIMITS.eventNameMax, min: 1 }) ?? base.name);
    const description = body.has('description') ? (body.optString('description', { max: LIMITS.eventDescriptionMax }) ?? '') : (base?.description ?? '');
    const startsAtText = required ? body.string('startsAt', { max: 40 }) : body.optString('startsAt', { max: 40, min: 1 });
    const startsAt = startsAtText ? parseInstant(startsAtText, 'startsAt') : base!.startsAt;
    let endsAt = base?.endsAt ?? 0;
    if (body.isNull('endsAt')) endsAt = 0;
    else if (body.has('endsAt')) endsAt = parseInstant(body.string('endsAt', { max: 40 }), 'endsAt');
    if (endsAt && endsAt < startsAt) throw invalid('The event cannot end before it starts.');
    const timezone = required ? body.string('timezone', { max: 64 }) : (body.optString('timezone', { max: 64, min: 1 }) ?? base.timezone);
    if (!isTimeZone(timezone)) throw invalid('timezone must be an IANA time zone such as America/Los_Angeles.');
    const location = body.has('location') || body.isNull('location') ? readLocation(body.raw('location')) : (base?.location ?? null);
    const showAttendees = required ? body.bool('showAttendees') : (body.optBool('showAttendees') ?? base.showAttendees);
    const shareable = required ? body.bool('shareable') : (body.optBool('shareable') ?? base.shareable);
    const requiresApproval = body.optBool('requiresApproval') ?? base?.requiresApproval ?? false;
    let capacity = base?.capacity ?? 0;
    if (body.isNull('capacity')) capacity = 0;
    else if (body.has('capacity')) capacity = body.int('capacity', { min: 1, max: 1_000_000 });
    let hosts = base?.hosts ?? [];
    if (body.has('hosts')) {
      hosts = body.stringArray('hosts', { maxItems: HOSTS_MAX, maxLength: 2048 });
      for (const host of hosts) {
        if (!isDid(host)) throw invalid('Each host must be a DID.');
        if (!isMember(index, groupDid, host)) throw invalid('Event hosts must be members of the group.');
      }
    }
    let banner = base?.banner ?? null;
    if (body.isNull('bannerMediaId')) banner = null;
    else if (body.has('bannerMediaId')) {
      const id = body.string('bannerMediaId', { max: 128 });
      const ref = media.refsFor([id], actor, { kind: 'group', id: groupDid })[0];
      if (!ref || ref.kind !== 'image') throw invalid('An event banner must be an image.');
      banner = { ref, url: media.url(id) };
    }
    return { name, description, banner, startsAt, endsAt, timezone, location, showAttendees, shareable, requiresApproval, capacity, hosts };
  };

  const fieldsOf = (event: EventRow): EventFields => {
    const bannerId = mediaIdFromUrl(deps, event.bannerUrl);
    const bannerRef = bannerId ? mediaRefFromRow(index, bannerId) : undefined;
    let location: EventLocation | null = null;
    try {
      location = event.location ? (JSON.parse(event.location) as EventLocation) : null;
    } catch {
      location = null;
    }
    return {
      name: event.name,
      description: event.description,
      banner: bannerRef ? { ref: bannerRef, url: event.bannerUrl } : null,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      timezone: event.timezone,
      location,
      showAttendees: event.showAttendees,
      shareable: event.shareable,
      requiresApproval: event.requiresApproval,
      capacity: event.capacity,
      hosts: jsonStrings(event.hosts),
    };
  };

  const recordOf = (f: EventFields, createdAt: number, cancelled: boolean): EventRecord => ({
    $type: NSID.event,
    name: f.name,
    ...(f.description ? { description: f.description } : {}),
    ...(f.banner ? { banner: f.banner.ref } : {}),
    startsAt: new Date(f.startsAt).toISOString(),
    ...(f.endsAt ? { endsAt: new Date(f.endsAt).toISOString() } : {}),
    timezone: f.timezone,
    ...(f.location ? { location: eventLocationRecord(f.location) } : {}),
    showAttendees: f.showAttendees,
    shareable: f.shareable,
    ...(f.requiresApproval ? { requiresApproval: true } : {}),
    ...(f.capacity ? { capacity: f.capacity } : {}),
    ...(f.hosts.length ? { hosts: f.hosts } : {}),
    createdAt: new Date(createdAt).toISOString(),
    ...(cancelled ? { cancelled: true } : {}),
  });

  const rowColumns = (f: EventFields) => ({
    name: f.name,
    description: f.description,
    bannerUrl: f.banner?.url ?? '',
    startsAt: f.startsAt,
    endsAt: f.endsAt,
    timezone: f.timezone,
    location: f.location ? JSON.stringify(f.location) : '',
    showAttendees: f.showAttendees,
    shareable: f.shareable,
    requiresApproval: f.requiresApproval,
    capacity: f.capacity,
    hosts: JSON.stringify(f.hosts),
  });

  /** Tells the signed-in people going to or interested in an event that it changed or was cancelled. */
  const notifyAttendees = async (event: EventRow, kind: NotificationKind, actor: string) => {
    const at = now();
    await notifyMany(
      deps,
      index
        .listRsvps(event.uri)
        .filter((r) => (r.status === 'going' || r.status === 'interested') && r.attendeeDid !== actor && index.getUser(r.attendeeDid))
        .map((r) => ({
          recipientDid: r.attendeeDid,
          kind,
          actorDid: actor,
          groupDid: event.groupDid,
          subjectUri: event.uri,
          preview: excerpt(event.name),
          createdAt: at,
        })),
    );
  };

  app.post('/api/events', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const group = requireGroup(index, body.did('groupDid'));
    requirePower(index, group.did, actor, 'manageEvents');
    const fields = readEventFields(body, group.did, actor, null);
    const at = now();
    const written = await gateway.putEvent({ actor, groupDid: group.did, rkey: tid(at), record: recordOf(fields, at, false) });
    await index.putEvent({
      uri: written.uri,
      groupDid: group.did,
      ...rowColumns(fields),
      shareToken: secrets.randomToken(18),
      createdBy: actor,
      createdAt: at,
      updatedAt: at,
      cancelled: false,
    });
    await notifyMany(
      deps,
      index
        .listMembers(group.did)
        .filter((m) => m.memberDid !== actor && index.getUser(m.memberDid))
        .map((m) => ({
          recipientDid: m.memberDid,
          kind: 'eventCreated',
          actorDid: actor,
          groupDid: group.did,
          subjectUri: written.uri,
          preview: excerpt(fields.name),
          createdAt: at,
        })),
    );
    return c.json({ uri: written.uri });
  });

  app.patch('/api/events', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const event = eventByUri(body.string('uri', { max: 1024 }));
    requirePower(index, event.groupDid, actor, 'manageEvents');
    if (event.cancelled) throw conflict('This event was cancelled and can no longer be changed.');
    const base = fieldsOf(event);
    const fields = readEventFields(body, event.groupDid, actor, base);
    const ref = parseRecordUri(event.uri)!;
    await gateway.putEvent({ actor, groupDid: event.groupDid, rkey: ref.rkey, record: recordOf(fields, event.createdAt, false) });
    // Cancelled while this edit was on its way: the record says so again, and the edit does not undo it.
    if (index.getEvent(event.uri)?.cancelled) {
      await gateway.putEvent({ actor, groupDid: event.groupDid, rkey: ref.rkey, record: recordOf(fields, event.createdAt, true) });
    }
    // Only the columns this edit changed: the row read above is never written back whole.
    const before = rowColumns(base);
    const changes = Object.fromEntries(Object.entries(rowColumns(fields)).filter(([key, value]) => before[key as keyof typeof before] !== value));
    // Sharing turned back on gets a new link: whoever had the old one was meant to lose it.
    const reshared = fields.shareable && !base.shareable;
    await index.updateEvent(event.uri, { ...changes, ...(reshared ? { shareToken: secrets.randomToken(18) } : {}), updatedAt: now() });
    await notifyAttendees({ ...event, name: fields.name }, 'eventUpdated', actor);
    return c.json({ ok: true as const });
  });

  app.delete('/api/events', auth.requireOnboarded, async (c) => {
    const actor = c.var.viewer.did;
    const event = eventByUri(readQuery(c).string('uri', { max: 1024 }));
    requirePower(index, event.groupDid, actor, 'manageEvents');
    if (event.cancelled) return c.json({ ok: true as const });
    // Cancelling keeps the record (and every RSVP) so attendees still see the event, marked cancelled.
    const ref = parseRecordUri(event.uri)!;
    await gateway.putEvent({ actor, groupDid: event.groupDid, rkey: ref.rkey, record: recordOf(fieldsOf(event), event.createdAt, true) });
    await index.updateEvent(event.uri, { cancelled: true, updatedAt: now() });
    await notifyAttendees(event, 'eventCancelled', actor);
    return c.json({ ok: true as const });
  });

  // ----- Sharing --------------------------------------------------------------------------------

  app.get('/api/events/share-link', auth.requireOnboarded, (c) => {
    const event = eventByUri(readQuery(c).string('uri', { max: 1024 }));
    requireMember(index, event.groupDid, c.var.viewer.did);
    if (!event.shareable || !event.shareToken) throw notFound('A share link for this event');
    return c.json({ url: shareUrl(event, requestCommunity(c)) });
  });

  // Whoever holds the link sees what they are invited to before deciding to make an account.
  // The token is the permission: it is unguessable, and the hosts chose to make the event shareable.
  app.get('/api/events/shared/:token', auth.optionalViewer, (c) => {
    const token = c.req.param('token');
    const event = token && token.length <= 128 ? index.getEventByShareToken(token) : undefined;
    if (!event || !event.shareable) throw notFound('That event');
    const did = viewerIfAny(c)?.did;
    const summary = eventSummary(index, event);
    const preview: SharedEventPreview = {
      // The banner is in the group's media, which a guest cannot read; the link carries them in.
      event: { ...summary, bannerUrl: summary.bannerUrl ? `${summary.bannerUrl}?share=${encodeURIComponent(token)}` : '' },
      viewer: did
        ? { isGroupMember: isMember(index, event.groupDid, did), rsvp: (index.getRsvp(event.uri, did)?.status as RsvpStatus | undefined) ?? null }
        : null,
    };
    return c.json(preview);
  });

  // ----- RSVPs ----------------------------------------------------------------------------------

  app.post('/api/events/rsvp', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const did = c.var.viewer.did;
    const status = body.oneOf('status', ['going', 'interested', 'declined'] as const);
    const eventUri = body.optString('eventUri', { max: 1024 });
    const shareToken = body.optString('shareToken', { max: 128 });
    if (!eventUri && !shareToken) throw invalid('Name the event by its URI or its share link.');

    let event: EventRow;
    if (shareToken) {
      const found = index.getEventByShareToken(shareToken);
      if (!found || !found.shareable || (eventUri && found.uri !== eventUri)) throw notFound('That event');
      event = found;
    } else {
      event = eventByUri(eventUri!);
    }
    const existing = index.getRsvp(event.uri, did);
    const member = isMember(index, event.groupDid, did);
    // Outsiders get in only through a share link (or, later, through the RSVP it gave them),
    // and only while the event is still shareable.
    const viaShare = !!shareToken || existing?.isGuest === true;
    if (!member && !(viaShare && event.shareable)) throw notFound('That event');
    if (event.cancelled) throw conflict('This event was cancelled.');

    let next: RsvpStatus = status;
    if (status === 'going') {
      if (existing?.status === 'going') {
        next = 'going';
      } else if (event.requiresApproval && !isEventAdmin(index, event, did)) {
        next = 'requested';
      } else {
        requireRoom(event, did);
      }
    }
    await setRsvp({
      eventUri: event.uri,
      attendeeDid: did,
      status: next,
      isGuest: !member,
      updatedAt: now(),
      ticketCode: next === 'going' ? issueTicket(event, did) : '',
    });
    // The host hears when someone newly says they are going or interested (not of requests: those
    // the hosts already see waiting, and the answer to them is the host's own).
    if ((next === 'going' || next === 'interested') && existing?.status !== next && event.createdBy !== did && index.getUser(did)) {
      await index.notify([
        {
          recipientDid: event.createdBy,
          kind: 'eventRsvp',
          actorDid: did,
          groupDid: event.groupDid,
          subjectUri: event.uri,
          preview: excerpt(`${next === 'going' ? 'Going' : 'Interested'}: ${event.name}`),
          createdAt: now(),
        },
      ]);
    }
    const ticket = next === 'going' ? index.getTicket(event.uri, did) : undefined;
    return c.json({ status: next, ticketCode: ticket?.code ?? null });
  });

  app.post('/api/events/rsvp/decide', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const event = eventByUri(body.string('eventUri', { max: 1024 }));
    const attendeeDid = body.did('attendeeDid');
    const accept = body.bool('accept');
    if (!isEventAdmin(index, event, actor)) throw forbidden('Only the event hosts can approve attendees.');
    if (event.cancelled) throw conflict('This event was cancelled.');
    const rsvp = index.getRsvp(event.uri, attendeeDid);
    if (!rsvp || rsvp.status !== 'requested') throw notFound('A request to attend from them');
    if (accept) requireRoom(event, attendeeDid);
    await setRsvp({
      eventUri: event.uri,
      attendeeDid,
      status: accept ? 'going' : 'declined',
      isGuest: rsvp.isGuest,
      updatedAt: now(),
      ticketCode: accept ? issueTicket(event, attendeeDid) : '',
    });
    await index.notify([
      {
        recipientDid: attendeeDid,
        kind: 'eventRsvpDecision',
        actorDid: actor,
        groupDid: event.groupDid,
        subjectUri: event.uri,
        preview: excerpt(accept ? `You're going to ${event.name}` : `Your request to attend ${event.name} was declined`),
        createdAt: now(),
      },
    ]);
    return c.json({ ok: true as const });
  });

  // A host can take any guest off the list. The link they came in by then opens nothing, so they
  // cannot come back by it; the hosts' own members share the new one.
  app.post('/api/events/rsvp/remove', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const event = eventByUri(body.string('eventUri', { max: 1024 }));
    const attendeeDid = body.did('attendeeDid');
    if (!isEventAdmin(index, event, actor)) throw forbidden('Only the event hosts can remove guests.');
    const rsvp = index.getRsvp(event.uri, attendeeDid);
    if (!rsvp || !rsvp.isGuest) throw notFound('A guest by that name');
    await index.deleteRsvp(event.uri, attendeeDid);
    if (event.shareToken) await newShareToken(event);
    return c.json({ ok: true as const });
  });

  // ----- Check-in -------------------------------------------------------------------------------

  app.post('/api/events/checkin', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const code = body.string('code', { max: 2048 });
    const door = body.optString('eventUri', { max: 1024 });
    const actor = c.var.viewer.did;
    // The door someone is standing at. Without it, a ticket for any event the scanner hosts would
    // check in, and the screen would say "checked in" to someone holding the wrong ticket.
    if (door && !isEventAdmin(index, eventByUri(door), actor)) throw forbidden('Only the hosts of this event can check people in.');
    const claims = secrets.readToken<TicketClaims>('ticket', code);
    if (!claims || typeof claims.e !== 'string' || !isDid(claims.a)) throw forbidden('This is not a valid ticket.');
    if (door && claims.e !== door) throw new ApiError('Conflict', 'This ticket is for a different event.');
    const event = index.getEvent(claims.e);
    if (!event) throw notFound('The event on this ticket');
    if (!isEventAdmin(index, event, actor)) throw forbidden('Only the hosts of this event can check people in.');
    const ticket = index.getTicket(event.uri, claims.a);
    const rsvp: RsvpRow | undefined = index.getRsvp(event.uri, claims.a);
    if (!ticket || ticket.code !== code || rsvp?.status !== 'going') {
      throw new ApiError('Conflict', 'This ticket is no longer valid. The person may have changed their RSVP.');
    }
    const earlier = rsvp.checkedInAt > 0 ? rsvp.checkedInAt : null;
    const at = now();
    if (!earlier) await index.checkIn(event.uri, claims.a, actor, at);
    return c.json({ attendee: userSummary(index, claims.a), eventUri: event.uri, alreadyCheckedInAt: earlier, checkedInAt: earlier ?? at });
  });

  app.post('/api/events/checkin/undo', auth.requireOnboarded, async (c) => {
    const body = await readJson(c);
    const actor = c.var.viewer.did;
    const event = eventByUri(body.string('eventUri', { max: 1024 }));
    const attendeeDid = body.did('attendeeDid');
    if (!isEventAdmin(index, event, actor)) throw forbidden('Only the hosts of this event can check people in.');
    if (!index.getRsvp(event.uri, attendeeDid)) throw notFound('Their RSVP');
    await index.undoCheckIn(event.uri, attendeeDid);
    return c.json({ ok: true as const });
  });

  return app;
}
