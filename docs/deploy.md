# Running Dog Park on Fly.io

How dogpark.space runs, how to change over from the old Dog Park to it, and how to deploy, back up,
restore and pay for it. Deploys are run by the owner (CLAUDE.md), from a laptop with `flyctl`,
`bun`, `gpg` and `pg_dump`, through `scripts/deploy.ts`. Nothing here runs on its own.

`bun scripts/deploy.ts` is always a dry run. It runs read-only checks: flyctl and login; secret
names, never values; the `fly.toml` files and image pins; what Fly has now; what DNS answers. Then
it prints every command of every step, with what each does. `--execute <step>` runs one step. A
step that destroys something also needs `--wipe` and asks you to type `wipe dogpark.space`. A step
skips what already exists, so it is safe to run again.

## What runs where

| Fly app | Hostnames | Image | Volume | Machine | $/month |
| --- | --- | --- | --- | --- | --- |
| `dogpark-web` | `dogpark.space`, `www.` (redirects), every community at `*.dogpark.space`, communities' own domains | `Dockerfile`, `fly.toml` | none | shared-cpu-2x, 2 GB | 13.39 |
| `dogpark-db` | none (private: `dogpark-db.flycast`) | Fly Postgres, `infra/postgres/README.md` | 5 GB | shared-cpu-1x, 1 GB | 6.70 + 0.75 |
| `dogpark-pds` | `pds.dogpark.space`, handles at `*.pack.dogpark.space` | PDS 0.4.600 by digest, `infra/pds/` | `pds_data_v2`, 5 GB | shared-cpu-1x, 1 GB | 6.70 + 0.75 |
| `dogpark-groups` | `groups.dogpark.space`, groups at `*.groups.dogpark.space` | group host 0.15.0 by digest + Caddy, `infra/groups/` | `groups_data_v2`, 5 GB | shared-cpu-1x, 512 MB | 3.69 + 0.75 |
| Tigris bucket `dogpark-web-media` | none (private) | uploads, attached to dogpark-web | | | ~0 |

All four run in `iad`, **one machine each**, and every deploy passes `--ha=false`. The web app keeps
the index, the hub, push and the reconciler in one process (`fly.toml`). The PDS and the group host
keep SQLite on their one volume and must never run twice (`infra/groups/single-machine.mjs`
refuses a second group host). Every volume takes a daily snapshot, kept 30 days.

Sizes are the smallest that are safe:

- **The web app** needs 2 CPUs and 2 GB for its media work: two ffmpeg jobs and two large image
  decodes at once (`fly.toml`).
- **The PDS** used about 243 MiB in a local container. Upstream asks for 1 GB.
- **The group host** with its console and Caddy used about 179 MiB, under emulation. 512 MB leaves
  room.
- **Postgres:** 1 GB is the smallest size Fly's Postgres image is tuned for.

Raise a size in its `fly.toml`, then deploy that step.

The details of each server are in its README: `infra/pds/README.md` (sign-up, retiring accounts,
handles), `infra/groups/README.md` (who may start a group, the site's vouching, the one-machine
rule), `infra/postgres/README.md`. Communities' own domains: `docs/custom-domains.md`. One
community on your own server: `docs/self-hosting.md`.

## Secrets

All in `infra/.secrets.env`, git-ignored, made by `bun scripts/secrets.ts` (generated values and
blanks; `--add` adds new names to an existing file). Keep a copy in a password manager.

| Name | Goes to | Cost of changing it |
| --- | --- | --- |
| `APP_SECRET` | web | Everyone signs in again. |
| `OAUTH_PRIVATE_JWK` | web | The OAuth client's key; rotate by listing the new key first (`src/lib/server/atproto/keys.ts`). |
| `SITE_DID_PRIVATE_JWK` | web | The key in `did:web:dogpark.space` that vouches for members on the group host; admissions fail until the host refetches the document. |
| `PDS_ADMIN_PASSWORD` | PDS **and** web | The web app mints a one-use invite code with it for every sign-up: change both together or nobody can sign up. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | web | **Required.** The web step stops without both: nobody could sign up. Cloudflare's test keys are refused in production by the app itself. |
| `RESEND_API_KEY` | web | Optional. Mail to people whose request for an account was approved. Left out, the deploy uses the key inside `PDS_EMAIL_SMTP_URL`. |
| `SERVICE_ACCOUNT_PASSWORD` | web; the accounts step | Run `--execute accounts` (it sets the account's password to match), then `--execute web`. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | web | Every push subscription must be made again. |
| `SITE_ADMIN_DIDS` | web | Not secret. The operators' DIDs, once their accounts exist on the new PDS. |
| `FLY_CERTS_TOKEN` | web | Optional. Without it communities' own domains stay pending (`docs/custom-domains.md`). |
| `BUCKET_NAME`, `AWS_*` | web | Set on the app by the bucket step; leave empty in the file. |
| `PDS_JWT_SECRET` | PDS | Every PDS session ends. |
| `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX` | PDS | **Never casually.** It signs every account's PLC operations. Keep a second copy apart. |
| `PDS_EMAIL_SMTP_URL` | PDS | Required; `smtps://resend:<API key>@smtp.resend.com:465/` (`infra/pds/README.md`). |
| `GROUP_HOST_ADMINS` | groups, as `HOST_ADMINS` | Not secret. The operators' DIDs. |
| `LEXICON_ACCOUNT_PASSWORD`, `*_ACCOUNT_DID`, `FLY_ORG`, `POSTGRES_SUPERUSER_PASSWORD`, `MEDIA_BUCKET` | the deploy only | |
| `BACKUP_S3_*`, `BACKUP_RECIPIENT_FILE` | `scripts/backup.ts` only | |

The group host makes its own keys (`/data/host-secrets.json`) the first time it starts. Back that
file up apart (`bun scripts/backup.ts --only groups-keys`), right after the groups step.

Values reach flyctl on stdin (`fly secrets import --stage`), never on a command line. The scripts
print names only.

## Changeover from the old Dog Park

On 2026-12-15 the old Dog Park was four Fly apps: `dogpark-app` (the site, at dogpark.space and
www), `dogpark-pds` (pds and `*.dogpark.space`, 9 accounts: the site's two and 7 people),
`dogpark-groups` (3 groups, on 0.14.0), `dogpark-stdb` (SpacetimeDB at db.dogpark.space). The
bucket was `dogpark-media`. The owner decided that all of it, people and groups included, is
wiped. `*.dogpark.space` now means communities, and handles move to `*.pack.dogpark.space`.

**Decision: reuse `dogpark-pds` and `dogpark-groups`, each on a new, empty volume (`_v2`). Make
`dogpark-web` and `dogpark-db` new.**

- pds., groups. and `*.groups` keep their IP addresses and certificates, so none of those records
  changes.
- What relays and the PLC directory remember is tied to **hostnames**, not apps: relays keep a
  firehose cursor per hostname, and DIDs name `https://pds.dogpark.space`. New apps would escape
  none of it. They would only add new IPs, DNS edits and certificate gaps.
- The PDS gets new keys (JWT secret, admin password, PLC rotation key). The old values stay in
  `infra/.secrets.old.env`.
- The new servers' firehoses start above 10000 (`seq-floor.mjs`), past the relays' old cursors
  (pds 317, groups 98), so relays do not miss the first new accounts.
- Old identities are **ended properly**, not just left with nothing behind them:
  1. While the old servers still answer at their names, each old account is deleted on the old PDS,
     which tells relays on the firehose.
  2. Then its DID is tombstoned in the PLC directory with the old rotation key.
  3. Old groups are deleted by their managers (`atgrp group delete`), or tombstoned with the old
     host's key (`infra/pds/retire.mjs`).
- The lexicon account (`did:plc:a5tkouiottluzdigug44t4z6`, named by `_lexicon.dogpark.space`) is
  retired with the rest. A new one, `lexicons.pack.dogpark.space`, is made, and the TXT record
  changes to it.

### Before the day

Nothing here changes what anyone sees.

1. **Tell the 7 people** with accounts on the old PDS (`retire.mjs list` names them; step 2 shows
   how to run it) the date, and that their accounts end. Anyone who wants to keep theirs can move it to another PDS before
   then (`goat account migrate`). `retire.mjs` leaves alone any account whose DID points
   elsewhere. Ask the managers of oniondao, delhi-ncr-charades and chicago-bike to run
   `atgrp group delete <group>`, or to say they don't mind a tombstone.
2. **Lower TTLs** at Namecheap to 5 minutes (Automatic is 30) for `@`, `www`, `*`,
   `_acme-challenge` and `_lexicon`, at least a day ahead.
3. **Add the handle records now.** They are harmless: `*.pack` already resolves through `*` to
   the same PDS.

   | Type | Host | Value |
   | --- | --- | --- |
   | A | `*.pack` | `66.241.124.199` |
   | AAAA | `*.pack` | `2a09:8280:1::244:2b05:0` |
   | CNAME | `_acme-challenge.pack` | `pack.dogpark.space.j9n3zme.flydns.net.` (dogpark-pds's challenge target. The pds step's `fly certs setup` prints it; check that it is the same.) |

4. **Accounts and keys** (the list at the end of this page).
5. **Secrets:**
   ```sh
   mv infra/.secrets.env infra/.secrets.old.env     # the old PDS's rotation key stays in it
   bun scripts/secrets.ts                             # the new file
   $EDITOR infra/.secrets.env                         # FLY_ORG, PDS_EMAIL_SMTP_URL, GROUP_HOST_ADMINS, TURNSTILE_*, BACKUP_*
   bun scripts/deploy.ts                              # the plan; it says what is still missing
   ```

### 1. Build the new site alongside

Nothing live changes. dogpark.space stays the old site.

```sh
bun scripts/deploy.ts --execute postgres    # dogpark-db, dogpark-web created and attached
bun scripts/deploy.ts --execute bucket      # dogpark-web-media
bun scripts/deploy.ts --execute web         # deploys; migrations run as the release command
```

**Check:** `curl https://dogpark-web.fly.dev/healthz` answers `ok`. Sign-in cannot work yet (its
OAuth client is dogpark.space).
**Destroys:** nothing.
**Way back:** `fly apps destroy dogpark-web dogpark-db` and `fly storage destroy dogpark-web-media`.

### 2. Retire the old accounts and groups (the start of the downtime)

```sh
bun scripts/deploy.ts --execute --wipe retire
```

It refuses to start unless the new site answers at dogpark-web.fly.dev. In order (the dry run prints
each with its exact command):

1. The old site's machine is **cordoned**: Fly stops routing to it. **dogpark.space is down from
   here** until step 5. Undo: `fly machine uncordon <id> -a dogpark-app`.
2. A snapshot of each old volume (pds_data, groups_data, stdb_data).
3. The old group host's `host-secrets.json` is copied to `infra/.secrets.old-groups-host.json`.
   Put it in the password manager.
4. `retire.mjs` goes into the old PDS, and `list` shows every account and where its DID points.
5. **The step stops and waits.** Check the account list, the groups the old host still has, the
   snapshots and the saved keys. It goes on only when you type `end them`; Enter stops it with
   every old account and group still there.
6. **Point of no return.** The remaining old groups are tombstoned in the PLC directory.
7. Every old account is deleted on the old PDS (relays see `#account` deleted), then tombstoned
   with the old rotation key. Accounts that moved away are left alone.
8. You wait until the relay has read the deletions:
   `curl 'https://bsky.network/xrpc/com.atproto.sync.getHostStatus?hostname=pds.dogpark.space'`.
   Its seq rises from 317 by about two per account.

**Check:** `curl https://plc.directory/did:plc:a5tkouiottluzdigug44t4z6` answers 404 "DID not
available". The other 8 DIDs answer the same.
**Destroys:** every old account, group and identity. It cannot be undone: a snapshot brings back
data, not identities.
**Way back:** before substep 6, uncordon the old site and stop. After it, forward only.

### 3. Free the names

```sh
bun scripts/deploy.ts --execute --wipe changeover
```

1. The certificates for dogpark.space and www come off `dogpark-app`, `*.dogpark.space` comes off
   `dogpark-pds`, and `db.dogpark.space` comes off `dogpark-stdb`. Each hostname can be on only
   one app.
2. The old PDS and group host machines are destroyed. Their volumes stay, detached, until
   cleanup.
3. The SpacetimeDB machine is stopped.

At Namecheap, delete `db` (A and AAAA).
**Destroys:** the old machines and those four certificates. The old volumes and snapshots stay.

### 4. The new PDS and group host, on the same names

```sh
bun scripts/deploy.ts --execute pds         # pds_data_v2, new secrets, *.pack cert, deploy, firehose floor 10000, requestCrawl
bun scripts/deploy.ts --execute accounts    # lexicons.pack.dogpark.space, app.pack.dogpark.space
bun scripts/deploy.ts --execute lexicons    # publishes lexicons/space/dogpark
bun scripts/deploy.ts --execute groups      # groups_data_v2, HOST_ADMINS, deploy, firehose floor 10000
bun scripts/backup.ts --only groups-keys    # the new host-secrets.json, off Fly, now
```

At Namecheap, set `_lexicon` TXT to `did=<LEXICON_ACCOUNT_DID>` (the accounts step prints it).
**Checks:**

- `curl https://pds.dogpark.space/xrpc/_health` and `curl https://groups.dogpark.space/xrpc/_health`.
- `curl https://app.pack.dogpark.space/.well-known/atproto-did` prints the new service DID.
- The pds step's `fly certs setup '*.pack.dogpark.space'` says Ready.

**Destroys:** nothing more.

### 5. Point dogpark.space at the new site (the end of the downtime)

```sh
bun scripts/deploy.ts --execute hostnames   # certificates for dogpark.space, www, *.dogpark.space on dogpark-web
```

Then at Namecheap (Advanced DNS). The step prints dogpark-web's addresses and the challenge target:

| Type | Host | Was | Becomes |
| --- | --- | --- | --- |
| A | `@` | 66.241.125.231 (dogpark-app) | dogpark-web IPv4 |
| AAAA | `@` | 2a09:8280:1::244:2b03:0 | dogpark-web IPv6 |
| A | `www` | 66.241.125.231 | dogpark-web IPv4 |
| AAAA | `www` | 2a09:8280:1::244:2b03:0 | dogpark-web IPv6 |
| A | `*` | 66.241.124.199 (dogpark-pds) | dogpark-web IPv4 |
| AAAA | `*` | 2a09:8280:1::244:2b05:0 | dogpark-web IPv6 |
| CNAME | `_acme-challenge` | dogpark.space.j9n3zme.flydns.net | what `fly certs setup '*.dogpark.space' -a dogpark-web` prints |
| A, AAAA | `*.pack` | (added before the day) | unchanged: dogpark-pds |
| CNAME | `_acme-challenge.pack` | (added before the day) | unchanged |
| A, AAAA | `db` | 66.241.125.129 / …2b08:0 | deleted (step 3) |
| TXT | `_lexicon` | did=did:plc:a5tkouiottluzdigug44t4z6 | did=<new LEXICON_ACCOUNT_DID> (step 4) |
| | `pds`, `groups`, `*.groups`, `_acme-challenge.groups`, MX, SPF, `resend._domainkey`, `send` | | unchanged |

Change `_acme-challenge` first: the wildcard validates over DNS and is usually ready in a minute or
two. The apex and www validate over TLS-ALPN once their A/AAAA records point at dogpark-web.

**Checks:** the step ends with them. Run them again until they pass:

- `fly certs setup <name> -a dogpark-web` says Ready for each name.
- `curl -I https://dogpark.space/healthz` and `curl -I https://www.dogpark.space/` (a 308 to the
  apex).
- `bun scripts/deploy.ts` shows every DNS line ✓.
- Sign in at dogpark.space with a new account from /signup.

**Downtime:** from step 2.1 to here, about 45–60 minutes: retire about 10 (mostly waiting for the
relay), changeover 5, the PDS and group host builds and deploys 15–20, the accounts 2, certificates
and DNS 10–15 at a 5-minute TTL. Only the old site is affected before step 2.

### 6. Afterwards

- Make your account at dogpark.space/signup. Put your DID in `SITE_ADMIN_DIDS` and
  `GROUP_HOST_ADMINS`, then run `--execute web` and `--execute groups`.
- Make Bonfire. An empty database has no communities, so `bonfire.dogpark.space` is a 404 until it
  is made.
- Raise TTLs back to Automatic.
- **Cleanup**, `bun scripts/deploy.ts --execute --wipe cleanup`, was run the same day, when the owner
  asked for it. `dogpark-app`, `dogpark-stdb` (with stdb_data), the bucket `dogpark-media` and the
  detached `pds_data` and `groups_data` are gone, and nothing can bring the old site back. Keep
  `infra/.secrets.old.env` and `infra/.secrets.old-groups-host.json` in the password manager: they
  can still tombstone an old DID that was missed.

## Day to day

```sh
bun scripts/deploy.ts web                 # read the plan
bun scripts/deploy.ts --execute web       # build on Fly, migrate, replace the machine (a few seconds down)
```

A deploy that changes what the sign-in asks for (`packages/shared/src/oauth-scope.ts`) takes ten minutes
to reach the PDS, which keeps the old answer that long. Anyone who signs in meanwhile is asked to sign in
once more.

The PDS and the group host are upgraded on purpose, one version at a time (each README,
"Upgrades"). Take a snapshot first. If the remote builder fails, add `--local-only` to the printed
`fly deploy` and build with your own Docker.

**Rollback** of an image: `fly releases -a <app> --image`, then
`fly deploy --config <its fly.toml> --image <ref> --ha=false`. A release that migrated data, such
as a database migration (they only go forward) or a PDS or group host upgrade, also needs the
volume or database restored from before it (below).

## Backups off Fly

Fly's daily snapshots live with Fly. `scripts/backup.ts` keeps a copy somewhere else:

- `pg_dump` of the database
- a consistent archive of the PDS and of the group host, made in the running machines by their
  `backup.mjs` (SQLite copied with `VACUUM INTO`)
- the group host's `host-secrets.json`, stored apart

Each piece is encrypted with gpg to a public key, then sent to an S3-compatible bucket outside Fly
with a manifest of sizes and checksums.

**Not in it:** uploaded photos, videos and files, which are in the Tigris bucket `dogpark-web-media`
and nowhere else. (A self-hosted install's uploads are in its backup.)

```sh
bun scripts/backup.ts                       # everything; prints names and sizes
bun scripts/backup.ts list                  # what the bucket holds
bun scripts/backup.ts fetch <stamp> --to ./restore    # download, decrypt (your private key), verify checksums
```

**Set up once:**

1. **A bucket** at another provider. Backblaze B2 fits best (December 2026: the first 10 GB are free,
   then $6.95 per TB a month, with free downloads up to three times what is stored). Make it private,
   with Object Lock on, so that nobody who gets the key can destroy what is there. Make one key for
   that bucket only, with `listFiles`, `readFiles` and `writeFiles` and no `deleteFiles`, and add
   lifecycle rules:
   - `dogpark-fly/`: keep 90 days
   - `keys/`: keep forever

   Put the endpoint, bucket and key in `BACKUP_S3_*`.
2. **A gpg key that exists only offline:**
   ```sh
   gpg --quick-gen-key "Dog Park backups" ed25519 cert never
   gpg --quick-add-key <fingerprint> cv25519 encr never
   gpg --armor --export <fingerprint> > infra/backup-recipient.asc
   ```
   Commit only the public `.asc`. Back up the private key with `gpg --export-secret-keys`, to paper
   or a password manager. Without it no backup can be read.

**Schedule:** run it daily from any machine with flyctl, pg_dump and gpg, with cron or launchd:

```
15 4 * * *  cd ~/dogpark && bun scripts/backup.ts >> ~/dogpark-backup.log 2>&1
```

It needs a Fly token that can SSH into dogpark-pds and dogpark-groups and proxy to dogpark-db. An
org-scoped deploy token is the narrowest that does all three. A GitHub Actions cron job could run
it too, with `FLY_API_TOKEN` and the `BACKUP_*` values as repository secrets, but none is set up:
CI here never touches production.

**Restore from an archive:**

```sh
bun scripts/backup.ts fetch <stamp> --to ./restore
```

Then put each piece back:

- **The database:** `fly proxy 15432:5432 -a dogpark-db`, then
  `pg_restore --clean --if-exists --no-owner -h 127.0.0.1 -p 15432 -U postgres -d dogpark ./restore/db.dump`.
  Stop dogpark-web first (`fly scale count 0 -a dogpark-web`), then deploy it again.
- **The PDS:** `infra/pds/README.md`, "Restore".
- **The group host and `host-secrets.json`:** `infra/groups/README.md`, "Restore".

**Rehearsed** on 2026-12-15, locally, against the self-hosted compose (`infra/selfhost`, the same
images), with an S3-compatible server in Docker:

1. Seeded: a database row, a person's account with a post, the group host's keys, an uploaded
   file.
2. `bun scripts/backup.ts --target compose`. Five pieces were encrypted and sent. The encrypted
   files did not contain the plain text.
3. Every volume was wiped, and the services started empty.
4. `fetch` (in a container holding the private key) verified every checksum.
5. Restored by the steps in `docs/self-hosting.md`.

After the restore:

- the row was back
- the person signed in with their old password, and their post had the same CID
- the group host served the same `did:web` key
- the file was back
- the web app's service account connected

The Fly side of the same commands (`fly proxy` + `pg_dump`, `fly ssh` + `sftp get`) has not been
run.

## What it costs

Fly list prices per month, read 2026-12-15. The prices the owner's dashboard (`/admin`) uses are in
`src/lib/server/platform/costs.ts`: change them there, and this table only if the machines change.

| | |
| --- | --- |
| dogpark-web, shared-cpu-2x 2 GB | $13.39 |
| dogpark-db, shared-cpu-1x 1 GB + 5 GB volume | $6.70 + $0.75 = $7.45 |
| dogpark-pds, shared-cpu-1x 1 GB + 5 GB volume | $6.70 + $0.75 = $7.45 |
| dogpark-groups, shared-cpu-1x 512 MB + 5 GB volume | $3.69 + $0.75 = $4.44 |
| Certificates: 4 hostnames (dogpark.space, www, pds, groups) | $0 (the first 10 are free) |
| Wildcards: `*.dogpark.space`, `*.pack.dogpark.space`, `*.groups.dogpark.space` | 3 × $1 = $3.00 |
| Snapshots, 30 days of three small volumes | $0 while under 10 GB in all ($0.08/GB after) |
| IPv4 (shared) and IPv6 | $0 |
| Media | about $0 at launch: $0.02/GB stored a month (Tigris), $0.02/GB sent (Fly's outbound traffic in North America: every view streams through the web app) |
| **Total** | **13.39 + 7.45 + 7.45 + 4.44 + 3.00 = $35.73** |

On top of that:

- **Per community's own domain:** +$0.10 after 6 more hostnames, and +$1 each for member handles.
- **Off Fly:** the backup bucket costs ~$0 under 10 GB at B2. Turnstile and Resend (100 emails a day)
  have no monthly fee.

## When something is down

`fly status -a <app>`, `fly logs -a <app>`, then:

- **Everything:** check DNS and certificates. Run `bun scripts/deploy.ts` for the DNS report, and
  `fly certs setup <name> -a <app>`. Let's Encrypt allows 5 failed validations per hostname an
  hour, so fix DNS before retrying.
- **The web app:** `curl https://dogpark.space/healthz` (it answers on any host). The second line
  says where the social side is. `social: failed` with `createSession` in the logs means the
  service account's password: run `--execute accounts`, then `--execute web`. If Postgres is
  unreachable at start, pages answer 503 with Retry-After and recover by themselves:
  `fly status -a dogpark-db`.
- **Nobody can sign up:** check that dogpark-web has `PDS_ADMIN_PASSWORD` equal to the PDS's, and
  the Turnstile keys. The widget must list the hostname dogpark.space.
- **The PDS, the group host, Postgres:** their READMEs, "When it is down".

## Accounts, keys and money only the owner can provide

1. **Fly:** the org must be on a paid plan (it already runs four machines). Run
   `fly tokens create deploy -a dogpark-web --name custom-domains --expiry 8760h` into
   `FLY_CERTS_TOKEN` after the postgres step creates the app.
2. **Cloudflare Turnstile:** one widget, managed mode, hostname `dogpark.space` only. Community
   subdomains and custom domains never show it. Its site key and secret key go into
   `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`.
3. **Resend:** an API key with sending access for dogpark.space, into `PDS_EMAIL_SMTP_URL`
   (`infra/pds/README.md`). The domain's records are already there.
4. **Backups:** the off-Fly bucket and its key, and the offline gpg key (above).
5. **Namecheap:** the DNS edits in "Before the day" and in steps 3, 4 and 5.
6. **People:** tell the 7 old account holders and the 3 groups' managers (Before the day, 1).
