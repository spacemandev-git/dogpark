# Scale: how it is measured, and where the next limits are

Dog Park promises every community unlimited members and groups. This page says how that is
checked, what the last measurement found, and what gives out next.

## Method

`bun scripts/scale.ts` (add `--keep` to keep the database) builds a database `dogpark_scale` on
the local Postgres (`bun run db:up`), migrates it, and fills it by SQL. It holds:

- 40,000 people;
- one group of 20,000 members (3 admins, 12 moderators);
- 2,000 groups of 10;
- four roles per group;
- the service account in every group.

It then loads the real Postgres index (`src/lib/server/social/index`) and the API on the
in-memory gateway, and times what people do:

- opening the member list (the live `group_members` view);
- paging it to the end, and searching it;
- people search;
- the community's group list.

It also runs one reconciler sweep after a first one has brought everything in line. A counting
gateway turns each gateway call into the requests the live gateway would make to the group host
and PDSes, by its rules:

- reading a space is a writer listing plus one listing per writer;
- a credential (two requests) lasts ten minutes;
- a revision check is one `listWriters`.

The script prints a table. It is not part of `bun test`: it takes about half a minute and needs
the database. It drops the database when done.

## Last measurement (2026-12-15, a laptop, local Postgres)

| | Before | After |
| --- | --- | --- |
| Opening the member list of 20,000 (live view) | 20,001 rows, 4.4 MiB, 38 ms; 38 ms per viewer per change | 51 rows, 12 KiB, 1.6 ms; 0.5 ms per viewer per change |
| One page of members (HTTP) | n/a | 50: 9 KiB, 3 ms. Paging all 20,000 in pages of 100: 201 pages, slowest 2.8 ms |
| Searching the member list | in the browser, over rows already sent | by name or handle on the server: 5–9 ms |
| People search (community / the large group) | 12 / 7 ms | 9 / 8 ms |
| `/api/community/groups`, 100 groups | 3 ms | 15 ms (admins are now a query per group, at most 20 each) |
| Index loaded (40,000 people, 42,001 memberships) | 63 ms, heap +73 MB | 73 ms, heap +73 MB |
| An idle sweep of 2,001 groups | every 5 min: 90,046 requests, 92,006 records read | every 30 min: 24,012 requests (8,004 revision checks), 0 records read |
| Full reads | every group, every sweep | each group once a day, spread evenly: about 2,000 requests per sweep at this size |

Per hour, the reconciler goes from about 1.1 million requests to about 50,000.

## The member list

- One order everywhere: those who run the group, then holders of other powers, then of other
  roles, then everyone else, each by name. Migration 0180 keeps `rank`, `sort_name` and
  `search_text` on each membership by trigger, under one index.
- The live view `group_members [groupDid, limit]` is the head of that list plus the viewer's
  own row.
- `GET /api/groups/:did/members?q&after&limit` pages after a member's DID. If that member has
  left, it answers 409, and the client continues after the row before.
- Counts come from `member_count`, a maintained counter.

## The reconciler

- Each space's revision on the group host is asked before the space is read (`listWriters`
  after the last revision kept: one request when nothing moved). It is kept in
  `social_sync_marks` once the read finished, so a restart resumes.
- A sweep reads only the spaces whose revision moved.
- Notices stay the fast path. A lapsed registration's notice (`registrationExpired`) now also
  reads the space.
- The host does not move a revision for every kind of change: policy changes, spaces made or
  deleted, a new handle, or a PDS that stopped retrying. So every group still gets a full read
  once a day.

## The next limits, roughly where

- **The index's memory.** The in-memory copy holds every user, membership, role and setting:
  about 0.8 KB per row here (73 MB for 90,000 rows). At about a million memberships that is
  around 1 GB on one machine. This is the first wall.
- **A change to a large group's members space** reads the whole space again: one listing per
  writer, so about 20,000 requests for the large group. This happens on every join or role
  change there, and on its daily full read. Reading only the repos `listWriters` names would fix
  it. It needs a gateway read of chosen repos and a group pass that merges.
- **Revision checks** cost three requests per space per sweep (about 4 spaces per group). At
  10,000 groups an idle sweep is about 120,000 requests. The next step is fewer spaces checked,
  or a longer interval.
- **Fan-outs to every member.** A new event notifies every member, and deleting a group tells
  every member, in one request. At 20,000 members that is 20,000 notification rows and pushes at
  once.
- **Unbounded per-container views:** `event_rsvps` and `group_join_requests` have no page.
- **Scans of every group:** the reminder sweep (every minute, every group's events and RSVPs),
  finding a group by handle, and `rankGroups` all walk `allGroups()`.
