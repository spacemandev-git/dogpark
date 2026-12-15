-- `social_json_strings` keeps the good strings of an array that has one bad element.
--
-- The version in 0100 parsed the whole document as `jsonb`, which refuses some JSON that is valid
-- (a `\u0000` escape, a lone surrogate such as `\ud800`, a number past numeric's range), and then
-- listed nothing at all. The earlier implementation's rule (JSON.parse, keep the strings) keeps
-- every other string of such an array, so a member whose `roles` names one odd string lost every
-- role, and a role with one odd power lost every power.
--
-- This version parses as `json`, which checks the syntax only and so accepts all of the above,
-- and converts each string element to text on its own: an element text cannot hold (the `\u0000`
-- or the lone surrogate) is skipped, as a non-string element always was. Anything that is not a
-- JSON array still lists nothing.
--
-- It is marked PARALLEL UNSAFE, which 0100's should have been: an EXCEPTION block starts a
-- subtransaction, which a parallel worker may not. Nothing queries the function directly (only the
-- generated columns call it, on write), so this changes no plan.
--
-- The generated columns built on it (`social_roles.power_names`, `social_memberships.role_ids`,
-- `social_channels.read_role_ids`, `social_events.host_dids`) are STORED: Postgres computed them
-- when each row was written and does not compute them again because the function changed. So the
-- rows whose stored value differs from what the new function gives are rewritten below (an UPDATE
-- recomputes a row's generated columns). The tables have no triggers, so setting a column to
-- itself changes nothing else. Only rows with such an element can differ, so on a database
-- without any this updates nothing.

CREATE OR REPLACE FUNCTION social_json_strings(doc text) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE PARALLEL UNSAFE AS $$
DECLARE
  parsed json;
  element json;
  value text;
  out text[] := '{}';
BEGIN
  IF doc IS NULL OR doc = '' THEN
    RETURN out;
  END IF;
  BEGIN
    parsed := doc::json;
  EXCEPTION WHEN others THEN
    RETURN out;
  END;
  IF json_typeof(parsed) <> 'array' THEN
    RETURN out;
  END IF;
  FOR element IN SELECT e FROM json_array_elements(parsed) AS t(e) LOOP
    CONTINUE WHEN json_typeof(element) <> 'string';
    BEGIN
      value := element #>> '{}';
    EXCEPTION WHEN others THEN
      CONTINUE;
    END;
    out := out || value;
  END LOOP;
  RETURN out;
END
$$;

UPDATE social_roles SET powers = powers WHERE power_names IS DISTINCT FROM social_json_strings(powers);
UPDATE social_memberships SET roles = roles WHERE role_ids IS DISTINCT FROM social_json_strings(roles);
UPDATE social_channels SET read_roles = read_roles WHERE read_role_ids IS DISTINCT FROM social_json_strings(read_roles);
UPDATE social_events SET hosts = hosts WHERE host_dids IS DISTINCT FROM social_json_strings(hosts);
