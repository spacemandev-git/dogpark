-- The social space: people, groups, roles and memberships.
--
-- Every `social_*` table holds the rows of `packages/index/src/rows.ts`, one column per
-- field (snake_case here, camelCase there). The rules every social migration follows:
--
-- - Keyed by DID, never by `members.id`, and no foreign key to `members`: a member's social rows
--   need no case in `mergeAccountIntoLegacy`. Ban, admin and profile facts come from joining
--   `members` on `did`.
-- - Times are milliseconds since the epoch in `double precision`, which holds every JS number
--   exactly and comes back from Postgres.js as a `number`. 0 means never or unset.
-- - Sequence numbers, counters, epochs and positions are `integer` (a JS `number`). The one
--   64-bit key, `social_notifications.id`, is `bigint`; Postgres.js hands that back as a string and
--   the mapper turns it into a `bigint`.
-- - Text is `NOT NULL DEFAULT ''`: absent text is the empty string, as in rows.ts. A field rows.ts
--   documents as JSON stays `text`, byte for byte as written (jsonb would reorder and respace it).
--   Where SQL has to look inside one (role IDs, powers, hosts) a generated `text[]` column holds
--   the strings it lists, read with `social_json_strings`.
-- - Composite row IDs (`<groupDid>#<memberDid>` and the like) are not stored: the parts are the
--   primary key and the mapper joins them (`src/lib/server/social/db/rows.ts`).
-- - A foreign key between social tables exists only where no valid order of writes can break it.
--   The reconciler indexes records in whatever order it reads them, so a role, membership,
--   channel, event or comment may arrive before its group or post; those have no foreign key, and
--   removing a group or a post deletes them by hand (`src/lib/server/social/db/cascade.ts`).

-- The strings a JSON array lists. Anything that is not a JSON array of strings (empty, malformed,
-- an object) lists nothing, and non-string elements are skipped: the rule the index has always
-- applied to these columns, which the API writes and other apps' records feed.
CREATE OR REPLACE FUNCTION social_json_strings(doc text) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  parsed jsonb;
BEGIN
  IF doc IS NULL OR doc = '' THEN
    RETURN '{}';
  END IF;
  BEGIN
    parsed := doc::jsonb;
  EXCEPTION WHEN others THEN
    RETURN '{}';
  END;
  IF jsonb_typeof(parsed) <> 'array' THEN
    RETURN '{}';
  END IF;
  RETURN coalesce(
    (SELECT array_agg(e #>> '{}' ORDER BY n)
       FROM jsonb_array_elements(parsed) WITH ORDINALITY AS t(e, n)
      WHERE jsonb_typeof(e) = 'string'),
    '{}'
  );
END
$$;

-- PUBLIC to every signed-in person: a copy of each member's name, bio and avatar, kept in step
-- with `members`, plus their public key for encrypted chat.
CREATE TABLE social_users (
  did              text PRIMARY KEY,
  handle           text NOT NULL DEFAULT '',
  display_name     text NOT NULL DEFAULT '',
  avatar_url       text NOT NULL DEFAULT '',
  bio              text NOT NULL DEFAULT '',
  e2ee_public_key  text NOT NULL DEFAULT '',
  created_at       double precision NOT NULL DEFAULT 0,
  updated_at       double precision NOT NULL DEFAULT 0
);
-- Not unique: a handle can move from one DID to another, and the two rows meet for a moment.
CREATE INDEX social_users_handle_idx ON social_users (handle);

-- App-private: no atproto record holds these, so they cannot be rebuilt. Back them up.
CREATE TABLE social_user_private (
  did         text PRIMARY KEY,
  onboarded   boolean NOT NULL DEFAULT false,
  key_backup  text NOT NULL DEFAULT '',
  location    text NOT NULL DEFAULT ''
);

CREATE TABLE social_groups (
  did           text PRIMARY KEY,
  handle        text NOT NULL DEFAULT '',
  name          text NOT NULL DEFAULT '',
  description   text NOT NULL DEFAULT '',
  avatar_url    text NOT NULL DEFAULT '',
  banner_url    text NOT NULL DEFAULT '',
  visibility    text NOT NULL DEFAULT '',
  join_policy   text NOT NULL DEFAULT '',
  listed        boolean NOT NULL DEFAULT false,
  -- Maintained by the index: recounted from the memberships, leaving out holders of a bot role.
  member_count  integer NOT NULL DEFAULT 0,
  -- Maintained by the index: the newest post's `seq` (`nextPostSeq`).
  post_seq      integer NOT NULL DEFAULT 0,
  created_at    double precision NOT NULL DEFAULT 0,
  updated_at    double precision NOT NULL DEFAULT 0,
  area          text NOT NULL DEFAULT '',
  -- A community's home group only: who may start groups in the community ('managers', or '' for any member).
  create_groups text NOT NULL DEFAULT ''
);
CREATE INDEX social_groups_handle_idx ON social_groups (handle);

CREATE TABLE social_roles (
  group_did    text NOT NULL,
  role_id      text NOT NULL,
  name         text NOT NULL DEFAULT '',
  description  text NOT NULL DEFAULT '',
  color        text NOT NULL DEFAULT '',
  emoji        text NOT NULL DEFAULT '',
  powers       text NOT NULL DEFAULT '',
  permissions  text NOT NULL DEFAULT '',
  can_assign   text NOT NULL DEFAULT '',
  is_default   boolean NOT NULL DEFAULT false,
  is_bot       boolean NOT NULL DEFAULT false,
  position     integer NOT NULL DEFAULT 0,
  -- The powers `powers` lists, for the access predicates. Never written.
  power_names  text[] GENERATED ALWAYS AS (social_json_strings(powers)) STORED,
  PRIMARY KEY (group_did, role_id)
);

CREATE TABLE social_memberships (
  group_did   text NOT NULL,
  member_did  text NOT NULL,
  roles       text NOT NULL DEFAULT '',
  joined_at   double precision NOT NULL DEFAULT 0,
  confirmed   boolean NOT NULL DEFAULT false,
  -- The role IDs `roles` lists, for the access predicates. Never written.
  role_ids    text[] GENERATED ALWAYS AS (social_json_strings(roles)) STORED,
  PRIMARY KEY (group_did, member_did)
);
CREATE INDEX social_memberships_member_idx ON social_memberships (member_did);

CREATE TABLE social_group_invites (
  group_did   text NOT NULL,
  member_did  text NOT NULL,
  invited_by  text NOT NULL DEFAULT '',
  message     text NOT NULL DEFAULT '',
  created_at  double precision NOT NULL DEFAULT 0,
  expires_at  double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (group_did, member_did)
);
CREATE INDEX social_group_invites_member_idx ON social_group_invites (member_did);

CREATE TABLE social_join_requests (
  group_did   text NOT NULL,
  member_did  text NOT NULL,
  message     text NOT NULL DEFAULT '',
  created_at  double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (group_did, member_did)
);
CREATE INDEX social_join_requests_member_idx ON social_join_requests (member_did);

-- Groups that were deleted, by their own admins or their community's, for the community's admins
-- to look back on. Not a copy of the group: just what went, who removed it, under which right and why.
CREATE TABLE social_group_deletions (
  id            bigserial PRIMARY KEY,
  group_did     text NOT NULL,
  name          text NOT NULL DEFAULT '',
  community_id  text NOT NULL DEFAULT '',
  deleted_by    text NOT NULL,
  -- 'groupAdmin' or 'communityAdmin'
  deleted_as    text NOT NULL,
  reason        text NOT NULL DEFAULT '',
  deleted_at    double precision NOT NULL
);
CREATE INDEX social_group_deletions_community_idx ON social_group_deletions (community_id, deleted_at DESC);
