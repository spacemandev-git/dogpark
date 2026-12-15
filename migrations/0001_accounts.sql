-- Accounts, browser sessions, the sign-in hand-off and the site admins' audit log.
--
-- An account is one atproto DID that has signed in here. It is a person's everywhere: every
-- community's app shows the same account, and nothing in this file belongs to a community.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  did                 text NOT NULL UNIQUE,
  -- What the account's PDS and DID document said at the last sign-in. NULL handle: it no longer
  -- resolves both ways.
  handle              text,
  pds_url             text,
  issuer              text,
  -- Lowercase. `email_verified` is true only when an issuer we trust said it is confirmed.
  email               text,
  email_verified      boolean NOT NULL DEFAULT false,

  name                text NOT NULL DEFAULT '',
  bio                 text,
  -- 0: no picture. Bumped on every change, and never back to a number used before
  -- (`avatar_version_max`), because `/avatars/<id>?v=<n>` is cached as immutable.
  avatar_version      integer NOT NULL DEFAULT 0,
  avatar_version_max  integer NOT NULL DEFAULT 0,

  is_site_admin       boolean NOT NULL DEFAULT false,
  is_suspended        boolean NOT NULL DEFAULT false,
  suspended_at        timestamptz,
  suspended_by        uuid REFERENCES accounts(id) ON DELETE SET NULL,
  suspend_reason      text,

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  last_login_at       timestamptz,

  CONSTRAINT accounts_email_lowercase CHECK (email IS NULL OR email = lower(email)),
  CONSTRAINT accounts_did_shape CHECK (did ~ '^did:[a-z]+:[A-Za-z0-9._:%-]+$'),
  CONSTRAINT accounts_suspension CHECK (is_suspended = (suspended_at IS NOT NULL))
);

CREATE INDEX accounts_email_idx ON accounts (email);
CREATE INDEX accounts_handle_idx ON accounts (lower(handle));
CREATE INDEX accounts_created_idx ON accounts (created_at DESC);

-- An account's picture, already resized: a few tens of KB, so it lives beside the row.
CREATE TABLE account_avatars (
  account_id    uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  content_type  text NOT NULL,
  bytes         bytea NOT NULL,
  width         integer NOT NULL,
  height        integer NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Browser sessions. Only the SHA-256 of the cookie's token is stored. `host` is the one host the
-- cookie was set for (the platform's, or one of a community's): a session is good there only.
CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  host          text NOT NULL,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);

CREATE INDEX sessions_account_idx ON sessions (account_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- The platform hands a signed-in person to a community's host with one of these: single use,
-- good for a minute, for one host, and only in the browser whose binding hashes to
-- `binding_hash`. Only the SHA-256 of the code is stored.
CREATE TABLE handoff_codes (
  code_hash     text PRIMARY KEY,
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  host          text NOT NULL,
  binding_hash  text NOT NULL,
  return_to     text NOT NULL,
  expires_at    timestamptz NOT NULL
);

CREATE INDEX handoff_codes_expires_idx ON handoff_codes (expires_at);

-- What site admins did, and to whom. Written in the transaction of the change it describes.
CREATE TABLE admin_audit (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id           uuid REFERENCES accounts(id) ON DELETE SET NULL,
  action             text NOT NULL,
  target_account_id  uuid REFERENCES accounts(id) ON DELETE SET NULL,
  detail             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_audit_created_idx ON admin_audit (created_at DESC);
CREATE INDEX admin_audit_target_idx ON admin_audit (target_account_id, created_at DESC);
