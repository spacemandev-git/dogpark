-- Which epoch's key a group chat's title is encrypted with.
--
-- Only an owner or admin may rename a chat, but the title is sealed with the chat's key, and any
-- member may supply a new key after someone leaves (`rekey_chat`). Until now that member also
-- re-encrypted the title, so they could put any title, or an unreadable one, in its place. Now an
-- ordinary member's new key leaves the title as it was, and this column says which key opens it.
-- 0 reads as `keyed_epoch`, which is what every existing row's title is under.

ALTER TABLE social_chats ADD COLUMN title_epoch integer NOT NULL DEFAULT 0;
