# Deploy runbook

How dogpark.space runs on Fly.io, how to set it up the first time, and how to ship, roll back and
cut over from the old site. Deploys are run by the owner (CLAUDE.md), with `scripts/deploy.ts`.

| Fly app | What | Config | Details |
| --- | --- | --- | --- |
| `dogpark-web` | This app, at the host of `PUBLIC_URL` in `fly.toml` (the apex also gets `www`) | `fly.toml`, `Dockerfile` | below |
| `dogpark-db` | Postgres, one node, unmanaged (`fly postgres`) | made by `fly postgres create` | `infra/postgres/README.md` |
| `dogpark-pds` | Our PDS, `pds.dogpark.space`, handles `*.dogpark.space` | `infra/pds/` | `infra/pds/README.md` |
| `dogpark-groups` | The group host, `groups.dogpark.space`, groups at `*.groups.dogpark.space` (the social space) | `infra/groups/` | `infra/groups/README.md` |
| Tigris bucket `dogpark-media` | The social space's uploaded media, private, attached to `dogpark-web` | made by `fly storage create` | "The social space" below |

All four apps are in `iad` and each runs exactly one machine. The web app must stay at one while
the social space is on (the comment at the top of `fly.toml` says why); the PDS and the group
host keep their data on one volume and must never run twice.

`bun scripts/deploy.ts` is a dry run: it runs read-only checks (flyctl logged in, secrets present
and well-formed, the three `fly.toml` files, the Bun and group host pins, what DNS answers) and
prints every command a step would run, with what it does. `--execute <step>` runs one step for
real. Every command that creates something is skipped when the thing exists, so running a step
again is safe. The steps are `postgres`, `pds`, `accounts`, `lexicons`, `groups`, `bucket` and
`web`.

## Where things stand

**The site is at `https://dogpark.space`** since 15 December 2026 (cutover, step 8, steps 4 to 6).
The apex A/AAAA records point at `dogpark-web`, `www` (a CNAME to the apex) and `test` answer
with a 308 to the apex (`hooks.server.ts`), and the apex and `www` certificates are issued. The
PDS's and the group host's home and logo links point at the apex. What is still open:

- The final legacy import (step 3) was skipped at cutover: anything done on the old site after
  10 December is not here yet. Run it when ready (`docs/legacy-import.md`); it only writes what
  changed.
- Step 7 (the old site read only on a Railway domain, `LEGACY_SITE_URL`) and step 8 (TTLs).
- Retiring the trial address: once nobody needs the redirect, delete the `test` record,
  `fly certs remove test.dogpark.space -a dogpark-web`, and take the trial address out of
  `PDS_OAUTH_TRUSTED_CLIENTS` (`infra/pds/fly.toml`) and `FOUNDER_ISSUERS` (`infra/groups/fly.toml`),
  then deploy both.
- `_acme-challenge.dogpark.space` belongs to the PDS's wildcard certificate, so the apex
  certificate validates over TLS-ALPN only; `_acme-challenge.www` is the web app's.

Before that, all three apps were created and deployed on 10 December 2026 as a trial at
`https://test.dogpark.space` while the old site stayed at `dogpark.space` on Railway:
- The old site's members and onions were imported once (977 profiles; the report is in
  `reports/`). The old site is still live, so the import is run again at cutover; it only writes
  what changed.
- Fly gave the cluster Postgres 18 (`flyio/postgres-flex:18.1`); local development uses 17.
- DNS is in (step 4): `test` for the site, and `pds`, `*` and `_acme-challenge` for the PDS. All
  three certificates are issued. Starting a sign-in was checked against the PDS (the site shows
  as a trusted client there) and against bsky.social; a whole sign-in, the confirmation email and
  claiming a profile still need a person with an inbox.
- The social space (Dog Park's groups, posts, chats and events, now part of this app) was added
  on 11 December 2026 and is on at the trial address: `SOCIAL_ENABLED` is `1` in `fly.toml`. The
  group host runs as `dogpark-groups` with both certificates issued; the site's two accounts
  exist on the PDS (`app.dogpark.space`, `lexicons.dogpark.space`); the 14 lexicons are published;
  the `_lexicon`, `groups`, `*.groups` and `_acme-challenge.groups` records are in; the bucket
  `dogpark-media` is attached. Checked that day with nobody signed in: `/healthz` says
  `social: ready`; the PDS accepts a sign-in that asks for the social permissions and resolves
  both permission sets; the group host reads the site's DID document; the service account signs
  in at the PDS; the bucket takes a write, a read and a delete from the web machine. Still to be
  done by a person on the live site: start a group, post, chat, upload a picture, get a push
  notification.

"First deploy", "The social space" and "Cutover" below are how that was done, kept for doing it
again. "Shutting Dog Park down" and the open items above are what is left.

## First deploy

### 0. Prerequisites

- `flyctl` installed and `fly auth login` done, with a payment method on the org.
- Access to the registrar's DNS for `dogpark.space`.
- A Resend account with `dogpark.space` verified as a sending domain (the PDS sends sign-up and
  password-reset mail through it; `infra/pds/README.md` "Email").
- Docker, only if the Fly builder has trouble (see "If the remote build fails").

### 1. Secrets

```sh
bun scripts/secrets.ts            # writes infra/.secrets.env (mode 600), refuses to overwrite
```

It generates `APP_SECRET`, `OAUTH_PRIVATE_JWK`, `PDS_JWT_SECRET`, `PDS_ADMIN_PASSWORD` and
`PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`, and leaves blank lines to fill in by hand:

- `FLY_ORG`: the org slug (`fly orgs list`).
- `PDS_EMAIL_SMTP_URL`: `smtps://resend:<API key>@smtp.resend.com:465/`.
- `POSTGRES_SUPERUSER_PASSWORD`: leave it; step 3 fills it in.
- The hCaptcha values: optional, leave blank unless sign-up spam starts.

The file is git-ignored. **Back it up somewhere private now** (a password manager). The PDS keys in
it cannot be replaced without breaking every account on the PDS; `infra/pds/README.md` says what
changing each one costs. `DATABASE_URL` is not in it: `fly postgres attach` sets it on the web app.

A file made before the social space lacks its secrets: `bun scripts/secrets.ts --add` appends
them without touching the rest ("The social space", S1).

### 2. Look before touching anything

```sh
bun scripts/deploy.ts
```

Read the whole output. It ends with the list of commands the three steps would run.

### 3. Postgres

```sh
bun scripts/deploy.ts --execute postgres
```

Creates `dogpark-db` (one node, shared-cpu-1x, 1 GB, 10 GB volume), turns on 30 days of daily
volume snapshots, creates the `dogpark-web` app and attaches it, which sets `DATABASE_URL` on
`dogpark-web` as a secret. Fly prints the postgres password only once: the script hides it (and
the connection string `attach` prints) and writes it into `infra/.secrets.env` as
`POSTGRES_SUPERUSER_PASSWORD`. Copy it to your password manager from there. Backups and restore:
`infra/postgres/README.md`.

### 4. DNS at the registrar (done alongside steps 5 and 6)

The `pds` and `web` steps allocate each app's addresses before anything else; certificates stay
pending until these records exist, and a step can simply be run again once they do. Read the
addresses with `fly ips list -a dogpark-pds` and `fly ips list -a dogpark-web`.

| Name | Type | Value | For |
| --- | --- | --- | --- |
| `pds` | A, AAAA | dogpark-pds IPv4, IPv6 | the PDS |
| `*` | A, AAAA | dogpark-pds IPv4, IPv6 | handles (`alice.dogpark.space`) |
| `_acme-challenge` | CNAME | the target `fly certs setup '*.dogpark.space' -a dogpark-pds` prints | the wildcard certificate |
| `test` | A, AAAA | dogpark-web IPv4, IPv6 | the site while it is on trial |
| `@` (apex) | A, AAAA | dogpark-web IPv4, IPv6 | the site, **at cutover** (step 8) |
| `www` | A, AAAA | dogpark-web IPv4, IPv6 | redirect to the apex, **at cutover** |

Explicit records win over the wildcard, so `www`, `test`, `pds` and the apex are never caught by `*`.
Mail records (MX, SPF, DKIM) are not touched. Until cutover the apex and www keep pointing at
Railway (153.52.255.124 today); a week before, lower their TTL to 300.

A handle label must be 3–18 characters and not one of the PDS's ~1000 reserved words. Take
`dogpark` (and `onion` if wanted) yourself as soon as the PDS is up, before anyone else can.
The social space needs `app` and `lexicons` for the site's own accounts; see "Names to take
first" under "The social space".

### 5. The PDS

```sh
bun scripts/deploy.ts --execute pds
```

Creates the app, its IPs and the 5 GB `pds_data` volume (snapshots kept 30 days), imports its
secrets, adds the `pds.dogpark.space` and `*.dogpark.space` certificates, deploys `infra/pds` and
checks `https://dogpark-pds.fly.dev/xrpc/_health`. Certificates go green only once the DNS from
step 4 is in; `fly certs show pds.dogpark.space -a dogpark-pds` shows where they are. Then create
the first account and check email delivery, handle resolution and the OAuth consent screen by hand
(`infra/pds/README.md`, "Email", "Handles" and "Branding").

### 6. The web app

```sh
bun scripts/deploy.ts --execute web
```

Imports `APP_SECRET` and `OAUTH_PRIVATE_JWK`, adds a certificate for the host of `PUBLIC_URL` in
`fly.toml` (for the apex, also `www`), and runs `fly deploy`. The build happens on Fly's remote builder; the release
command `bun scripts/migrate.ts` applies migrations before the new machine starts, and a failed
migration stops the deploy with the old version still serving. The app answers on
`https://dogpark-web.fly.dev` straight away; check it there (`/healthz`, `/`, sign-in) before
cutover. Sign-in and every form on the fly.dev name will not work because `ORIGIN` and the OAuth
client id are `PUBLIC_URL`; that is expected.

Non-secret settings (`PUBLIC_URL`, `ORIGIN`, `PDS_URL`, `ADMIN_EMAILS`, proxy headers) are in
`[env]` in `fly.toml`. Change them there and deploy. The request body limit is not one of them:
the build sets the server's ceiling (`vite.config.ts`) and `hooks.server.ts` holds every request
but the two media upload routes to 6 MB.

### 7. Import the old site's data

Follow `docs/legacy-import.md`: dry runs against the production database through
`fly proxy 15432:5432 -a dogpark-db`, read the report, then apply at cutover. That runbook's
"Cutover" section says how to freeze the old site first.

### 8. Cutover from Railway

1. A week before: lower the TTL on the apex and `www` records to 300.
2. Freeze the old site's onion-moving features (`docs/legacy-import.md`, "Cutover" step 1).
3. Final import: dry run, read, apply, dry run again (must write nothing).
4. Move the site from the trial address to the apex: in `fly.toml` set `PUBLIC_URL` and `ORIGIN`
   to `https://dogpark.space`, in `infra/pds/fly.toml` set `PDS_HOME_URL` and `PDS_LOGO_URL` to the
   apex, then `bun scripts/deploy.ts --execute web` (adds the apex and `www` certificates and
   deploys) and `--execute pds`. The OAuth client id changes with the address, so everyone signed
   in at the trial address signs in again; nothing else is lost. If the social space is deployed:
   also set `HOME_URL` in `infra/groups/fly.toml` to the apex and run `--execute groups`. The
   site's DID becomes `did:web:dogpark.space`, which the group host already believes
   (`FOUNDER_ISSUERS`); check `https://dogpark.space/.well-known/did.json` answers once the apex
   is live (`infra/groups/README.md`, "At cutover").
5. Point the apex and `www` A/AAAA records at `dogpark-web`'s addresses. Delete the old ones.
   The `test` record and `fly certs remove test.dogpark.space -a dogpark-web` can go afterwards.
6. Wait for `fly certs show dogpark.space -a dogpark-web` and the `www` one to say Issued, then
   check `https://dogpark.space/healthz`, sign in with a bsky.social account and with a PDS account,
   and claim an imported profile.
7. Keep landing-2026 running on Railway, read only, on a Railway domain. Set
   `LEGACY_SITE_URL` in `fly.toml` `[env]` to that address so admins can find it, and deploy.
8. Raise the TTLs back after a day.

Going back during cutover means pointing the apex and `www` back at Railway; nothing on the old
site was deleted.

## The social space

Dog Park's services become Dog Park's: a group host of our own, the site's two accounts on our
PDS, its lexicons published under `dogpark.space`, a media bucket, and the web app's new secrets.
Nothing here touches what already runs, and with `SOCIAL_ENABLED=0` the site behaves as today
until the last step. Each step says what undoing it costs.

### Before: decisions only you can make

- **Who may start groups.** The host is closed, and the site vouches for its own members
  (`infra/groups/README.md`, "Who may start a group"). The app does this once
  `SITE_DID_PRIVATE_JWK` is set and the social space is on: it serves `/.well-known/did.json`
  and vouches for a member the first time they start a group. Without the key only the operators
  in `GROUP_HOST_ADMINS` can start groups; members can still join them.
- **`GROUP_HOST_ADMINS`**: your own DID (and anyone else who should operate the host).
- **`RESERVED_ADDRESSES`** in `infra/groups/fly.toml`: group addresses nobody may take. Today
  `www,api,app,admin,help,support,official,dogpark,onion,groups`.
- **`MEDIA_BUCKET`**: the bucket's name, `dogpark-media` unless you want another. Tigris bucket
  names are global, so it may be taken.
- **The group host's logo**: `LOGO_URL` in `infra/groups/fly.toml`, unset until there is one.
- **Fly plan.** Four always-on machines (web, PDS, Postgres, groups) plus the short-lived machine
  each web deploy runs migrations on. Fly's Free plan allows three machines, refuses a volume over
  5 GB and has no Tigris; this needs Pay As You Go, which the org already has a card on for the
  three apps. If the org is on another plan, check its limits first: the `groups` step stops at
  the first thing it is refused, and can be run again after.

### Names to take first

The site's two accounts on our PDS are `app.dogpark.space` (the service account the index reads
groups with) and `lexicons.dogpark.space` (where the lexicons are published). A member signing up
could take a name before you do. What the PDS (0.6.0, `handle/reserved.js`) does:

| Name | Reserved? | So |
| --- | --- | --- |
| `app` | yes | No member can take it. The accounts step creates `dogpark-svc.dogpark.space` and renames it to `app` with the admin password. |
| `groups` | yes | No member can take it, so `groups.dogpark.space` never collides with a handle. |
| `lexicon` | yes | (The singular; not used.) |
| `lexicons` | **no** | A member could register `lexicons.dogpark.space` today. Run the accounts step as soon as you can. |
| `dogpark-svc` | no | Taken by the accounts step itself, then renamed away. |

If a name is already held by someone else, the accounts step stops and changes nothing (it never
resets a password on an account it did not make). For `lexicons` the handle is cosmetic: the
`_lexicon` TXT record names the account's DID, so the account could be made under another name
(change `ACCOUNTS.lexicons` in `scripts/deploy.ts`). For `app`, `SERVICE_ACCOUNT_HANDLE` in
`fly.toml` would change with it.

### S1. Secrets

```sh
bun scripts/secrets.ts --add --dry-run     # names it would add, writes nothing
bun scripts/secrets.ts --add               # appends them to infra/.secrets.env
```

`--add` reads only the names already in the file and appends the missing ones in a dated section;
no existing line changes. It generates `SERVICE_ACCOUNT_PASSWORD`, `LEXICON_ACCOUNT_PASSWORD`,
`SITE_DID_PRIVATE_JWK` and a `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` pair, sets `MEDIA_BUCKET`,
and leaves blank `GROUP_HOST_ADMINS` (fill it in), `SERVICE_ACCOUNT_DID` and
`LEXICON_ACCOUNT_DID` (the accounts step fills them in) and the four bucket values (leave them;
`fly storage create` sets them on the app). Back the file up again.

The group host has no secrets in this file: it makes its own keys (`host-secrets.json`) on its
volume the first time it starts. Copy that file off after S5 (`infra/groups/README.md`, "What
must never be lost").

Undo: delete the appended section. Nothing outside the file has changed.

### S2. Look

```sh
bun scripts/deploy.ts accounts lexicons groups bucket web
```

### S3. The site's accounts on the PDS

```sh
bun scripts/deploy.ts --execute accounts
```

Opens `fly proxy` to the PDS (its admin API never goes over the internet), creates
`lexicons.dogpark.space` and `app.dogpark.space` (as above), saves their DIDs into
`infra/.secrets.env`, and prints the TXT record for S4. Run again, it finds both and only makes
sure the passwords match the file. Neither account holds anything yet.

Undo: delete each with `com.atproto.admin.deleteAccount` and the admin password (through
`fly proxy 13000:3000 -a dogpark-pds`), before S5 and S9 use them. Then `lexicons` is free for
anyone again.

### S4. DNS for the social space

| Name | Type | Value | For |
| --- | --- | --- | --- |
| `_lexicon` | TXT | `did=<LEXICON_ACCOUNT_DID>` (the accounts step prints it) | PDSs find `space.dogpark.*` lexicons |
| `groups` | A, AAAA | dogpark-groups IPv4, IPv6 | the group host and its console |
| `*.groups` | A, AAAA | dogpark-groups IPv4, IPv6 | each group's address (`book-club.groups.dogpark.space`) |
| `_acme-challenge.groups` | CNAME | the target `fly certs setup '*.groups.dogpark.space' -a dogpark-groups` prints | the wildcard certificate |

The last three need the app's addresses, so add them after the `groups` step (S6) has allocated
them (`fly ips list -a dogpark-groups`); the TXT record can go in right away. Today
`groups.dogpark.space` and everything under it are answered by the `*` record, i.e. by the PDS.
Once `groups` has records of its own, names under it no longer fall to `*`, which is why
`*.groups` needs its own records. Do not add a wildcard TXT.

Undo: delete the records. Deleting `_lexicon` makes sign-in fall back as described in S5.

### S5. Publish the lexicons

```sh
bun scripts/deploy.ts --execute lexicons
```

Checks every file in `lexicons/space/dogpark`, then writes each as a `com.atproto.lexicon.schema`
record of `lexicons.dogpark.space` (through `fly proxy`). Run it again after any change to a file
there.

**Until the `_lexicon` record and these lexicons both exist, no PDS can resolve
`include:space.dogpark.authFull`**, the permission set the sign-in asks for when the social space
is on. Sign-in then falls back to the scopes it asks for today, and the social space is
unavailable to that session (the member signs in again once it resolves). A PDS remembers a
failed lookup for about five minutes, so a sign-in tried before the record existed keeps falling
back for that long. To check: `dig +short TXT _lexicon.dogpark.space`.

Undo: delete the records from the account (`com.atproto.repo.deleteRecord`), or leave them;
they are harmless.

### S6. The group host

```sh
bun scripts/deploy.ts --execute groups
```

Creates `dogpark-groups`, its IPs and its one 5 GB `groups_data` volume (snapshots kept 30
days), sets `HOST_ADMINS` from `GROUP_HOST_ADMINS`, adds the `groups.dogpark.space` and
`*.groups.dogpark.space` certificates, deploys `infra/groups` (group host 0.15.0, pinned by
digest), and checks `https://dogpark-groups.fly.dev/xrpc/_health`. Add the S4 records it needs,
then `fly certs show groups.dogpark.space -a dogpark-groups` until both are Issued. Then: copy
`/data/host-secrets.json` into your password manager (`infra/groups/README.md`, "Backups"), and
check `https://groups.dogpark.space/xrpc/_health` and that the console loads at
`https://groups.dogpark.space`.

Undo, before any group exists: `fly apps destroy dogpark-groups` (takes the machine, volume and
certificates; nothing else depends on it while `SOCIAL_ENABLED=0`). After groups exist, there is
no undo: destroying it destroys those groups. Back up first.

### S7. The media bucket

```sh
bun scripts/deploy.ts --execute bucket
```

`fly storage create --name dogpark-media --app dogpark-web` makes a private Tigris bucket and
sets `BUCKET_NAME`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` on `dogpark-web` itself. Fly applies them at once: the app gets a new
release and its machine restarts (a few seconds; with `SOCIAL_ENABLED=0` the site does not read
them). It prints the keys once; the script does not show that output, and the app is where they
live. If they are ever
lost, make a new access key in the Tigris dashboard (`fly storage dashboard dogpark-media`),
paste the four values into `infra/.secrets.env`, and run the web step.

Undo: `fly storage destroy dogpark-media` and `fly secrets unset BUCKET_NAME AWS_ENDPOINT_URL_S3
AWS_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY -a dogpark-web`. Free while it is empty;
after members upload, it deletes their media.

### S8. The web app's secrets

```sh
bun scripts/deploy.ts --execute web
```

The same web step as always; it now also stages `SERVICE_ACCOUNT_PASSWORD`,
`SITE_DID_PRIVATE_JWK`, the VAPID pair and (if pasted) the bucket values, then deploys. With
`SOCIAL_ENABLED=0` the site does not read them. The step refuses to go on if only one VAPID key
or some of the bucket values are set, or if the site key is the OAuth key.

Undo: `fly secrets unset <names> -a dogpark-web`. Changing the VAPID pair later drops every push
subscription; changing `SERVICE_ACCOUNT_PASSWORD` needs `--execute accounts` again, then a deploy.

### S9. Turn it on

When S3 to S8 are done and the app's social code is ready for production: set
`SOCIAL_ENABLED = "1"` in `fly.toml` and `bun scripts/deploy.ts --execute web`. `/healthz` says
on its second line whether the social space started; if a value is missing it answers 503 for
the social routes only, and the log names the variable. Then sign in again (to grant the new
scopes), start a group, post in it, upload a picture.

Three things to know on the day:

- **Keep it to one machine.** With the social space on, the web process keeps part of the index
  in memory and sends live updates from inside the process (the comment at the top of
  `fly.toml` lists everything that assumes it is alone). A second machine would serve stale
  reads and miss updates. Do not scale `dogpark-web` out while `SOCIAL_ENABLED` is 1.
- **The first ten minutes.** A PDS caches our OAuth client metadata for ten minutes. Until it
  refetches, it does not know the new scopes, so a member who signs in during that window gets
  in without them and is asked for one more permission the next time they sign in. Nobody is
  locked out, and waiting ten minutes before telling people avoids it.
- **Everyone signs in once more.** Members who were signed in before the switch see "one more
  permission" on the social pages until they sign in again; the rest of the site is unaffected.

Undo: `SOCIAL_ENABLED = "0"` and deploy. Groups stay on the host and the index stays in
Postgres; turning it back on picks up where it was.

### Trying it locally first

The local atproto network runs everything above on this machine: PLC, a PDS with the site's two
accounts and the lexicons, a mailbox, the https front, and the group host at the same pinned
version, closed, believing the site's local DID. Needs Node, Bun and Docker (the group host image
is linux/amd64 only; it runs under emulation on Apple silicon).

```sh
./scripts/atproto-dev/start.sh                 # DOGPARK_APP_PORT=5183 to use another dev-server port
bun scripts/atproto-dev/check.ts               # 12 checks: every service, the accounts, lexicons resolve
bun scripts/atproto-dev/vouch.ts               # 23 checks: the closed host and the site's vouching
bun run db:setup                               # a dev database (DATABASE_URL), if not already made
./scripts/atproto-dev/app-dev.sh               # the dev server with .data/app.env, behind the https front
bun scripts/atproto-dev/e2e.ts                 # the sign-in end-to-end test (needs DATABASE_URL)
bun scripts/atproto-dev/social-e2e.ts          # the social space end to end; runs its own dev server (docs/auth.md)
./scripts/atproto-dev/stop.sh                  # stops all of it, the group host container included
```

`app-dev.sh` loads `scripts/atproto-dev/.data/app.env` (PDS, PLC, OAuth key, group host URL and
DID, service account, site key) and serves on the port the https front forwards to; open
`https://app.dogpark.internal:2443` (docs/auth.md has the hosts entry and the certificate). To
run the dev server another way, export that file's variables first. To try the host open
instead of closed: `GROUP_HOST_INVITE_REQUIRED=false ./scripts/atproto-dev/start.sh`.

## Shutting Dog Park down

Once Dog Park's social space is running and anything worth keeping from Dog Park is copied, its
Fly resources can go. In this order, each after a backup if you want one
(`../dogpark/infra/README.md`, "Backups": its PDS archive, its group host archive and
`host-secrets.json`):

1. Its apps, four: `dogpark-app`, `dogpark-stdb`, `dogpark-groups`, `dogpark-pds`
   (`fly apps destroy <app>`). That takes their machines, IPs, certificates (`dogpark.space`,
   `www.dogpark.space`, `pds.dogpark.space`, `*.dogpark.space`, `groups.dogpark.space`,
   `*.groups.dogpark.space`, `db.dogpark.space`) and volumes (`pds_data`, `groups_data`,
   `stdb_data`) with them. Destroying `dogpark-pds` ends every `*.dogpark.space` account,
   its service account `app.dogpark.space` and lexicon account `lexicons.dogpark.space`
   included; nothing of Dog Park's depends on them. Check with `fly volumes list -a <app>`
   before, and `fly apps list` after.
2. Its bucket: `fly storage destroy dogpark-media` (or whatever its `MEDIA_BUCKET` was). This
   deletes every file in it.
3. Its DNS records for `dogpark.space`: the apex and `www`, `pds`, `*`, `_acme-challenge`,
   `groups`, `*.groups`, `_acme-challenge.groups`, `db`, and the `_lexicon` TXT. Leave mail
   records if the domain still receives mail.

Undo: none after step 1; that is what the backups are for. Saved per month: about $44 (Dog Park's
own estimate in `../dogpark/infra/README.md`, "Costs").

## Later deploys

```sh
bun scripts/deploy.ts web                 # dry run: checks plus what it would do
bun scripts/deploy.ts --execute web       # ship
fly logs -a dogpark-web                  # watch it
```

A deploy replaces the one machine, so there are a few seconds of 502s while the new one starts
(`kill_timeout` 30 s lets in-flight requests finish). Migrations run first, so a migration must
work with both the old and the new code: add columns and tables in one deploy, drop them in a later
one.

The PDS: change `infra/pds/fly.toml` or the image pin in `infra/pds/Dockerfile`, then
`bun scripts/deploy.ts --execute pds`. Read the PDS release notes before moving the pin.

The group host: one version at a time, `infra/groups/README.md` "Upgrades". The lexicons: after
changing a file in `lexicons/space/dogpark`, `bun scripts/deploy.ts --execute lexicons`.

## Rollback

```sh
fly releases -a dogpark-web --image      # find the last good image
fly deploy -a dogpark-web --image <registry.fly.io/dogpark-web:deployment-…>
```

This redeploys the old code; it does **not** undo migrations, and the release command runs again
(a no-op, everything is applied). That is why migrations must stay backwards compatible. If a
migration itself destroyed data, restore the database from a snapshot
(`infra/postgres/README.md`, "Restore") and repoint `DATABASE_URL`.

Secrets: `fly secrets list -a dogpark-web` shows names and digests. Changing `APP_SECRET` signs
everyone out; changing `OAUTH_PRIVATE_JWK` breaks OAuth sessions in flight. Never change either as
a rollback.

## If the remote build fails

The Dockerfile pins `oven/bun:1.4.5` by digest and was built and run locally for linux/arm64 and
linux/amd64. If Fly's builder fails, build on your machine instead:

```sh
fly deploy -a dogpark-web --local-only   # needs Docker running locally
```

## The www redirect

`www.dogpark.space` must send people to `https://dogpark.space` with a 308. That needs a few lines at
the top of `handle` in `src/hooks.server.ts` (proposed alongside this runbook; `ORIGIN` makes
`event.url` always say `dogpark.space`, so the `Host` header is what tells the two apart).
Static files under `www` are served before hooks run, so they answer on both names, which is
harmless.

## What it costs (Fly list prices, per month)

| | |
| --- | --- |
| dogpark-web, shared-cpu-1x 1 GB, always on | about $5.70 |
| dogpark-pds, shared-cpu-1x 1 GB + 5 GB volume | about $6.50 |
| dogpark-db, shared-cpu-1x 1 GB + 10 GB volume | about $8.20 |
| Snapshots beyond the free allowance, bandwidth | cents at this size |
| Shared IPv4 and IPv6 addresses, certificates (up to 10 hostnames) | free |

About $20 a month in all, before the social space.

### What the social space adds (an estimate)

From the sizes in the `fly.toml` files, at the prices Dog Park read from fly.io/docs/about/pricing
on 7 December 2026 (`../dogpark/infra/README.md`, "Costs"). Those are higher than the figures
above for the same machine size ($6.70 against $5.70 for shared-cpu-1x 1 GB), so the table above
may be out of date too; check the pricing page before relying on either.

| Change | Per month |
| --- | --- |
| dogpark-groups, shared-cpu-1x 1 GB, always on | about $6.70 |
| its 5 GB volume ($0.15/GB) | about $0.75 |
| the `*.groups.dogpark.space` wildcard certificate (wildcards are $1 each; `groups.dogpark.space` fits in the free single hostnames) | about $1 |
| dogpark-web grows from shared-cpu-1x 1 GB to shared-cpu-2x 2 GB (`fly.toml`, for media work) | about +$7.70 (to about $13.40) |
| Tigris: $0.02 per GB stored, requests by the thousand, no egress charge | cents until members upload a lot |
| **Total added** | **about $16 a month**, so about $36 in all |

The existing `*.dogpark.space` wildcard is probably also $1 a month already. Shutting Dog Park
down saves its own (about $44 a month by its estimate).
