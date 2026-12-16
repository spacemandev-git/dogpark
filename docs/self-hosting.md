# Self-hosting one community

The same software that runs dogpark.space runs one community on one server of your own. Everything
is in `infra/selfhost/`:

- `compose.yaml`: the five services below
- `Caddyfile`: TLS and routing
- `.env.example`: settings
- `accounts.ts`: the site's own account on your PDS
- `compose.local.yaml`: a rehearsal with no public name

| Service | What | Data |
| --- | --- | --- |
| `caddy` | The only thing on the internet: TLS for every name, from Let's Encrypt | `caddy_data` (certificates) |
| `web` | The app: the sign-in and sign-up pages at your domain, and the community at `<slug>.<domain>` | `media` (uploads) |
| `postgres` | The app's database | `pg_data` |
| `pds` | Accounts: people's identities, posts and keys. Handles are `name.pack.<domain>` | `pds_data` |
| `groups` | The group host: the community's groups, at `<name>.groups.<domain>` | `groups_data` |

The install runs with `SELF_HOSTED=1`: no limits, and no mention of Onion DAO, which runs
dogpark.space and not your server. Its terms, privacy notice and support address are not shown
either, and sign-up asks for no agreement. If the people on your server need terms, they are yours to
write and publish.
Sign-up is by invite code, which a site admin makes, unless you add Turnstile keys.

## What you need

- **A server:** x86-64 (the group host image is amd64 only), 2 vCPU, 4 GB RAM, 20 GB disk or more,
  with Docker Engine and Compose v2, and ports 80 and 443 open. About $5–10 a month at Hetzner,
  OVH or DigitalOcean.
- **A domain** whose DNS you control.
- **Email for the PDS** (confirmations, password resets): any SMTP service. Resend, Postmark and
  SES all work.
- **This repository** on the server: `git clone`, then `cd infra/selfhost`.

## Domain and DNS

Two records each for IPv4 and IPv6, nothing else:

| Type | Name | Value |
| --- | --- | --- |
| A | `@` | the server's IPv4 |
| AAAA | `@` | the server's IPv6 (if it has one) |
| A | `*` | the server's IPv4 |
| AAAA | `*` | the server's IPv6 |

A wildcard covers names at any depth (RFC 4592), so `*` covers `pds.`, `groups.`, your
community's `<slug>.`, every `name.pack.` and every `<group>.groups.`. Caddy needs no DNS
credentials:

- **Names it knows** (your domain, www, `<slug>`, pds, groups) get certificates over HTTP or
  TLS-ALPN at start.
- **A person's or a group's name** gets its certificate the first time it is asked for, and only
  after the PDS (`/tls-check`) or the group host (`/tls/ask`) says it exists. Made-up names cannot
  use up Let's Encrypt's limits: 50 certificates a week for each registered domain.

## Settings

```sh
cp .env.example .env
bun ../../scripts/secrets.ts --out /tmp/dp.env   # needs Bun; or copy the values from another machine
```

Copy the generated values named in `.env.example` from `/tmp/dp.env` into `.env`, then delete
`/tmp/dp.env`. Then fill in:

- `DOMAIN` and `COMMUNITY_SLUG` (the community answers at `COMMUNITY_SLUG.DOMAIN`)
- `SERVICE_NAME` and `ACME_EMAIL`
- `POSTGRES_PASSWORD`: any long random string
- `PDS_EMAIL_SMTP_URL` and `PDS_EMAIL_FROM_ADDRESS`: both or neither; the PDS refuses only one
- Optional: `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, a Cloudflare widget for your domain.
  Without them, people sign up with an invite code. With them, `SIGNUP_COUNTRIES` (two-letter codes)
  keeps open sign-up to those countries; people elsewhere ask, and the community's admins decide.

Keep `.env` in a password manager. `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX` signs every
account's identity, and nothing can replace it.

## First start

```sh
docker compose up -d --build        # builds the three images; migrations run before the web app starts
docker compose ps                   # all healthy after a minute
docker compose run --rm --no-deps -v "$PWD/../..:/repo:ro" -w /repo --entrypoint bun web infra/selfhost/accounts.ts
docker compose restart web          # the web app now signs in as app.pack.<domain>
```

Then:

1. Make the first invite code (the PDS needs one for every account), then use it at
   `https://<domain>/signup` to make your own account:
   ```sh
   docker compose exec pds node -e 'fetch("http://127.0.0.1:3000/xrpc/com.atproto.server.createInviteCode",{method:"POST",headers:{"content-type":"application/json",authorization:"Basic "+Buffer.from("admin:"+process.env.PDS_ADMIN_PASSWORD).toString("base64")},body:JSON.stringify({useCount:1})}).then(r=>r.json()).then(j=>console.log(j.code))'
   ```
2. Put your DID in `SITE_ADMIN_DIDS` and `GROUP_HOST_ADMINS` in `.env`, then run
   `docker compose up -d`.
3. Make the community with the slug you chose. Until then `<slug>.<domain>` answers 404.

The PDS tells `bsky.network` about itself (`PDS_CRAWLERS`), and identities are registered at
plc.directory, so accounts here are real atproto accounts that the rest of the network sees. The
records Dog Park writes (`space.dogpark.*`) are described at dogpark.space. Your install publishes
nothing for them.

## Backups

```sh
bun scripts/backup.ts --target compose          # from the repository root, on the server
```

It takes five pieces:

- a `pg_dump`
- a consistent archive of the PDS and of the group host (SQLite copied with `VACUUM INTO`)
- the group host's `host-secrets.json`
- the uploaded files

Each is encrypted with gpg to your public key (`BACKUP_RECIPIENT_FILE`) and sent to an
S3-compatible bucket (`BACKUP_S3_*` in `.env`), under `selfhost-<domain>/<stamp>/`. Make the gpg
key pair on your own computer, not the server, and copy only the public key to the server
(docs/deploy.md, "Backups off Fly", shows how).

Run it daily from cron on the server:

```
15 4 * * *  cd /srv/dogpark && bun scripts/backup.ts --target compose >> /var/log/dogpark-backup.log 2>&1
```

Give the bucket a lifecycle rule (keep 90 days; keep `keys/` forever), and the key no right to
delete. Without a backup off the server, losing the server's disk loses every account for good:
people's identities are signed with keys that live only there.

## Restore

On a fresh server with the same `.env`, or on the same one, from your own computer (where the
private key is):

```sh
bun scripts/backup.ts fetch <stamp> --target compose --secrets infra/selfhost/.env --to ./restore
```

It decrypts each piece and checks it against the manifest. Copy `./restore` to the server, then,
in `infra/selfhost`:

```sh
docker compose up -d postgres caddy
docker compose rm -sf web pds groups
docker volume rm dogpark-selfhost_pds_data dogpark-selfhost_groups_data dogpark-selfhost_media
docker compose exec -T postgres psql -qU dogpark -d postgres -c "drop database dogpark with (force)" -c "create database dogpark owner dogpark"
docker compose exec -T postgres pg_restore -U dogpark -d dogpark --no-owner < restore/db.dump
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" --entrypoint tar pds -xzf /restore/pds.tar.gz -C /pds
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" --entrypoint tar groups -xzf /restore/groups.tar.gz -C /data
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" --entrypoint install groups -m 600 -o 1000 -g 1000 /restore/host-secrets.json /data/host-secrets.json
docker compose run --rm --no-deps -v "$PWD/restore:/restore:ro" --entrypoint tar web -xzf /restore/media.tar.gz -C /data/media
docker compose up -d
```

The data goes into fresh, empty volumes; nothing is merged. These are the exact commands of the
rehearsal on 2026-12-15 (docs/deploy.md, "Backups off Fly"). Afterwards the person signed in with
their old password, their post had the same CID, the group host served the same key, and the
database row and the uploaded file were back.

## Upgrades

```sh
git pull
docker compose build && docker compose up -d     # migrations run first; a failed one stops the web app from starting
```

**Back up first.** Migrations only go forward. The PDS and the group host are pinned by version
and digest in `infra/pds/Dockerfile` and `infra/groups/Dockerfile`, and move when this repository
moves them. Read their READMEs' "Upgrades" before you pull a change to either.

## Trying it locally

`compose.local.yaml` runs the same stack on a laptop without a public name. Caddy uses its own
local CA, and the services reach each other through Caddy, trusting that CA.

1. Use a `.env.local` with:
   - `DOMAIN=dogpark.test`, not `.localhost`, which runtimes resolve to their own loopback
   - `HTTP_PORT=18080` and `HTTPS_PORT=18443`
   - `PLC_URL` set to a PLC directory of your own. Never register made-up names at plc.directory.
   - `PDS_CRAWLERS=` (empty)
2. Run:
   ```sh
   docker compose --env-file .env.local -f compose.yaml -f compose.local.yaml up -d --build
   ```
3. After the first start, make Caddy's root certificate readable to the other containers, then
   restart them:
   ```sh
   docker compose --env-file .env.local -f compose.yaml -f compose.local.yaml exec caddy sh -c 'chmod a+x /data /data/caddy /data/caddy/pki /data/caddy/pki/authorities /data/caddy/pki/authorities/local && chmod a+r /data/caddy/pki/authorities/local/root.crt'
   ```
4. From the host:
   ```sh
   curl --cacert root.crt --resolve dogpark.test:18443:127.0.0.1 https://dogpark.test:18443/healthz
   ```

**Checked this way on 2026-12-15** (Apple silicon, the amd64 images under emulation):

- All five services came up healthy, and migrations ran.
- `accounts.ts` made `app.pack.dogpark.test`, and the web app's social side connected through the
  PDS to the group host (`social: ready`, and the group sweep succeeded).
- Caddy served the site, `www` (a redirect to the apex), the community host, pds and groups.
- `https://app.pack.dogpark.test/.well-known/atproto-did` got an on-demand certificate and
  answered the DID. Made-up `nobody.pack.` and `made-up.groups.` names got no certificate.
- The OAuth client metadata named `https://dogpark.test`.
- The backup and restore above.

The web image was built from a copy of the checkout in which `vite.config.ts` only warns on
prerender errors. Other work in progress broke the build of the working tree that day (`/offline`
failed to prerender).

## What could not be checked

- Let's Encrypt for real: a public domain, HTTP-01 or TLS-ALPN, and the on-demand flow against the
  real CA. Locally Caddy signed everything itself.
- plc.directory, bsky.network crawling, and federation with other servers, which all need public
  names. Locally the PLC was a test directory.
- Email: no SMTP server was set.
- The sign-up form with that code, the community-creation flow, and Turnstile. The invite command
  itself was run and printed a code.
- A real x86-64 server. The rehearsal ran under emulation, and the group host's measured memory
  is from that.
- The `PDS_DISABLE_SSRF_PROTECTION` relaxation in `compose.local.yaml` exists only because every
  name there is a private address. On a real server the names are public, the protection stays
  on, and the PDS reaching `groups.<domain>` on its own server's public address (hairpin) was not
  tested.
