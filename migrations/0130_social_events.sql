-- The social space: events, RSVPs, tickets and check-in.
-- The rules every social migration follows are at the top of 0100_social_groups.sql.

-- No foreign key to the group: the reconciler may index an event before its group.
CREATE TABLE social_events (
  uri                text PRIMARY KEY,
  group_did          text NOT NULL,
  name               text NOT NULL DEFAULT '',
  description        text NOT NULL DEFAULT '',
  banner_url         text NOT NULL DEFAULT '',
  starts_at          double precision NOT NULL DEFAULT 0,
  ends_at            double precision NOT NULL DEFAULT 0,
  timezone           text NOT NULL DEFAULT '',
  location           text NOT NULL DEFAULT '',
  show_attendees     boolean NOT NULL DEFAULT false,
  shareable          boolean NOT NULL DEFAULT false,
  requires_approval  boolean NOT NULL DEFAULT false,
  capacity           integer NOT NULL DEFAULT 0,
  hosts              text NOT NULL DEFAULT '',
  share_token        text NOT NULL DEFAULT '',
  created_by         text NOT NULL DEFAULT '',
  -- Maintained by the index (`recountGoing`).
  going_count        integer NOT NULL DEFAULT 0,
  created_at         double precision NOT NULL DEFAULT 0,
  updated_at         double precision NOT NULL DEFAULT 0,
  cancelled          boolean NOT NULL DEFAULT false,
  -- The DIDs `hosts` lists, for "is this person an admin of the event". Never written.
  host_dids          text[] GENERATED ALWAYS AS (social_json_strings(hosts)) STORED
);
CREATE INDEX social_events_group_idx ON social_events (group_did);
-- A share link opens one event. Many events have none, so only a non-empty token is unique.
CREATE UNIQUE INDEX social_events_share_token_key ON social_events (share_token) WHERE share_token <> '';

-- App-private. Set only for an event the index holds; goes with it.
CREATE TABLE social_rsvps (
  event_uri      text NOT NULL REFERENCES social_events (uri) ON DELETE CASCADE,
  attendee_did   text NOT NULL,
  status         text NOT NULL DEFAULT '',
  is_guest       boolean NOT NULL DEFAULT false,
  updated_at     double precision NOT NULL DEFAULT 0,
  checked_in_at  double precision NOT NULL DEFAULT 0,
  checked_in_by  text NOT NULL DEFAULT '',
  PRIMARY KEY (event_uri, attendee_did)
);
CREATE INDEX social_rsvps_attendee_idx ON social_rsvps (attendee_did);

-- App-private. A ticket is issued with a `going` RSVP and never outlives the RSVP (or the
-- event). Deferred, so the two can be written in either order inside one transaction.
CREATE TABLE social_tickets (
  event_uri     text NOT NULL,
  attendee_did  text NOT NULL,
  code          text NOT NULL DEFAULT '',
  issued_at     double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (event_uri, attendee_did),
  FOREIGN KEY (event_uri, attendee_did) REFERENCES social_rsvps (event_uri, attendee_did)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX social_tickets_attendee_idx ON social_tickets (attendee_did);
