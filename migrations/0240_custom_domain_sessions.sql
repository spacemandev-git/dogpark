-- A session made on a community's own domain names the domain row it was made under, and is good
-- only while that row is the verified one and its last recheck passed (`core/sessions.ts`). A later
-- claim of the same name is a new row, so it never brings an old session back. Removing the domain
-- deletes its sessions with it; a failed recheck deletes them by host (`domains.ts`).
--
-- Existing sessions on a verified domain are given its row, so nobody is signed out. A session on a
-- custom host with no verified row was already refused, and stays so.

ALTER TABLE sessions ADD COLUMN domain_id uuid REFERENCES community_domains(id) ON DELETE CASCADE;

UPDATE sessions s SET domain_id = d.id
  FROM community_domains d
 WHERE d.host = s.host AND d.status = 'verified';

CREATE INDEX sessions_domain_idx ON sessions (domain_id) WHERE domain_id IS NOT NULL;
CREATE INDEX sessions_host_idx ON sessions (host);
