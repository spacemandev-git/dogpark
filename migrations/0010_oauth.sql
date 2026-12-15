-- The platform's one atproto OAuth client: its pending sign-ins and the sessions it holds.
-- Values are sealed with APP_SECRET before they are written (src/lib/server/atproto/seal.ts).

CREATE TABLE oauth_states (
  key         text PRIMARY KEY,
  value       text NOT NULL,
  expires_at  timestamptz NOT NULL
);

-- Swept of expired rows whenever a sign-in starts; the index keeps that cheap.
CREATE INDEX oauth_states_expires_idx ON oauth_states (expires_at);

CREATE TABLE oauth_sessions (
  did         text PRIMARY KEY,
  value       text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Accounts whose server refused the social permissions at their last sign-in. They can still sign
-- in, but the social API answers `SocialUnsupported` instead of asking them to sign in again for
-- permissions their server will not give. A later sign-in that is granted them deletes the row.
CREATE TABLE oauth_scope_refusals (
  did         text PRIMARY KEY,
  refused_at  timestamptz NOT NULL DEFAULT now()
);
