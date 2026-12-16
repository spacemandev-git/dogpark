-- People who asked for an account from a country sign-up is not open to (SIGNUP_COUNTRIES), and
-- what was decided (src/lib/server/signup/requests.ts). No account exists until somebody who runs
-- the community says yes. The address they asked from is not kept, only its country.

CREATE TABLE signup_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- In the person's own link, the only way to see or use the answer. Kept as it is, because the
  -- message that says yes carries the link, and the code a hash would protect is in this row too.
  token         text NOT NULL UNIQUE,
  -- The community they came from, whose admins decide. NULL: they came to the platform itself, and
  -- site admins do.
  community_id  uuid REFERENCES communities(id) ON DELETE CASCADE,
  name          text NOT NULL,
  -- Only to write to them when they are let in, so it goes once somebody has decided.
  email         text,
  note          text NOT NULL,
  -- ISO 3166, two letters; 'ZZ' when the list does not know the address.
  country       text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  -- The PDS's single-use code, made when somebody said yes.
  invite_code   text,
  decided_by    uuid REFERENCES accounts(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'pending' OR email IS NULL),
  CHECK ((status = 'approved') = (invite_code IS NOT NULL)),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX signup_requests_pending_idx ON signup_requests (community_id, created_at) WHERE status = 'pending';
