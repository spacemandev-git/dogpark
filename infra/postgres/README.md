# dogpark-db: Dog Park's Postgres on Fly

One unmanaged Fly Postgres cluster with a single node, `dogpark-db`, in `iad` (the same region as
`dogpark-web` and `dogpark-pds`). Only `dogpark-web` uses it, over Fly's private network
(`dogpark-db.flycast:5432` / `.internal`); it has no public address.

Commands checked against flyctl v0.5.28 (`fly postgres --help`, `fly postgres create --help`,
`fly postgres attach --help`, `fly volumes --help`), December 2026. `bun scripts/deploy.ts postgres`
prints the same commands in order after its read-only checks.

## What "unmanaged" means for you

Fly runs the machine and the volume; **you** run Postgres. Fly's support does not cover it.

- **No failover.** One node: if its host fails, the database is down until the machine comes back
  or you restore it elsewhere (below). A second node (`fly machine clone`) would give a standby,
  at twice the cost; not done here.
- **No managed backups.** What you get: daily volume snapshots (kept 30 days once you set the
  retention below), and whatever `pg_dump` routine you run yourself. WAL archiving to a Tigris
  bucket (`fly postgres backup enable`) is available but off; turn it on for point-in-time restore
  if the data grows to matter more than a day's loss.
- **Upgrades are yours** (below): minor image updates with `fly image update`, major versions by
  dump and restore into a new cluster.
- **Disk is yours to watch.** The volume does not grow by itself: `fly volumes list -a dogpark-db`
  and `fly volumes extend` (it can grow, never shrink).

## Create it (first time)

```sh
# 1. The cluster: one node, 1 GB shared CPU, 5 GB volume. Passing every sizing flag skips the
#    preset list, and with it the "scale to zero" question (it must not scale to zero).
fly postgres create \
  --name dogpark-db --org <your org> --region iad \
  --initial-cluster-size 1 --vm-size shared-cpu-1x --vm-memory 1024 --volume-size 5
```

It prints the `postgres` superuser password **once**. Run through `scripts/deploy.ts`, the password
is hidden on screen and written into `infra/.secrets.env` as `POSTGRES_SUPERUSER_PASSWORD` (which
nothing deploys; it is there so it is backed up with the rest). Run by hand, save it yourself.
Either way, put it in your password manager.

```sh
# 2. Snapshots: daily, kept 30 days (the default is 5).
fly volumes list -a dogpark-db                       # the volume id (vol_…)
fly volumes update <volume id> -a dogpark-db --scheduled-snapshots --snapshot-retention 30

# 3. Give dogpark-web its own database and user. This sets DATABASE_URL as a secret on
#    dogpark-web (staged: it reaches the machine on the next deploy).
fly postgres attach dogpark-db --app dogpark-web --database-name dogpark --database-user dogpark_web
```

`attach` makes the user a superuser unless you pass `--superuser=false`. The migrations need only
what a database owner has (the one extension, `pgcrypto`, is a trusted extension), so
`--superuser=false` should work; it has not been tried on Fly, so the default is kept above. If you
use it and the first release fails on `CREATE EXTENSION`, run as `postgres`:
`fly postgres connect -a dogpark-db -d dogpark` then `CREATE EXTENSION IF NOT EXISTS pgcrypto;`.

The first `fly deploy` of `dogpark-web` runs the migrations as its release command.

## Connect from your machine

Through a WireGuard tunnel (needs `psql` locally):

```sh
fly proxy 15432:5432 -a dogpark-db          # leave it running in one terminal
psql "postgres://postgres:<superuser password>@localhost:15432/dogpark"
```

Or a console on the machine itself, no local client needed:

```sh
fly postgres connect -a dogpark-db -d dogpark
```

To run a script from this repository against production (a one-off data fix, for one), point
`DATABASE_URL` at the tunnel: `DATABASE_URL=postgres://postgres:<password>@localhost:15432/dogpark`.

## Backups

**Volume snapshots** (automatic, daily, 30 days). Take one by hand before anything risky:

```sh
fly volumes list -a dogpark-db
fly volumes snapshots create <volume id> -a dogpark-db
fly volumes snapshots list <volume id> -a dogpark-db
```

A snapshot is crash-consistent: Postgres recovers from it as from a power cut. It lives with Fly,
in the same region.

**`pg_dump`, off Fly** (run it yourself on a schedule; nothing runs it for you). A custom-format
dump of the one database, through the tunnel above:

```sh
fly proxy 15432:5432 -a dogpark-db &
pg_dump --format=custom --no-owner --no-privileges \
  --dbname "postgres://postgres:<password>@localhost:15432/dogpark" \
  --file "dogpark-$(date +%F).dump"
kill %1
```

Your local `pg_dump` must be the server's major version or newer (`fly image show -a dogpark-db`).
The dump holds people's emails and every community's data: store it encrypted. `scripts/backup.ts`
does this, encrypted, on a schedule (docs/deploy.md, "Backups off Fly").

## Restore

**From a snapshot** (the whole volume, as of that day):

`fly postgres create` can start a new cluster from a snapshot, which leaves the old one untouched
until you are sure:

```sh
fly volumes list -a dogpark-db
fly volumes snapshots list <volume id> -a dogpark-db                  # pick one
fly postgres create --name dogpark-db-restore --org <your org> --region iad \
  --snapshot-id <snapshot id> \
  --initial-cluster-size 1 --vm-size shared-cpu-1x --vm-memory 1024 --volume-size 5

# The restored data still has the dogpark_web user and its password. Point the app at the new
# cluster by changing only the host in its connection string:
fly ssh console -a dogpark-web -C "printenv DATABASE_URL"            # …@dogpark-db.flycast:5432/dogpark
fly secrets set -a dogpark-web DATABASE_URL='postgres://dogpark_web:<same password>@dogpark-db-restore.flycast:5432/dogpark<same query string, if any>'
```

Check the site, then destroy the old cluster (`fly apps destroy dogpark-db`) when you no longer
need it; from then on, read `dogpark-db-restore` wherever this file says `dogpark-db`. Keep the
query string exactly as the old URL had it.

**From a `pg_dump` file** (into the existing database, replacing its contents):

```sh
fly proxy 15432:5432 -a dogpark-db &
pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname "postgres://postgres:<password>@localhost:15432/dogpark" dogpark-<date>.dump
kill %1
```

Stop the app first so nothing writes half-way (`fly scale count 0 -a dogpark-web`, then
`fly scale count 1 -a dogpark-web` afterwards); with `--no-owner` the restored objects belong to
`postgres`, so grant them back if the app's user is not a superuser:
`GRANT ALL ON ALL TABLES IN SCHEMA public TO dogpark_web; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO dogpark_web;`.

## Upgrades

- **Minor and image updates:** `fly image show -a dogpark-db`, take a snapshot, then
  `fly image update -a dogpark-db`. The one machine restarts: the site is down for the restart
  (its `/healthz` fails while the database is away, and Fly stops routing to it until it recovers).
- **Major versions** (e.g. 16 → 17) cannot be done in place. Make a new cluster
  (`fly postgres create --name dogpark-db2 …` with `--image-ref` for the new version if it is not
  the default), copy the data (`fly postgres import <old connection URI> -a dogpark-db2`, or
  `pg_dump`/`pg_restore` as above), `fly postgres detach dogpark-db --app dogpark-web`, attach the
  new one, deploy the app, check it, and only then destroy the old cluster.

## Costs

shared-cpu-1x with 1 GB running all month plus a 5 GB volume: about $7.45 a month in `iad`
(fly.io/docs/about/pricing, read 2026-12-15: $6.70 + 5 × $0.15). 1 GB rather than 512 MB because
the image runs repmgr and Fly's supervisor beside Postgres, and a database that runs out of memory
takes every community down with it. The volume grows in place when it needs to
(`fly volumes extend`), never shrinks. Snapshots beyond the first 10 GB are
$0.08/GB-month.
