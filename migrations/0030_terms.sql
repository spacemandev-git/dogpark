-- Which version of the operator's terms the account accepted, and when. The version is the date at
-- the top of /terms (src/lib/platform/operator.ts). NULL: not asked yet, or a self-hosted install,
-- which has no terms of ours.

ALTER TABLE accounts ADD COLUMN terms_version text;
ALTER TABLE accounts ADD COLUMN terms_accepted_at timestamptz;

ALTER TABLE accounts ADD CONSTRAINT accounts_terms
  CHECK ((terms_version IS NULL) = (terms_accepted_at IS NULL));
