-- The social space: uploaded media. The bytes are in object storage; a row says who may read
-- them (its scope) and how they were stored. App-private; back it up.
-- The rules every social migration follows are at the top of 0100_social_groups.sql.

-- No foreign key to a group or chat: files outlive the index's rows on purpose (a record that
-- vanished can come back, and bytes cannot be rebuilt). They are removed by the routes, and by the
-- hourly sweep when they were never used (`social/unused-files.ts`).
CREATE TABLE social_media (
  id           text PRIMARY KEY,
  owner_did    text NOT NULL DEFAULT '',
  scope_kind   text NOT NULL DEFAULT '',
  scope_id     text NOT NULL DEFAULT '',
  kind         text NOT NULL DEFAULT '',
  mime         text NOT NULL DEFAULT '',
  -- Bytes. `double precision`, like the times, so it is a JS `number` whatever the size.
  size         double precision NOT NULL DEFAULT 0,
  width        integer NOT NULL DEFAULT 0,
  height       integer NOT NULL DEFAULT 0,
  duration_ms  double precision NOT NULL DEFAULT 0,
  name         text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT '',
  error        text NOT NULL DEFAULT '',
  encrypted    boolean NOT NULL DEFAULT false,
  storage_key  text NOT NULL DEFAULT '',
  thumb_key    text NOT NULL DEFAULT '',
  sha256       text NOT NULL DEFAULT '',
  compressed   boolean NOT NULL DEFAULT false,
  created_at   double precision NOT NULL DEFAULT 0,
  alt          text NOT NULL DEFAULT '',
  -- Set by the sweep: this upload was found in a post, a comment, a message, a group or an event.
  used         boolean NOT NULL DEFAULT false
);
-- `listMediaIn`: everything in one group's or chat's scope.
CREATE INDEX social_media_scope_idx ON social_media (scope_kind, scope_id);
