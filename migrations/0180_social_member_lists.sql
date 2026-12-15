-- Member lists that hold up at any size, and what the reconciler last saw of each space.
--
-- A member list is read a page at a time, in one order everywhere (the live view, the API's pages,
-- search): those who run the group first, then holders of other powers, then holders of other
-- roles that are not the default, then everyone else, each by name. So each membership keeps where
-- it falls in that order (`rank`) and the name it sorts and is searched by, and one index walks a
-- group's members in that order. They are kept by the triggers below whatever writes the rows (a
-- route, the reconciler, a cascade), so no writer can forget them. Nothing in rows.ts carries them:
-- they are the list's, not the membership's.
--
-- rank: 0 holds `admin` or a role with `manageGroup`; 1 holds a role with any other power; 2 holds
-- a role that is not the default; 3 everyone else; 9 holds a bot role (never listed). A role named
-- in `roles` that the index does not hold counts for nothing until it arrives.

CREATE OR REPLACE FUNCTION social_member_rank(g text, ids text[]) RETURNS smallint
LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN bool_or(r.is_bot) THEN 9
           WHEN bool_or(r.role_id = 'admin' OR 'manageGroup' = ANY (r.power_names)) THEN 0
           WHEN bool_or(cardinality(r.power_names) > 0) THEN 1
           WHEN bool_or(NOT r.is_default) THEN 2
           ELSE 3
         END::smallint
    FROM social_roles r
   WHERE r.group_did = g AND r.role_id = ANY (ids)
$$;

-- What a person is sorted and found by: their name, or their handle without one; and both.
CREATE OR REPLACE FUNCTION social_sort_name(display_name text, handle text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT lower(coalesce(nullif(display_name, ''), handle)) $$;
CREATE OR REPLACE FUNCTION social_search_text(display_name text, handle text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT lower(display_name) || ' ' || lower(handle) $$;

-- "C": byte order, the order JavaScript compares strings in, so the in-memory index and every
-- client agree with Postgres on where a page ends.
ALTER TABLE social_memberships
  ADD COLUMN rank smallint NOT NULL DEFAULT 3,
  ADD COLUMN sort_name text COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN search_text text NOT NULL DEFAULT '';

CREATE INDEX social_memberships_list_idx ON social_memberships (group_did, rank, sort_name, member_did COLLATE "C");

CREATE OR REPLACE FUNCTION social_membership_listed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  u record;
BEGIN
  NEW.rank := social_member_rank(NEW.group_did, social_json_strings(NEW.roles));
  IF TG_OP = 'INSERT' OR NEW.member_did IS DISTINCT FROM OLD.member_did THEN
    SELECT display_name, handle INTO u FROM social_users WHERE did = NEW.member_did;
    IF FOUND THEN
      NEW.sort_name := social_sort_name(u.display_name, u.handle);
      NEW.search_text := social_search_text(u.display_name, u.handle);
    ELSE
      NEW.sort_name := '';
      NEW.search_text := '';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER social_membership_listed BEFORE INSERT OR UPDATE OF roles, member_did, group_did ON social_memberships
  FOR EACH ROW EXECUTE FUNCTION social_membership_listed();

-- A role written or removed moves the members who hold it.
CREATE OR REPLACE FUNCTION social_role_reranks() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  g text;
  id text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    g := OLD.group_did;
    id := OLD.role_id;
  ELSE
    g := NEW.group_did;
    id := NEW.role_id;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.is_bot = OLD.is_bot AND NEW.is_default = OLD.is_default AND NEW.power_names = OLD.power_names THEN
    RETURN NULL;
  END IF;
  UPDATE social_memberships m SET rank = social_member_rank(m.group_did, m.role_ids)
   WHERE m.group_did = g AND id = ANY (m.role_ids) AND m.rank <> social_member_rank(m.group_did, m.role_ids);
  RETURN NULL;
END
$$;
CREATE TRIGGER social_role_reranks AFTER INSERT OR UPDATE OR DELETE ON social_roles
  FOR EACH ROW EXECUTE FUNCTION social_role_reranks();

-- A person renamed moves in every list they are in.
CREATE OR REPLACE FUNCTION social_user_renames() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE social_memberships m
     SET sort_name = social_sort_name(NEW.display_name, NEW.handle), search_text = social_search_text(NEW.display_name, NEW.handle)
   WHERE m.member_did = NEW.did
     AND (m.sort_name, m.search_text) IS DISTINCT FROM (social_sort_name(NEW.display_name, NEW.handle), social_search_text(NEW.display_name, NEW.handle));
  RETURN NULL;
END
$$;
CREATE TRIGGER social_user_renames AFTER INSERT OR UPDATE OF display_name, handle ON social_users
  FOR EACH ROW EXECUTE FUNCTION social_user_renames();

-- Rows that existed before this migration.
UPDATE social_memberships m SET rank = social_member_rank(m.group_did, m.role_ids);
UPDATE social_memberships m
   SET sort_name = social_sort_name(u.display_name, u.handle), search_text = social_search_text(u.display_name, u.handle)
  FROM social_users u WHERE u.did = m.member_did;

-- What the reconciler last saw, so a restart does not read every group again. One row per space it
-- has read (`key` is the space's URI; `rev` the space's revision taken just before that read began),
-- and one per group for its last full read (`key` is the group's DID, `rev` empty). Only the
-- reconciler reads or writes these; nothing live watches them.
CREATE TABLE social_sync_marks (
  key        text PRIMARY KEY,
  group_did  text NOT NULL,
  rev        text NOT NULL DEFAULT '',
  at         double precision NOT NULL DEFAULT 0
);
CREATE INDEX social_sync_marks_group_idx ON social_sync_marks (group_did);
