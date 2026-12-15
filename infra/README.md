# Running Dog Park on Fly.io

The operator's runbook: first deploy, DNS, secrets, upgrades, rollbacks, backups and restore,
costs, and what to check when something is down. How the system fits together is in
`/CLAUDE.md`; this file covers running it.

Deploying is done by the owner, from a laptop with `flyctl`, `bun` and the `spacetime` CLI
(2.17.x). Nothing here runs on its own.

## What runs where

| Fly app | Hostnames | Image (directory) | Volume | Machine |
| --- | --- | --- | --- | --- |
| `dogpark-app` | `dogpark.space`, `www.dogpark.space` | built from the repo (`infra/app`) | none | shared-cpu-2x, 2 GB |
| `dogpark-pds` | `pds.dogpark.space`, `*.dogpark.space` | `ghcr.io/bluesky-social/pds:0.4.600` (`infra/pds`) | `pds_data` → `/pds` | shared-cpu-1x, 1 GB |
| `dogpark-groups` | `groups.dogpark.space`, `*.groups.dogpark.space` | `ghcr.io/bluesky-social/group-host:0.14.0` + Caddy (`infra/groups`) | `groups_data` → `/data` | shared-cpu-1x, 1 GB |
| `dogpark-stdb` | `db.dogpark.space` | `clockworklabs/spacetime:v2.17.0` + Caddy (`infra/stdb`) | `stdb_data` → `/stdb` | shared-cpu-2x, 2 GB |
| Tigris bucket | none (private) | | `MEDIA_BUCKET` (default `dogpark-media`) | |

All four run in `iad` and **exactly one machine each**. Every `fly deploy` passes `--ha=false`.
Why, per app:

- **dogpark-app**: the reconciler, push delivery and caches live in the process (comment at the
  top of `infra/app/fly.toml` says what would have to change to run more).
- **dogpark-pds** and **dogpark-stdb**: their data is SQLite / SpacetimeDB on one volume.
- **dogpark-groups**: never two hosts, ever (its database is the groups' repos). Enforced by one
  volume, in-place rolling updates, `--ha=false`, and a boot check that refuses to start if Fly's
  private DNS lists another machine of the app (`infra/groups/single-machine.mjs`). Never run
  `fly scale count 2`, `fly machine clone`, or a bluegreen/canary deploy on it.

Inside the machines:

- **dogpark-groups**: Caddy on :8080 splits paths: `/xrpc/*`, `/oauth/*`, `/.well-known/*`,
  `/img/*` and any request for a group's own address go to the host (:2600, including the
  firehose WebSocket), everything else to the console (:2601). `/tls/ask` is not exposed.
- **dogpark-stdb**: Caddy on :8080 is the only public service and passes exactly
  `POST|OPTIONS /v1/identity/websocket-token` and `GET /v1/database/dogpark/subscribe` (what the
  TypeScript SDK calls); everything else is 404. SpacetimeDB itself listens on `[::]:3000`, which
  only the private network reaches: the API at `ws://dogpark-stdb.internal:3000`, and the deploy
  script through `fly proxy`. Anything in the same Fly organization can reach that port, so keep
  the organization to Dog Park.

## Secrets

All of them live in one local, git-ignored file, `infra/.secrets.env`, which `scripts/deploy.ts`
reads. Make it once:

```sh
bun run secrets:generate > infra/.secrets.env   # prints fresh values; never writes a file itself
$EDITOR infra/.secrets.env                       # fill in the blanks it leaves
```

Keep a copy of that file somewhere backed up and private (a password manager). Several values
cannot be regenerated without breaking things.

| Name | Goes to | Made by | Cost of changing it |
| --- | --- | --- | --- |
| `APP_SECRET` | dogpark-app | generate | Every stored OAuth session becomes unreadable: everyone signs in again. Media and ticket tokens in flight stop working. |
| `OAUTH_PRIVATE_JWK` | dogpark-app | generate | The OAuth client's key; existing sessions may need to sign in again. |
| `OIDC_PRIVATE_JWK` | dogpark-app | generate | SpacetimeDB refetches the JWKS; tokens already issued (1 h) stop working. Do **not** change `OIDC_ISSUER`, which is the database owner's identity. |
| `SERVICE_ACCOUNT_PASSWORD` | dogpark-app; deploy (accounts step) | generate | Re-run `bun run deploy --only accounts`: it sets the account's password to match, then deploy the app. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | dogpark-app | generate | Every web push subscription must be made again. |
| `FCM_SERVICE_ACCOUNT` | dogpark-app | Firebase console | Optional. |
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRODUCTION` | dogpark-app | Apple developer account | Optional. `APNS_KEY` is the .p8: `APNS_KEY="""` then its lines, then `"""` on a line of its own. |
| `BUCKET_NAME`, `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | dogpark-app | `fly storage create` sets them on the app directly | Leave empty in the file unless reattaching an existing bucket. |
| `PDS_JWT_SECRET` | dogpark-pds | generate | Every PDS session ends. |
| `PDS_ADMIN_PASSWORD` | dogpark-pds and dogpark-app | generate | Change it in the file, then `bun run deploy --only secrets` and deploy both the PDS and the app: the app issues invite codes with it, and until both match, Settings → Invite codes says the PDS refused the password. Without it on the app those screens say invite codes are not available. |
| `SITE_ADMIN_DIDS` | dogpark-app | your own DID(s) | Not secret. Comma-separated DIDs of Dog Park's site admins, the only people who may issue invite codes (Settings → Invite codes). Empty means nobody can. |
| `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX` | dogpark-pds | generate | **Never casually.** It signs every account's PLC operations; with a new key the PDS can no longer change existing accounts' DIDs (handles, keys). Back it up apart from everything else. |
| `PDS_EMAIL_SMTP_URL` | dogpark-pds | your email provider | **Required**: the PDS refuses to start with a from-address and no SMTP URL. e.g. `smtps://resend:<key>@smtp.resend.com:465/` |
| `PDS_HCAPTCHA_SITE_KEY`, `_SECRET_KEY`, `_TOKEN_SALT` | dogpark-pds | hCaptcha | Optional: all three turn on a captcha at sign-up. |
| `LEXICON_ACCOUNT_PASSWORD` | deploy only | generate | As the service account. |
| `GROUP_HOST_ADMINS` → `HOST_ADMINS` | dogpark-groups | your own DID(s) | Not secret; operators may read the host's logs, add founders, and always start groups. |
| `GROUP_HOST_MODE` → `INVITE_REQUIRED` | dogpark-groups | `open` or `founders` | `open` (default): anyone signed in may start a group. `founders`: only people an operator made founders may, in Dog Park too. |
| `FLY_ORG`, `FLY_REGION`, `MEDIA_BUCKET`, `ACCOUNT_EMAIL_DOMAIN` | deploy only | you | Not secrets. `FLY_REGION` must equal `primary_region` in each `fly.toml`. |

Secrets reach flyctl on stdin (`fly secrets import --stage`), never on a command line, and the
deploy script prints only their names. `fly secrets import` treats an unquoted `#` as a comment,
so the script quotes every value and refuses one that flyctl would still cut.

Everything that is not secret is in each app's `fly.toml` `[env]`.

### Who may create an account

The PDS is **invite-only** (`PDS_INVITE_REQUIRED=true` in `infra/pds/fly.toml`). "Create account"
in Dog Park still opens the PDS's own sign-up page, which now asks for an invite code. People who
already have an atproto account elsewhere (Bluesky or any other PDS) sign in with it and need no
code. Accounts never earn codes of their own (`PDS_INVITE_INTERVAL` is unset).

Codes are issued by Dog Park's site admins: the DIDs in `SITE_ADMIN_DIDS`, set on `dogpark-app`.
A site admin sees **Settings → Site admin → Invite codes**, where they make a code (good for 1 to
100 accounts, with an optional note of who it is for), copy it, see every code with who used it,
and switch one off. The app calls the PDS's admin API for this with its copy of
`PDS_ADMIN_PASSWORD`; the notes are kept, sealed, in SpacetimeDB's `kv_secret`. Codes made
another way (the deploy script's `accounts` step, which mints its own one-use code, or `goat`)
show in the same list, marked as made outside Dog Park.

To find your DID for `SITE_ADMIN_DIDS`: `curl https://<your handle>/.well-known/atproto-did`
for a `*.dogpark.space` handle, or the `did` in `https://dogpark.space/api/me` while signed in.

Without the app, an operator can issue a code straight from the PDS over a tunnel:

```sh
fly proxy 13000:3000 -a dogpark-pds &
curl -s -u "admin:$PDS_ADMIN_PASSWORD" -H 'content-type: application/json' \
  -d '{"useCount":1}' http://127.0.0.1:13000/xrpc/com.atproto.server.createInviteCode
```

### Who may start a group

Default (`GROUP_HOST_MODE=open`): `INVITE_REQUIRED=false`. "Create group" in Dog Park starts a
group as the signed-in person with `org.atgrp.internal.createGroup`, and this is the mode that was
built and tested end to end. Its cost: any atproto account can start a group on this host without
using Dog Park at all, in the host's console or by calling it. The host's own limit on groups per
person still applies.

`GROUP_HOST_MODE=founders` sets `INVITE_REQUIRED=true`: only founders can start a group, in Dog
Park as well. Someone becomes a founder when an operator (`HOST_ADMINS`) adds them or they redeem
an invite code in the console.

Not built: Dog Park vouching for its own people, so that the host is closed to everyone else
while every Dog Park member can still create groups. The group host supports it
(`FOUNDER_ISSUERS=did:web:dogpark.space`, and an admission JWT the app signs for
`org.atgrp.internal.redeemAdmission`; see the group host's `docs/design/groups.md`, "An app
vouching for someone"). It needs the API to serve `/.well-known/did.json` naming an `#atproto`
key, sign the admission, and redeem it as the person before `createGroup`.

## First deploy

1. **Prerequisites.** A Fly account (`fly auth login`) whose organization is on **Pay As You Go**,
   the domain's DNS, an SMTP provider, and on this machine `flyctl`, `bun` 1.3.x and the
   `spacetime` CLI 2.17.x (it builds the module). Fly's Free plan cannot run this: it allows
   three machines (there are four here), refuses a volume over 5 GB, and has no partner
   extensions, which is what the Tigris bucket is. On it the `resources` step stops at the first
   volume, after the apps and addresses are made; change the plan and run the deploy again.
2. **Secrets file**, as above. Fill in at least `PDS_EMAIL_SMTP_URL`, `GROUP_HOST_ADMINS`,
   `FLY_ORG`.
3. **Look first:** `bun run deploy --dry-run` prints every command, runs none, and needs no login.
4. **Deploy:** `bun run deploy`. It inspects what exists, lists what it will create (apps, IPs,
   volumes, the bucket), asks, then runs the steps:
   `preflight → resources → secrets → certs → pds → groups → accounts → lexicons → app → oidc → stdb → publish → ready → dns`.
   The app signs the service account in at boot, so `accounts` comes before `app`. Its `/healthz`
   answers 503 until it is connected to a published database, which only happens after `publish`,
   so Fly checks the app at `/livez` (up as soon as it serves) and `ready` waits for `/healthz`.
5. **DNS.** The `certs` step prints the records (below). Create them as soon as they are shown.
   The `oidc` step waits up to five minutes for `https://dogpark.space/.well-known/openid-configuration`;
   if DNS isn't live yet it stops and tells you to resume with `bun run deploy --from oidc`.

Every step is safe to repeat, and `--from <step>` / `--only <step>` resume or redo one. A failure
prints the exact resume command.

### DNS records

The deploy prints them with the real addresses (`fly ips list -a <app>`); the shape is:

| Name | Type | Value | For |
| --- | --- | --- | --- |
| `dogpark.space` | A, AAAA | dogpark-app's shared IPv4 and IPv6 | the app |
| `www.dogpark.space` | A, AAAA | dogpark-app | the app |
| `pds.dogpark.space` | A, AAAA | dogpark-pds | the PDS |
| `*.dogpark.space` | A, AAAA | dogpark-pds | account handles (`alice.dogpark.space`) |
| `_acme-challenge.dogpark.space` | CNAME | `fly certs setup '*.dogpark.space' -a dogpark-pds` shows it | the wildcard certificate (DNS-01) |
| `groups.dogpark.space` | A, AAAA | dogpark-groups | the group host and console |
| `*.groups.dogpark.space` | A, AAAA | dogpark-groups | group handles |
| `_acme-challenge.groups.dogpark.space` | CNAME | `fly certs setup '*.groups.dogpark.space' -a dogpark-groups` | the wildcard certificate |
| `db.dogpark.space` | A, AAAA | dogpark-stdb | SpacetimeDB's public face |
| `_lexicon.dogpark.space` | TXT | `did=<DID of lexicons.dogpark.space>` (the accounts step prints it) | lexicon resolution for `space.dogpark.*` |

`pds.`, `groups.`, `db.` and `www.` are explicit records, so they win over the `*.dogpark.space`
wildcard. Fly validates the single names over TLS-ALPN (it needs the AAAA record) and the
wildcards over DNS-01 (the CNAMEs). Do not put a proxying CDN in front. Check with
`fly certs check <hostname> -a <app>`.

### After the first deploy

- Create the `_lexicon` TXT record the `accounts` step printed. **Nobody can sign in without
  it**: the PDS finds the permission set the app asks for (`space.dogpark.authFull`) through
  that record, in the lexicons the `lexicons` step published, and until it can the welcome page
  says "Dog Park could not reach its sign-in server" (the app's log has "Unable to resolve
  Lexicon schema"). The PDS remembers a failed lookup for five minutes, so a sign-in tried
  before the record existed keeps failing for that long after it does. After changing a file in
  `/lexicons`, run `bun run deploy --only lexicons`.
- Check, from outside:
  `curl https://pds.dogpark.space/xrpc/_health`,
  `curl https://groups.dogpark.space/xrpc/_health`,
  `curl https://app.dogpark.space/.well-known/atproto-did` (the service account's DID),
  `curl https://dogpark.space/healthz`,
  and that `https://db.dogpark.space/v1/ping` answers **404** (the database's admin API is not public).
- Make yourself an invite code (Settings → Invite codes, as a DID in `SITE_ADMIN_DIDS`), sign up
  a test account through the app with it, and confirm the verification email arrives.
- When the phone apps are signed, set `ANDROID_CERT_FINGERPRINTS` (the SHA-256 of the Android
  signing certificate; Play App Signing shows it if Google signs the release) and `APPLE_APP_IDS`
  (`<Apple team ID>.space.dogpark.app`) in `infra/app/fly.toml` and deploy the app. Shared event
  links then open the apps; until then they open the website. Check with
  `curl https://dogpark.space/.well-known/assetlinks.json`.
- When `https://dogpark.space` has a logo and privacy/terms pages, set `PDS_LOGO_URL`,
  `PDS_PRIVACY_POLICY_URL`, `PDS_TERMS_OF_SERVICE_URL` (infra/pds/fly.toml) and `LOGO_URL`,
  `PRIVACY_POLICY_URL`, `TERMS_OF_SERVICE_URL` (infra/groups/fly.toml), then deploy those two.

## Day to day

```sh
bun run deploy --only app                 # ship the API and web app
bun run deploy --only publish             # publish a new module (after `bun run deploy --only stdb` if the server changed)
fly logs -a dogpark-app                   # each app the same way
fly ssh console -a dogpark-groups         # a shell in the machine (root)
```

## Upgrades

Read the upstream changelog first, take a backup (below), then upgrade one app at a time.

- **App.** `bun run deploy --only app`. A few seconds of downtime: the rolling strategy stops the
  one machine and starts the new one.
- **PDS.** Find the new tag and digest (`docker buildx imagetools inspect ghcr.io/bluesky-social/pds:<tag>`),
  put both in `infra/pds/Dockerfile`, `bun run deploy --only pds`. The tag scheme is
  `0.4.<pds package version>` (0.4.600 bundles `@atproto/pds` 0.6.0). Watch `/xrpc/_health`'s
  `spacesMigration` after an upgrade that migrates spaces.
- **Group host: one at a time, never two.** Change the version and digest in
  `infra/groups/Dockerfile`, then `bun run deploy --only groups`. The machine has a volume, so Fly
  updates it in place: the old host stops (finishing requests for up to 30 s), then the new one
  starts. Never use another strategy. The host holds keys that cannot be replaced, so move one
  version at a time and read `CHANGELOG.md` for each.
- **SpacetimeDB: server, module and SDK together.** The image tag (`infra/stdb/Dockerfile`), the
  CLI on the deploying machine, `spacetimedb` in `spacetime/package.json`, and the generated
  bindings in `packages/stdb` must be the same version. Order: snapshot the volume, deploy the
  server (`--only stdb`), publish the module built with the new version (`--only publish`), then
  deploy the app and clients with the regenerated bindings. One machine, stopped then started:
  clients reconnect.
- **Caddy** (in groups and stdb) is pinned in each Dockerfile (`caddy:2.11.9`).

## Rollbacks

- **An image:** `fly releases -a <app> --image` lists past images; redeploy one with
  `fly deploy --config infra/<dir>/fly.toml --image <image ref> --ha=false` (the app's config
  needs no `--dockerfile` with `--image`).
- **Data:** a release that migrated a database (the group host, the PDS, a SpacetimeDB module
  migration) may not run on the old version. Roll the data back with the image: restore the
  volume from the snapshot taken before the upgrade (below).
- **A module:** republish the previous commit's module (`git checkout <commit> -- spacetime packages/stdb`
  in a scratch worktree, then `bun run deploy --only publish`).
- **A module that changes what apps read:** SpacetimeDB refuses to publish a module whose tables
  differ in a way connected apps would notice, a new column included, and the step fails with
  "Publishing aborted by user" and changes nothing. Publish it with
  `bun run deploy --only publish --break-clients`. The flag never deletes data. The website is
  built with the API, so deploy `app` in the same run. A phone app is built against one shape of
  each table, and SpacetimeDB counts a new column as breaking for apps built before it, so once
  the phone apps are out, put a new field in one of a table's JSON columns rather than adding a
  column (CLAUDE.md, "Schema changes").

## Backups

**Automatic:** Fly snapshots each volume daily; the deploy keeps them **30 days**
(`--snapshot-retention 30`, and `snapshot_retention = 30` in each `fly.toml`). A snapshot is a
crash-consistent copy of the whole volume. Take one on demand before any upgrade:

```sh
fly volumes list -a dogpark-groups               # the volume id
fly volumes snapshots create <volume id> -a dogpark-groups
fly volumes snapshots list <volume id> -a dogpark-groups
```

**Manual, off Fly** (run them on a schedule you keep; nothing here runs them for you):

- **Group host.** A live, consistent copy (SQLite `VACUUM INTO` for `host.sqlite`, files as they
  are for the blobs), and `host-secrets.json` **kept apart**: it holds the rotation key of every
  group's DID, and anyone holding it can change every group's identity.

  ```sh
  fly ssh console -a dogpark-groups -C "node /usr/local/lib/dogpark/backup.mjs /data /tmp/groups.tar.gz --exclude logs.sqlite --exclude stats.sqlite --exclude host-secrets.json --exclude .maintenance"
  fly ssh sftp get /tmp/groups.tar.gz ./groups-$(date +%F).tar.gz -a dogpark-groups
  fly ssh sftp get /data/host-secrets.json ./host-secrets.json -a dogpark-groups   # store separately, encrypted
  fly ssh console -a dogpark-groups -C "rm /tmp/groups.tar.gz"
  ```

- **PDS.** The PDS repository documents no backup procedure, so this is ours: the same script,
  over `/pds` (account, sequencer and every account's `store.sqlite`, each account's `key` and
  `kem_key`, and the blobs). The archive holds account signing keys: store it like a secret.
  `did_cache.sqlite` is a cache and is left out.

  ```sh
  fly ssh console -a dogpark-pds -C "node /usr/local/lib/dogpark/backup.mjs /pds /tmp/pds.tar.gz --exclude did_cache.sqlite --exclude temp --exclude .maintenance"
  fly ssh sftp get /tmp/pds.tar.gz ./pds-$(date +%F).tar.gz -a dogpark-pds
  fly ssh console -a dogpark-pds -C "rm /tmp/pds.tar.gz"
  ```

- **SpacetimeDB.** Its docs describe no online backup; what they support is copying the data
  directory (the self-hosting and key-rotation guides move it between hosts with rsync) and disk
  snapshots. So: the daily volume snapshot, and for an off-Fly copy, a short maintenance window
  in which the server is stopped and `/stdb` (data and signing keys) is archived. (While the
  flag is set, `fly apps restart` reports failing health checks: expected, the server is off.)

  ```sh
  fly ssh console -a dogpark-stdb -C "touch /stdb/.maintenance"
  fly apps restart dogpark-stdb                  # boots without SpacetimeDB
  fly ssh console -a dogpark-stdb -C "tar -czf /tmp/stdb.tar.gz -C /stdb data keys"
  fly ssh sftp get /tmp/stdb.tar.gz ./stdb-$(date +%F).tar.gz -a dogpark-stdb
  fly ssh console -a dogpark-stdb -C "sh -c 'rm /stdb/.maintenance /tmp/stdb.tar.gz'"
  fly apps restart dogpark-stdb
  ```

- **Secrets.** `infra/.secrets.env` in a password manager. It is the only copy of
  `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`, `APP_SECRET` and the JWKs.

**Not covered, plainly:**

- **Media in Tigris.** Buckets made by `fly storage create` have no snapshots or versioning, and
  nothing here copies the bucket. A deleted or overwritten object is gone. (Tigris snapshots exist
  only on buckets created with them; see fly.io/docs/tigris, "Snapshots and forks".)
- **Anything newer than the last snapshot.** Daily snapshots mean up to a day of app-private data
  (RSVPs, tickets, notifications, encrypted chats) can be lost if the SpacetimeDB volume's host
  fails. The atproto-mirrored part of the index can be rebuilt from atproto by the reconciler;
  the app-private part cannot.
- **Snapshots live with Fly**, in the same region; the manual archives are the only off-Fly copies,
  and only as fresh as your last run.
- **Logs and stats** of the group host (`logs.sqlite`, `stats.sqlite`) are deliberately excluded.

## Restore

**From a Fly snapshot** (any of the three volumes; groups shown):

```sh
fly volumes list -a dogpark-groups                                   # old volume id
fly volumes snapshots list <old volume id> -a dogpark-groups         # pick a snapshot
fly volumes create groups_data --snapshot-id <snapshot id> -s 5 -r iad -a dogpark-groups --yes
fly machine list -a dogpark-groups
fly machine destroy <machine id> -a dogpark-groups --force           # the host must never run twice
fly volumes destroy <old volume id> -a dogpark-groups                # exactly one groups_data must remain;
                                                                     # its snapshots stay restorable
bun run deploy --only groups                                         # makes the machine on the restored volume
```

**From a manual archive** (groups shown; PDS and SpacetimeDB the same with their paths):

```sh
fly ssh console -a dogpark-groups -C "touch /data/.maintenance"
fly apps restart dogpark-groups                                # boots without the host
fly ssh sftp put ./groups-<date>.tar.gz /tmp/restore.tar.gz -a dogpark-groups
fly ssh sftp put ./host-secrets.json /tmp/host-secrets.json -a dogpark-groups
fly ssh console -a dogpark-groups -C "sh -c 'find /data -mindepth 1 -maxdepth 1 ! -name .maintenance -exec rm -rf {} + && tar -xzf /tmp/restore.tar.gz -C /data && mv /tmp/host-secrets.json /data/ && chmod 600 /data/host-secrets.json && chown -R 1000:1000 /data && rm /data/.maintenance /tmp/restore.tar.gz'"
fly apps restart dogpark-groups
```

For the PDS the directory is `/pds` (owned by root, no chown); for SpacetimeDB it is `/stdb`
(`chown -R spacetime:spacetime /stdb`, uid 1000). Both of these procedures were rehearsed
locally against the images in this directory: a restored PDS signs its accounts in, a restored
group host serves the same DID document, a restored SpacetimeDB answers with its rows.

## Costs

From fly.io/docs/about/pricing (read 2026-12-07), for the sizes in these `fly.toml` files, in `iad`,
running all month:

| Item | Monthly |
| --- | --- |
| dogpark-app, shared-cpu-2x 2 GB | $13.39 |
| dogpark-stdb, shared-cpu-2x 2 GB | $13.39 |
| dogpark-pds, shared-cpu-1x 1 GB | $6.70 |
| dogpark-groups, shared-cpu-1x 1 GB | $6.70 |
| 3 volumes × 5 GB × $0.15/GB | $2.25 |
| Certificates: 5 single hostnames (first 10 free) + 2 wildcards × $1 | $2.00 |
| Shared IPv4 and IPv6 addresses | $0 |
| **Fixed total** | **$44.43** |

The volumes are 5 GB each because Fly refused anything larger on a new account ("size_gb must be
between 1GB and 5GB", on Pay As You Go). One can be grown in place later with
`fly volumes extend <volume id> -s <GB> -a <app>`; it cannot be shrunk.

Plus usage: volume snapshots $0.08/GB-month beyond the first 10 GB free (incremental, by data
stored); outbound data $0.02/GB in North America and Europe; Tigris (tigrisdata.com/pricing, read
2026-12-07): standard storage $0.02/GB-month, Class A requests $0.005 per 1,000, Class B $0.0005
per 1,000, egress free.

## When something is down

Start with `fly status -a <app>` and `fly logs -a <app>`, then:

- **Everything is down.** DNS and certificates: `dig +short dogpark.space AAAA`,
  `fly certs check dogpark.space -a dogpark-app`. Let's Encrypt allows 5 failed validations per
  hostname per hour; fix DNS before retrying.
- **The app.** `curl https://dogpark.space/healthz` (503 `"index":"connecting"` means it is up but
  not connected to SpacetimeDB). Logs for config errors (it refuses to start on a missing variable
  and names it). It also exits at boot if `app.dogpark.space` cannot sign in to the PDS
  (`createSession` errors): run `bun run deploy --only accounts`, which resets that password. If it cannot reach SpacetimeDB:
  `fly ssh console -a dogpark-app -C "getent ahostsv6 dogpark-stdb.internal"` must print an address
  (it lists only *started* machines), and `dogpark-stdb` must be running.
- **Clients connect but see nothing / get 401 from db.dogpark.space.** SpacetimeDB fetches
  `https://dogpark.space/.well-known/openid-configuration` and its JWKS to check every token: the
  app must be up and reachable over the internet from the stdb machine. `fly logs -a dogpark-stdb`
  shows "Fetching key for issuer".
- **The PDS.** `curl https://pds.dogpark.space/xrpc/_health`. "Partial email config" in its logs
  means `PDS_EMAIL_SMTP_URL` is missing. Handles not resolving: `curl https://<name>.dogpark.space/.well-known/atproto-did`
  must reach the PDS (the `*.dogpark.space` records and wildcard certificate). Relay not seeing
  posts: the PDS README's "Fixing a Relay desync".
- **The group host.** `curl https://groups.dogpark.space/xrpc/_health` (the host) and
  `curl https://groups.dogpark.space/_app/version.json` (the console). A machine that keeps
  exiting with "refusing to start: machine(s) … already running" means a second machine exists:
  `fly machine list -a dogpark-groups`, and destroy the one without the volume. Its operators can
  read its own logs: `atgrp admin logs --level warn`.
- **SpacetimeDB.** `curl https://db.dogpark.space/healthz` (200 only if SpacetimeDB answers
  behind Caddy). Machine out of memory (`fly logs` shows OOM): the index outgrew the VM; raise
  `memory` in `infra/stdb/fly.toml` and deploy.
- **A machine booted but its server isn't running.** Look for a leftover `.maintenance` file on
  the volume (`/data`, `/pds`, `/stdb`); the boot log says so.
