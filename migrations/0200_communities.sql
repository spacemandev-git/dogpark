-- Communities: the brand, hosts, limits and groups kept around each community's home group.
-- What a community is, and why it is a group, is in CLAUDE.md; the code is packages/communities.
--
-- People are named by DID only, with no foreign key to the account tables: those belong to another
-- area and may be rebuilt. Times are timestamptz; the package passes its own clock in, so tests
-- can move time.

-- Every slug ever taken. A slug stays here after its community is deleted, so it is never handed
-- to another community (old links, old handles and old records keep naming the first owner).
CREATE TABLE community_slugs (
  slug          text PRIMARY KEY,
  community_id  uuid NOT NULL,
  -- Who took it, so making and deleting communities does not get past the number each may make.
  taken_by      text,
  taken_at      timestamptz NOT NULL
);
CREATE INDEX community_slugs_taken_by_idx ON community_slugs (taken_by);

-- Icon versions are drawn from one sequence so a version is never repeated, even after an icon is
-- cleared and set again: caches keyed on it can be kept forever.
CREATE SEQUENCE community_icon_version_seq;

CREATE TABLE communities (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug              text NOT NULL UNIQUE REFERENCES community_slugs(slug),
  name              text NOT NULL,
  description       text NOT NULL DEFAULT '',
  accent            text NOT NULL,
  listed            boolean NOT NULL DEFAULT false,
  icon_version      integer NOT NULL DEFAULT 0,
  status            text NOT NULL DEFAULT 'provisioning'
                    CHECK (status IN ('provisioning', 'active', 'suspended')),
  -- Where provisioning stands (docs/communities.md). 'active' once finished; suspension does not
  -- change it, so a restore knows whether to resume provisioning or go back to active.
  provision_step    text NOT NULL DEFAULT 'made'
                    CHECK (provision_step IN ('made', 'group_created', 'handle_set', 'active')),
  -- The key the group host was asked to make the home group under, so a retry finds that group
  -- instead of making a second one.
  provision_key     text NOT NULL,
  -- One advance at a time: an advance takes the lease, does the outside calls, then clears it.
  provision_lease   timestamptz,
  provision_error   text NOT NULL DEFAULT '',
  home_group_did    text UNIQUE,
  -- A site admin's limits for this community, over everyone's: {"storageBytes": 107374182400}.
  -- A key that is present wins; null there means no limit.
  limit_overrides   jsonb NOT NULL DEFAULT '{}',
  created_by        text NOT NULL,
  created_at        timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL,
  suspended_at      timestamptz,
  CHECK (status <> 'active' OR home_group_did IS NOT NULL)
);
CREATE INDEX communities_created_by_idx ON communities (created_by);

-- Stored like member avatars: small, already resized by the app, served from the database.
CREATE TABLE community_icons (
  community_id  uuid PRIMARY KEY REFERENCES communities(id) ON DELETE CASCADE,
  content_type  text NOT NULL,
  bytes         bytea NOT NULL,
  width         integer NOT NULL,
  height        integer NOT NULL,
  updated_at    timestamptz NOT NULL
);

-- The groups that belong to a community, its home group included. A group belongs to at most one.
CREATE TABLE community_groups (
  group_did     text PRIMARY KEY,
  community_id  uuid NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  is_home       boolean NOT NULL DEFAULT false,
  claimed_at    timestamptz NOT NULL
);
CREATE INDEX community_groups_community_idx ON community_groups (community_id);

-- Outside groups a person added to a community's app. Never limited.
CREATE TABLE community_added_groups (
  community_id  uuid NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  member_did    text NOT NULL,
  group_did     text NOT NULL,
  added_at      timestamptz NOT NULL,
  PRIMARY KEY (community_id, member_did, group_did)
);
CREATE INDEX community_added_groups_group_idx ON community_added_groups (group_did, member_did);

-- Custom domains. Any number of communities may hold a pending claim on one host (a squatter must
-- not block the owner); only one may have it verified, which the partial unique index enforces.
CREATE TABLE community_domains (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id      uuid NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  host              text NOT NULL,
  token             text NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
  is_primary        boolean NOT NULL DEFAULT false,
  -- What the certificate provider last said: none, pending, issued, failed.
  cert_status       text NOT NULL DEFAULT 'none',
  cert_detail       text NOT NULL DEFAULT '',
  -- Whether a wildcard certificate for `*.<host>` was asked for (member handles turned on), and
  -- whether `*.<host>` points at us and that certificate is issued, so handles can be given.
  wildcard_requested boolean NOT NULL DEFAULT false,
  handles_ready     boolean NOT NULL DEFAULT false,
  misses            integer NOT NULL DEFAULT 0,
  failing_since     timestamptz,
  last_checked_at   timestamptz,
  verified_at       timestamptz,
  created_at        timestamptz NOT NULL,
  UNIQUE (community_id, host),
  CHECK (NOT is_primary OR status = 'verified')
);
CREATE UNIQUE INDEX community_domains_verified_host ON community_domains (host) WHERE status = 'verified';
CREATE UNIQUE INDEX community_domains_one_primary ON community_domains (community_id) WHERE is_primary;

-- Certificates to give up (`club.example.org`, `*.club.example.org`). The operator pays for each one
-- until the provider has deleted it, so a hostname stays here until it says it has.
CREATE TABLE community_certificate_releases (
  host          text PRIMARY KEY,
  since         timestamptz NOT NULL
);

-- Member handles under a community's own domain: `<label>.<domain host>` -> DID. One per person
-- per community. They resolve while the domain is verified and set up for handles.
CREATE TABLE community_handles (
  handle        text PRIMARY KEY,
  community_id  uuid NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  member_did    text NOT NULL,
  created_at    timestamptz NOT NULL,
  UNIQUE (community_id, member_did)
);

-- More communities for one person than everyone may make, granted by a site admin.
CREATE TABLE community_allowances (
  did           text PRIMARY KEY,
  extra         integer NOT NULL CHECK (extra >= 0),
  updated_at    timestamptz NOT NULL
);
