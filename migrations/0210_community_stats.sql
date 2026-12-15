-- Usage history for the owner's dashboard (/admin): one row per community per day and one per day
-- for the platform, kept current by the stats job (src/lib/server/platform/stats.ts). Counts only:
-- nothing here says who did what. Money is not stored; src/lib/server/platform/costs.ts prices
-- these counts when a page is read, so a price change applies to every month alike.
--
-- Days are UTC dates. A community's rows have no foreign key and stay after it is deleted, so past
-- months still add up; the dashboard shows them as "Deleted communities".

CREATE TABLE community_stats (
  day             date NOT NULL,
  community_id    uuid NOT NULL,
  -- The community's status when the row was last written, or 'deleted' on the one row written
  -- when the job found it gone. The job compares it with the live status to note changes.
  status          text NOT NULL DEFAULT '',
  -- Snapshots, by the definitions of `Communities.limits.usage` (packages/communities).
  members         integer NOT NULL DEFAULT 0,
  groups          integer NOT NULL DEFAULT 0,
  storage_bytes   double precision NOT NULL DEFAULT 0,
  -- Added to as it happens, never set by the job: media bytes sent (the traffic counter) and
  -- accounts first made by a sign-in heading to this community's host.
  sent_bytes      double precision NOT NULL DEFAULT 0,
  new_accounts    integer NOT NULL DEFAULT 0,
  -- People with a session on the community's hosts seen that day, and in the 30 days to that day.
  active_day      integer NOT NULL DEFAULT 0,
  active_30d      integer NOT NULL DEFAULT 0,
  -- Made that day in the community's groups.
  posts           integer NOT NULL DEFAULT 0,
  comments        integer NOT NULL DEFAULT 0,
  messages        integer NOT NULL DEFAULT 0,
  events          integer NOT NULL DEFAULT 0,
  groups_made     integer NOT NULL DEFAULT 0,
  -- Certificates on the app for the community's own domains, how many of them fell within the
  -- organisation's free ones (costs.ts says how they are handed out), and wildcards for member handles.
  hostnames       integer NOT NULL DEFAULT 0,
  free_hostnames  integer NOT NULL DEFAULT 0,
  wildcards       integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, community_id)
);
CREATE INDEX community_stats_community_idx ON community_stats (community_id, day);

CREATE TABLE platform_stats (
  day                    date PRIMARY KEY,
  accounts               integer NOT NULL DEFAULT 0,
  -- Every account made that day, wherever the sign-in was heading.
  new_accounts           integer NOT NULL DEFAULT 0,
  active_day             integer NOT NULL DEFAULT 0,
  active_30d             integer NOT NULL DEFAULT 0,
  communities_open       integer NOT NULL DEFAULT 0,
  communities_making     integer NOT NULL DEFAULT 0,
  communities_suspended  integer NOT NULL DEFAULT 0,
  -- Media that belongs to no community: encrypted chat files, and the rest (profile pictures,
  -- groups that belong to no community here). Sent bytes are added to as they happen.
  chat_storage_bytes     double precision NOT NULL DEFAULT 0,
  chat_sent_bytes        double precision NOT NULL DEFAULT 0,
  other_storage_bytes    double precision NOT NULL DEFAULT 0,
  other_sent_bytes       double precision NOT NULL DEFAULT 0,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- What the stats job noticed change in a community: opened, suspended, restored, deleted. The
-- time is when the job saw it (within its hour). `name` is kept so a deleted community still reads.
CREATE TABLE platform_activity (
  id            bigserial PRIMARY KEY,
  at            timestamptz NOT NULL,
  kind          text NOT NULL,
  community_id  uuid NOT NULL,
  name          text NOT NULL DEFAULT ''
);
CREATE INDEX platform_activity_at_idx ON platform_activity (at DESC);

-- The job counts what was made in one day; without these it would read every row each hour.
CREATE INDEX social_posts_created_idx ON social_posts (created_at);
CREATE INDEX social_comments_created_idx ON social_comments (created_at);
CREATE INDEX social_channel_messages_created_idx ON social_channel_messages (created_at);
CREATE INDEX social_events_created_idx ON social_events (created_at);
-- The dashboard's recent activity: newest groups and domain changes first.
CREATE INDEX community_groups_claimed_idx ON community_groups (claimed_at DESC);
CREATE INDEX sessions_last_seen_idx ON sessions (last_seen_at);
