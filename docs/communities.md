# Communities: state machines, domains and limits

For whoever maintains `packages/communities` and the platform code around it
(`src/lib/server/platform`). What a community *is* is in CLAUDE.md; the contract is
`packages/communities/src/types.ts`. Tables are in `migrations/0200_communities.sql`.

Dog Park is free for every community, with every feature. There are no plans and no billing (what
had been built is in git at `845e9ef`); there is one set of limits, below.

## The service

`createCommunities({ db, platformHost, platformOrigin, now, log, selfHosted })` loads every
community, domain, group link and member handle into memory and answers the contract's
reads synchronously. Every write is one transaction, followed by a reload. The Postgres.js client
must use `transform: postgres.camel`. Added groups (per person) are updated in place rather than
reloaded.

A community's home group is the community: `homeOf(groupDid)` answers its community ID, and the API
must refuse to delete a group for which it is not null. `forgetGroup` never forgets a home group.

Errors are `CommunityError` with a stable `code` (`slug-taken`, `domain-taken`, `limit`,
`domains-disabled`, ...).

The app reaches all of this through `src/lib/server/platform/index.ts`: synchronous getters
`provisioner()`, `domains()`, `domainsEnabled()`, `domainTarget()`, `certificateCounts()` and
`afterCommunityChange(id)`, built once per communities service from this deployment's settings.

## Community status and provisioning

```
status:  provisioning ──> active <──> suspended
step:    made ─> group_created ─> handle_set ─> active
```

`create` makes the row (status `provisioning`, step `made`) and takes the slug forever
(`community_slugs` is never deleted from). One person may make `COMMUNITIES_PER_PERSON` (3), plus
whatever a site admin allowed them (`setAllowance`, `community_allowances.extra`). Every community
they still have counts, suspended ones too; a removed one frees a place, and its address stays
taken by nobody. Past that, `create` throws `limit` (`detail: { name: 'communities', limit, used }`) and
writes nothing. On a self-hosted install a site admin (`bySiteAdmin: true`) is not held to the
number.

`createProvisioner(service, { host, serviceDid })` then runs `advance(id)`, which takes a five-minute lease on the row and runs each remaining step:

| Step | Outside call | Retry safety |
| --- | --- | --- |
| made | `host.findGroup(key)`, else `host.createGroup({ key, ... })` | The key is stored before any call; a retry finds the group made under it |
| group_created | `host.setHandle(did, '<slug>.<platformHost>')` | Setting the same handle twice succeeds |
| handle_set | `host.putCommunityRecord(did, record or null)` | A put overwrites |

A failure stores `provision_error`, frees the lease and answers `{ state: 'failed', step }`; the
next `advance` resumes there. `pending()` lists what a periodic sweep should retry.

On this platform the host is the group host, through the gateway
(`packages/api/src/atproto/home-groups.ts`, wired in `src/lib/server/platform/provisioning-host.ts`):

- **made:** the home group is started under the address `home-<provision key>` (one label, the
  same on every retry), by the community's maker through their stored OAuth session, as a public
  group with an approval join policy. `findGroup` resolves that address on the group host first,
  so a retry after a crash finds the group instead of starting a second one. It is put in the
  social index at once.
- **group_created:** `org.atgrp.internal.updateGroupHandle` gives it `<slug>.<platformHost>`. The
  group host checks the name resolves to the group (`/.well-known/atproto-did`, which the
  community's host answers once the home group is known), and rate-limits handle changes (10 per
  5 minutes, 50 a day). The first address stays reserved on the group host.
- **handle_set:** the community record is written into the home group's repo with the founder's
  group token.

With the social space off, a step fails with that reason and is tried again later.

A crash inside the gateway's `createGroup` (the group made, but our service account not yet in
it) leaves a group `findGroup` cannot read: the step then fails with "exists but its setup did not
finish; an operator must finish or delete it". That needs a person.

**Background work** (`src/lib/server/platform/work.ts`, one scheduler started by
`hooks.server.ts` and stopped at shutdown; a job never overlaps itself and one failing does not
stop the others): provisioning sweep every minute (a failing community waits 1, 2, 4 ... up to 60
minutes), domain rechecks every 30 minutes and certificate refreshes every 10 (both only with
custom domains on), and an hourly delete of expired site sessions and hand-off codes.

**What a closed community answers** (`src/lib/server/platform/gate.ts`, applied in
`hooks.server.ts` to every request for a community's host): a suspended community answers 403 with
"<Name> is closed for now. Nothing in it has been deleted." (JSON `CommunitySuspended` under
`/api/`, `/media/`, `/map/`, `/xrpc/`), and one still being made is a 404 to everyone but its maker
and site admins (signed-out people may still reach `/login`, `/logout`, `/auth/*`).
`/.well-known/atproto-did` always answers, so the group host can check the handle.

Suspension keeps the step, so `restore` returns to `active` or `provisioning` as it was.

**Its groups are closed too, from every community's app**, not only on its own hosts: in a group of a
suspended community nobody is a member, holds a power or reads anything, whether through the API
(`isClosed` in `packages/api/src/domain/access.ts`) or a live view (`openGroupSql` in
`src/lib/server/social/db/access.ts`), and open views follow at once. A person can still leave one,
see it among their groups, and delete what they wrote. Nothing is deleted, and `restore` opens every
group as it was. Site admins' own pages read the communities, not the groups, and are unchanged.

## Hosts

`siteFor(host)`: the platform host and `www.` are the platform; `<label>.<platformHost>` is the
community with that slug (any deeper name is unknown); anything else is a verified custom domain.
Every verified domain answers as its community: a lower domain limit stops adding one, never one
that works. A domain that fails its rechecks simply stops answering. `primaryHost` is the primary
domain once verified **and** its certificate is issued, else the subdomain.

## Custom domains

`createDomains(service, { dns, certificates, target, ownDomains })`.

1. `add(id, input)` normalises the name (IDNA, no port or path) and refuses our own domains, IP
   addresses, single labels, special-use names, a host another community has verified, and going
   over `customDomains` (pending claims count). It answers the records to add: TXT
   `_dogpark-challenge.<host>` = `dogpark-verify=<token>`, and a CNAME to `target.cnames[0]` (or
   A/AAAA to `target.addresses` for an apex).
2. `verify(domainId)` needs both the token and the host pointing at us (its CNAME is one of ours,
   or every address it resolves to is ours). Any number of communities may hold a pending claim;
   the partial unique index on verified hosts decides a race. The first verified domain becomes
   primary, and only now is a certificate requested.
3. `refreshCertificate`, `makePrimary`, `remove` (gives up its certificate and wildcard).
4. `recheck()` from a timer, every 6 hours per domain. A miss counts when DNS answered without the
   token or the pointing, and also when DNS has not answered at all for a day since the last check
   (`DNS_UNAVAILABLE_GRACE_MS`). The domain is marked `failed` (stops answering, primary falls back
   to the subdomain) after 3 misses **and** at least 3 days since the first, and its certificates
   are given up. One success clears the count. A failed domain can be verified again, which asks
   for a new certificate, and counts toward the limit again.
5. **Sessions on the domain** (docs/custom-domains.md, "Sessions on a community's own domain")
   stop at the first miss and work again after a pass. Removing the domain, or its final failure,
   deletes them and the host's hand-off codes, and `remove` also lets go of member handles under it.

Certificates are an interface (`Certificates`: request, check, remove) with states `none`,
`pending`, `issued`, `failed`; `certificateMessage(state)` is what a person is told. Production
is Fly's certificate API (`src/lib/server/platform/certificates.ts`: `POST
/v1/apps/<app>/certificates/acme`, `GET` and `DELETE /v1/apps/<app>/certificates/<host>`, bounded
to 10 seconds and 256 KB, no redirects), with `FLY_CERTS_TOKEN` and `FLY_APP_NAME`. Without the
token custom domains are off: `domainsEnabled()` is false and `add` throws `domains-disabled`.
Where domains must point (`DomainTarget`) is read from Fly's own record for the platform host.

**Certificates cost the operator money** (about $0.10 a month for a domain, $1 for a wildcard)
and anyone can add a domain, so: a certificate is requested only once the domain is verified and
points at us; a wildcard only when an admin turns member handles on (`setUpHandles`, which notes
`wildcard_requested` before asking); and both are given up when the domain is removed, when
handles are turned off (`turnOffHandles`), or when the recheck finally fails. `remove(community)`
refuses (`conflict`) while any of its domains still holds a certificate: remove the domains first.
`counts()` (`certificateCounts()` in the app) says how many domain and wildcard certificates are
held in all, for /admin/communities.

### Member handles on a custom domain

For `name.their.domain` to resolve to a member, atproto handle resolution must reach us over
HTTPS at `https://name.their.domain/.well-known/atproto-did` (a DNS TXT per member is not
practical). So the community adds a wildcard: `*.their.domain` CNAME to our target, plus whatever
records the certificate provider needs for a wildcard certificate (a DNS-01 challenge CNAME on
Fly). `setUpHandles(domainId)` probes a random label and requests `*.their.domain`; when both work
the domain is `handles_ready`. Then `setMemberHandle(id, did, label)` stores the handle, the app
serves `handleFor(host)` at `/.well-known/atproto-did`, and the PDS is asked to change the
member's handle (the account itself stays under `.pack.`). A handle resolves while its domain is
verified; `turnOffHandles` deletes the handles under the domain.

A member takes one at `/account` (`src/lib/server/handles/`). The name is reserved and checked over
HTTPS first, so nobody ends up with a handle that does not resolve, and any refusal after that puts
back what they had. Changing a handle needs its own permission, `identity:handle`, which sign-in
never asks for: the person allows it once, for that one change, and its tokens are revoked right
after. When their account server will not give that permission, the name stays reserved and the page
says how to finish in that server's settings. Whatever the account server answers, the app keeps a new
handle (any handle, not only a community's) only once it resolves both ways, since anyone can run an
account server that says yes to any name. Two people whose rows name the same handle (one moving away,
or a false claim) are found by neither through it until one of them changes.

Handles are for members. Someone out of the home group for 20 minutes loses theirs
(`releaseFormerMembersHandles`, every 10 minutes), and `/account` then tells them that their handle
stopped working and offers another.

## Limits

`limits.ts` is the only place limits are written down. Every community has the same:

| | Hosted | Self-hosted (`SELF_HOSTED=1`) |
| --- | --- | --- |
| Members | no limit | no limit |
| Groups (besides home) | no limit | no limit |
| Media storage | 50 GB | no limit |
| Largest upload | 500 MB | 4 GB |
| Custom domains | 1, with member handles | 100 |
| Communities per person | 3, more if a site admin allows | the same, none for site admins |
| One person's files outside any community | 5 GB | no limit |

`null` is no limit everywhere: `check` answers `ok` without counting, warnings skip it. No
community shows a "Powered by Dog Park" line.

- A site admin's overrides (`setLimitOverrides`) replace any limit for one community, including
  putting a number on members or groups.
- `check` refuses only what is new: `used + adding > limit`. It never removes anything; a
  community over a lowered limit keeps every member, group and domain and is only stopped from
  adding more. `ok` carries a `warning` once the result reaches 80%.
- Where two requests could take the last place (joins, uploads, claiming groups), call
  `checkInTx(tx, ...)` inside the transaction that writes the row: it holds an advisory lock on
  that community's count until commit.
- Usage: members are counted live from `social_memberships` of the home group, leaving out holders
  of an `is_bot` role; storage is `social_media.size` of the community's groups (scope `group`,
  not `failed`); groups and domains from our own tables.
- Files in chats, and in groups no community here owns (a deleted community's, another
  deployment's), count against the person who sent them (`PERSONAL_STORAGE_BYTES`, checked by
  `requireFileRoom` in `packages/api`). Messages themselves are never limited. When a chat's last
  member leaves, its files are removed within the hour, and a file somebody attached but never
  posted is removed after two days (`src/lib/server/social/unused-files.ts`).
- Never limited: history, encrypted chat, push, RSVPs and check-in, adding outside groups
  (`NEVER_LIMITED`). The site lists these, so an entry is added only once the feature exists.
- A community somebody deleted still counts toward their three for 30 days (`community_slugs.taken_by`),
  even if they delete their account data meanwhile; the hourly housekeeping forgets who took it after
  that (`forgetOldMakers`).
- Slugs that could pass for Dog Park or Onion DAO are reserved: `RESERVED_SLUGS`, and any slug that
  contains `dogpark` or `oniondao` once its hyphens are taken out (`names.ts`).
- The custom domain limit is checked under a lock when a domain is added and again when a failed one is
  verified again. The wildcard certificate for member handles is asked for only once `*.<domain>`
  points here.
- On a self-hosted install there are no limits but a person's own 5 GB (`PERSONAL_STORAGE_BYTES`),
  and only site admins start communities unless `SELF_HOSTED_OPEN_START=1`.
- A certificate to give up is noted in `community_certificate_releases` with the change that makes it
  useless, and tried again every 10 minutes until Fly has deleted it: Fly bills it until then.

## Site admins (/admin/communities)

`src/lib/server/platform/admin.ts`, every action checked with `requireSiteAdmin` and written to
`admin_audit` (`community.suspend`, `.restore`, `.limits`, `.provision`, `.allowance`, `.approvals`): find a
community, see its usage, limits, domains and how its making went ("try again"), suspend (a reason
is required) and restore, set limits by hand, and let one person make more communities. The list
page shows how many domain and wildcard certificates are held in all.

A community's own runners at `/manage/<slug>` are written to the same log when they add, verify,
make primary or remove a domain, turn member handles on or off (`community.domain.*`), or delete the
community (`community.delete`). While a community is suspended they can look at that page but
change nothing on it.

## When a person deletes their account

`deleteAccountData` (`src/lib/server/account/profile.ts`) also calls `forgetPerson(did)`: the
outside groups they added to any community's app and their member handles go. So does what the
social index keeps about them (`deleteUser`): name, picture, public key, chat key backup, last
location, notifications and their settings, push devices. What they posted, joined and RSVPed to
stays, under their account's DID. Communities they made stay; they are their members' too.

## The public record

`lexicons/space/dogpark/community.json`, built by `record.ts`. A listed community's home group
publishes it at `space.dogpark.community/self`; it lists only groups whose own `listed` is true.
Each listed group publishes the same type naming the home group (`groupMembershipRecord`); another
deployment trusts the link only when both agree (`groupAgrees`). Unlisted and suspended
communities publish nothing. Call `provisioner.publishRecord(id)` after details or groups change.
