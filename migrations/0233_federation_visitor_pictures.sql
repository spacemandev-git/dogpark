-- A visitor's picture is a path here of at most 1 KB (`/api/embed/image?url=…`, encoded); before,
-- one could be about 30 KB, and the index holds every user row in memory. Longer ones kept from
-- members of other deployments are dropped: their next sign-in sends it again, kept if it fits.
-- A person with an account here is never one of them. Safe to run again.

UPDATE social_users u
SET avatar_url = ''
WHERE length(u.avatar_url) > 1024
  AND EXISTS (SELECT 1 FROM federation_people p WHERE p.did = u.did)
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.did = u.did);
