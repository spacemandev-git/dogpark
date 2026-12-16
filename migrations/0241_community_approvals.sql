-- Whether the people who run a community may say yes to requests for an account from countries
-- sign-up is not open to (`src/lib/server/signup/requests.ts`). Off for every community, the
-- existing ones included, until a site admin switches it on at /admin/communities; until then
-- that community's requests are the site admins' to answer.

ALTER TABLE communities ADD COLUMN approves_signups boolean NOT NULL DEFAULT false;

-- Approvals are counted per day from these rows (`decide`).
CREATE INDEX signup_requests_approved_idx ON signup_requests (decided_at, community_id) WHERE status = 'approved';
