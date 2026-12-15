-- The social space: end-to-end encrypted chats. The server holds ciphertext and sealed keys
-- only. Every row here is app-private and cannot be rebuilt from atproto; back it up.
-- The rules every social migration follows are at the top of 0100_social_groups.sql.
--
-- Every row below a chat is written by a client call that has found the chat first, so each
-- one goes with its chat.

CREATE TABLE social_chats (
  id               text PRIMARY KEY,
  kind             text NOT NULL DEFAULT '',
  title            text NOT NULL DEFAULT '',
  created_by       text NOT NULL DEFAULT '',
  created_at       double precision NOT NULL DEFAULT 0,
  key_epoch        integer NOT NULL DEFAULT 1,
  -- Maintained by the hub: the newest message's `seq` (`nextChatSeq`).
  message_seq      integer NOT NULL DEFAULT 0,
  last_message_at  double precision NOT NULL DEFAULT 0,
  keyed_epoch      integer NOT NULL DEFAULT 0
);

-- One direct message per pair of people. The ID of a `dm-` chat already names its pair
-- (`dmChatId`), so this is the same rule held a second way, and a lookup by pair.
CREATE TABLE social_dm_index (
  pair_key  text PRIMARY KEY,
  chat_id   text NOT NULL UNIQUE REFERENCES social_chats (id) ON DELETE CASCADE
);

CREATE TABLE social_chat_members (
  chat_id        text NOT NULL REFERENCES social_chats (id) ON DELETE CASCADE,
  member_did     text NOT NULL,
  role           text NOT NULL DEFAULT '',
  added_by       text NOT NULL DEFAULT '',
  joined_at      double precision NOT NULL DEFAULT 0,
  joined_seq     integer NOT NULL DEFAULT 0,
  last_read_seq  integer NOT NULL DEFAULT 0,
  muted          boolean NOT NULL DEFAULT false,
  PRIMARY KEY (chat_id, member_did)
);
CREATE INDEX social_chat_members_member_idx ON social_chat_members (member_did);

-- A key is sealed only to someone in the chat, and taking someone out of a chat takes every key
-- sealed to them in it, so the views stop serving them keys. The foreign key does that second
-- part: deleting the member row deletes their keys. Deferred, so members and keys can be written
-- in either order inside one transaction.
CREATE TABLE social_chat_keys (
  chat_id        text NOT NULL,
  epoch          integer NOT NULL,
  recipient_did  text NOT NULL,
  wrapped_key    text NOT NULL DEFAULT '',
  wrapped_by     text NOT NULL DEFAULT '',
  PRIMARY KEY (chat_id, epoch, recipient_did),
  FOREIGN KEY (chat_id, recipient_did) REFERENCES social_chat_members (chat_id, member_did)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX social_chat_keys_recipient_idx ON social_chat_keys (recipient_did);

-- The primary key is the paging walk: a chat's newest messages by `seq`.
CREATE TABLE social_chat_messages (
  chat_id     text NOT NULL REFERENCES social_chats (id) ON DELETE CASCADE,
  seq         integer NOT NULL,
  sender_did  text NOT NULL DEFAULT '',
  epoch       integer NOT NULL DEFAULT 0,
  nonce       text NOT NULL DEFAULT '',
  ciphertext  text NOT NULL DEFAULT '',
  created_at  double precision NOT NULL DEFAULT 0,
  deleted     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (chat_id, seq)
);

-- De-duplicates a retried send: the client's ID for a send, and the `seq` it landed at. Never
-- handed to anyone. A retry comes within moments, so rows older than a day may be swept.
CREATE TABLE social_chat_sends (
  chat_id     text NOT NULL REFERENCES social_chats (id) ON DELETE CASCADE,
  sender_did  text NOT NULL,
  client_id   text NOT NULL,
  seq         integer NOT NULL,
  at          double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, sender_did, client_id)
);
CREATE INDEX social_chat_sends_at_idx ON social_chat_sends (at);

-- How many chats one person started, and how many people they named, in the hour from
-- `window_start`. Rows older than a day may be swept.
CREATE TABLE social_chat_quota (
  did           text PRIMARY KEY,
  window_start  double precision NOT NULL DEFAULT 0,
  chats         integer NOT NULL DEFAULT 0,
  people        integer NOT NULL DEFAULT 0
);
