-- Groups of other deployments that a person added to an app here, and which version of each
-- deployment's terms they agreed to (docs/federation.md). Nothing of those groups' content is kept:
-- the app asks their home each time. Both go with the person's account here.

CREATE TABLE federation_groups (
  member_did      text NOT NULL REFERENCES accounts(did) ON DELETE CASCADE,
  -- The community whose app it was added in; '' for the platform's own.
  scope           text NOT NULL,
  -- The home's host, where every request about the group goes.
  home            text NOT NULL,
  group_did       text NOT NULL,
  -- As the home last said. The picture is a path on this app, never another server's address.
  handle          text NOT NULL,
  name            text NOT NULL,
  avatar          text NOT NULL DEFAULT '',
  community_host  text,
  community_name  text,
  added_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_did, scope, group_did)
);
CREATE INDEX federation_groups_group_idx ON federation_groups (home, group_did);

CREATE TABLE federation_terms (
  member_did   text NOT NULL REFERENCES accounts(did) ON DELETE CASCADE,
  home         text NOT NULL,
  -- Compared as a whole, never parsed.
  version      text NOT NULL,
  accepted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_did, home)
);
