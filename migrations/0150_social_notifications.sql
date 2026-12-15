-- The social space: notifications, per-person notification settings, and Web Push devices.
-- All app-private; none can be rebuilt from atproto.
-- The rules every social migration follows are at the top of 0100_social_groups.sql.

-- A person keeps their newest 500 (`addNotification` drops the rest as it stores one).
CREATE TABLE social_notifications (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recipient_did  text NOT NULL,
  kind           text NOT NULL DEFAULT '',
  actor_did      text NOT NULL DEFAULT '',
  group_did      text NOT NULL DEFAULT '',
  subject_uri    text NOT NULL DEFAULT '',
  preview        text NOT NULL DEFAULT '',
  created_at     double precision NOT NULL DEFAULT 0,
  read_at        double precision NOT NULL DEFAULT 0,
  post_uri       text NOT NULL DEFAULT ''
);
-- `my_notifications` (newest by id), the 500 cap, and "mark read up to id".
CREATE INDEX social_notifications_recipient_idx ON social_notifications (recipient_did, id);

-- No row means the defaults (`NOTIFY_DEFAULTS` in @dogpark/shared); a row set back to
-- them is deleted.
CREATE TABLE social_notify_settings (
  did         text NOT NULL,
  scope       text NOT NULL,
  target      text NOT NULL,
  settings    text NOT NULL DEFAULT '',
  updated_at  double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (did, scope, target)
);

CREATE TABLE social_push_devices (
  id            text PRIMARY KEY,
  did           text NOT NULL,
  platform      text NOT NULL DEFAULT '',
  token         text NOT NULL DEFAULT '',
  -- The community whose app registered it; '' for the platform's site. Pushes are routed by it.
  community_id  text NOT NULL DEFAULT '',
  created_at    double precision NOT NULL DEFAULT 0,
  last_seen_at  double precision NOT NULL DEFAULT 0
);
CREATE INDEX social_push_devices_did_idx ON social_push_devices (did);
