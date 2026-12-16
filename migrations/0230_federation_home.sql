-- Members of other deployments who use groups here through their own app (docs/federation.md), and
-- the site admins' blocks (/admin/federation). Only what the home side needs: who they are, which app
-- they came from, the terms they accepted and when they were here. Their sessions are in memory.

CREATE TABLE federation_people (
  did            text PRIMARY KEY,
  -- As it resolved both ways when they came; their DID when it did not.
  handle         text NOT NULL DEFAULT '',
  -- What their app said to call them, plain text, at most 64 characters.
  display_name   text NOT NULL DEFAULT '',
  -- Their app, did:web of its host, as they said.
  app            text NOT NULL DEFAULT '',
  -- The host of their account server, from their DID document.
  pds_host       text NOT NULL DEFAULT '',
  -- The version of our terms they accepted; NULL where this server has none.
  terms_version  text,
  first_seen     timestamptz NOT NULL DEFAULT now(),
  last_seen      timestamptz NOT NULL DEFAULT now(),
  blocked_at     timestamptz,
  blocked_by     uuid REFERENCES accounts(id) ON DELETE SET NULL
);
CREATE INDEX federation_people_seen_idx ON federation_people (last_seen DESC);

-- Everyone whose account server is this host, or a name under it, is kept out.
CREATE TABLE federation_blocked_hosts (
  host        text PRIMARY KEY,
  blocked_at  timestamptz NOT NULL DEFAULT now(),
  blocked_by  uuid REFERENCES accounts(id) ON DELETE SET NULL
);
