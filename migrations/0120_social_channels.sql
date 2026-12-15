-- The social space: a group's channels, their messages, and each member's read marker.
-- The rules every social migration follows are at the top of 0100_social_groups.sql.

-- No foreign key to the group: the reconciler may index a channel before its group.
CREATE TABLE social_channels (
  id               text PRIMARY KEY,
  group_did        text NOT NULL,
  name             text NOT NULL DEFAULT '',
  description      text NOT NULL DEFAULT '',
  read_roles       text NOT NULL DEFAULT '',
  -- Maintained by the index: the newest message's `seq` (`nextChannelSeq`).
  message_seq      integer NOT NULL DEFAULT 0,
  last_message_at  double precision NOT NULL DEFAULT 0,
  created_at       double precision NOT NULL DEFAULT 0,
  -- The role IDs `read_roles` lists; none means every member. Never written.
  read_role_ids    text[] GENERATED ALWAYS AS (social_json_strings(read_roles)) STORED
);
CREATE INDEX social_channels_group_idx ON social_channels (group_did);

-- A message always has its channel (its `seq` comes from the channel's row) and goes with it.
CREATE TABLE social_channel_messages (
  uri         text PRIMARY KEY,
  channel_id  text NOT NULL REFERENCES social_channels (id) ON DELETE CASCADE,
  seq         integer NOT NULL,
  group_did   text NOT NULL,
  author_did  text NOT NULL DEFAULT '',
  text        text NOT NULL DEFAULT '',
  facets      text NOT NULL DEFAULT '',
  media       text NOT NULL DEFAULT '',
  embed       text NOT NULL DEFAULT '',
  reply_to    text NOT NULL DEFAULT '',
  created_at  double precision NOT NULL DEFAULT 0,
  edited_at   double precision NOT NULL DEFAULT 0,
  hidden      boolean NOT NULL DEFAULT false,
  UNIQUE (channel_id, seq)
);
CREATE INDEX social_channel_messages_group_idx ON social_channel_messages (group_did);

-- App-private. Set only by `mark_channel_read`, which needs the channel; goes with it.
CREATE TABLE social_channel_reads (
  channel_id     text NOT NULL REFERENCES social_channels (id) ON DELETE CASCADE,
  member_did     text NOT NULL,
  last_read_seq  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, member_did)
);
CREATE INDEX social_channel_reads_member_idx ON social_channel_reads (member_did);
