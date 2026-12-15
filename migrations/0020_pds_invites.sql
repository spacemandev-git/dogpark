-- Invite codes for our PDS, for an install whose PDS is closed to open sign-up. The PDS keeps the
-- codes and their uses; this keeps who made a code and why, which the PDS has nowhere to put.

CREATE TABLE pds_invites (
  code          text PRIMARY KEY,
  use_count     integer NOT NULL CHECK (use_count >= 1),
  note          text,
  created_by    uuid REFERENCES accounts(id) ON DELETE SET NULL,
  disabled_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX pds_invites_created_idx ON pds_invites (created_at DESC);
