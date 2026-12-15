# dogpark-pds: Dog Park's PDS at pds.dogpark.space

The reference atproto PDS (`ghcr.io/bluesky-social/pds:0.4.600`, `@atproto/pds` 0.6.0), unchanged,
on one Fly machine with one volume. People who have no atproto account
make one here, through dogpark.space or any community's app, with a handle under
`.pack.dogpark.space` (`alice.pack.dogpark.space`), and sign in with it everywhere. The same image
and digest run `../oniondao-webapp`'s PDS; the handle domain, sign-up and branding differ.

| | |
| --- | --- |
| Fly app | `dogpark-pds`, region `iad`, shared-cpu-1x, 1 GB |
| Hostnames | `pds.dogpark.space`, and `*.pack.dogpark.space` for handles |
| Volume | `pds_data_v2` → `/pds`, 5 GB, daily snapshots kept 30 days |
| Health | `GET /xrpc/_health` on port 3000 (Fly checks it every 30 s) |
| Files | `fly.toml` (all settings), `Dockerfile` (image pin), `start.sh` (maintenance switch), `backup.mjs`, `retire.mjs`, `seq-floor.mjs` |

Every PDS variable in `fly.toml` was checked against the image's own list
(`@atproto/pds/dist/config/env.js` inside the pinned image). The volume is `pds_data_v2` because
the old Dog Park's `pds_data` stays detached after the changeover (docs/deploy.md).

## Secrets

Set from `infra/.secrets.env` (made by `bun scripts/secrets.ts`). The changeover makes **new**
values for the first three; the old ones are kept in the old file for retiring old accounts.

| Name | What | Cost of changing it |
| --- | --- | --- |
| `PDS_JWT_SECRET` | signs the PDS's own session tokens | every PDS session ends; people sign in again |
| `PDS_ADMIN_PASSWORD` | basic-auth password for `com.atproto.admin.*` | update `dogpark-web` too (it makes invite codes) |
| `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX` | signs every account's PLC operations | **never casually**: with a new key the PDS can no longer change existing accounts' DIDs. Back it up apart from everything else. |
| `PDS_EMAIL_SMTP_URL` | how the PDS sends email | **required**: the PDS refuses to start with a from-address and no SMTP URL |

### Email (Resend)

`dogpark.space` already has Resend's records (`resend._domainkey` and `send`, checked
2026-12-15). Resend's SMTP relay takes the literal user name `resend` and an API key:

```
PDS_EMAIL_SMTP_URL=smtps://resend:<API key>@smtp.resend.com:465/
```

Make a separate API key for the PDS (permission "Sending access", domain `dogpark.space`), so it
can be revoked on its own. The from-address is `noreply@dogpark.space`; it needs no mailbox.
Resend's free plan allows 100 emails a day across the account: a busy day of sign-ups can reach that, and
then confirmation mail stops until the next day. Watch it in the first weeks.

## Sign-up

**Always by invite code** (`PDS_INVITE_REQUIRED = "true"` in `fly.toml`; no deploy step changes
it, and no `PDS_HCAPTCHA_*` value is set). Nobody hands codes out by hand: the codes are minted one
at a time by Dog Park's own form.

1. A person fills in `dogpark.space/signup`, which shows a Cloudflare Turnstile widget.
2. dogpark-web checks the Turnstile token with Cloudflare, then calls
   `com.atproto.server.createInviteCode {"useCount":1}` on this PDS with `PDS_ADMIN_PASSWORD`
   (basic auth, user `admin`), and hands the code to that browser.
3. The browser calls `POST https://pds.dogpark.space/xrpc/com.atproto.server.createAccount`
   itself, cross-origin, with handle, email, password and the code. The password never passes
   through dogpark-web.

The PDS answers CORS on its own, so nothing sits in front of it. Rehearsed on 2026-12-15 against
this image with `PDS_INVITE_REQUIRED=true`:

| Request | Answer |
| --- | --- |
| `OPTIONS …/createAccount` with `Origin: https://dogpark.space`, asking for `POST` and `content-type` | 204, `Access-Control-Allow-Origin: *`, methods include POST |
| `createAccount` without a code | 400 `InvalidInviteCode` (with the CORS header, so the page can show it) |
| `createAccount` with a code minted by admin | 200, account made |
| the same code again | 400: a code is good once |

A script that calls `createAccount` directly gets `InvalidInviteCode`; the PDS's own sign-up page
(OAuth `prompt=create`) is closed the same way. An account moving here from another PDS needs a
code too: make one by hand.

```sh
fly proxy 13000:3000 -a dogpark-pds &
curl -u "admin:$PDS_ADMIN_PASSWORD" -H 'content-type: application/json' -d '{"useCount":1}' \
  http://127.0.0.1:13000/xrpc/com.atproto.server.createInviteCode
```

`PDS_INVITE_INTERVAL` stays unset, so accounts never earn codes of their own.

## DNS

| Name | Type | Value | Why |
| --- | --- | --- | --- |
| `pds` | A, AAAA | dogpark-pds's shared IPv4 and IPv6 | the PDS itself (unchanged from the old Dog Park) |
| `*.pack` | A, AAAA | dogpark-pds's shared IPv4 and IPv6 | every handle: `alice.pack.dogpark.space/.well-known/atproto-did` |
| `_acme-challenge.pack` | CNAME | what `fly certs setup '*.pack.dogpark.space' -a dogpark-pds` prints | the wildcard certificate (DNS-01) |

`*.dogpark.space` belongs to the web app (communities). `*.pack` is a wildcard one level down: it
is the closer match for any name under `pack.` (RFC 4592), so handles never reach the web app.
`pack.dogpark.space` itself then exists as an empty name and resolves to nothing at all (the `*`
record does not cover a name that exists); `pack` must still be a reserved community slug. The
old Dog Park's `*.groups` record at Namecheap works the same way today.
Certificates: `pds.dogpark.space` (issued since the old Dog Park, validated over TLS-ALPN) and
`*.pack.dogpark.space` (DNS-01 only, through the CNAME). No proxying CDN in front.

## Handles

- A handle's first label is 3 to 18 characters, letters, digits and hyphens.
- The PDS refuses about a thousand reserved first labels (`handle/reserved.js`): `www`, `pds`,
  `api`, `app`, `admin`, `help`, `support`, … and slurs. An admin can still make one.
- Not reserved, and worth taking before someone else does: `dogpark` and `bonfire` (sign up for
  them yourself right after the PDS is up). The deploy's accounts step takes `lexicons` at once.
- A person can move their handle to a domain of their own, including a community's
  (`name.their.domain`, docs/custom-domains.md); their DID stays the same.

## What must never be lost

1. **The volume** (`/pds`): every account, its signing keys, its repo and its blobs.
2. **`PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX`**: the only key that can change those DIDs. It is
   in `infra/.secrets.env` and the password manager; keep a second copy somewhere else.

## Backups

**Automatic:** daily volume snapshots, kept 30 days. Take one before any upgrade:
`fly volumes list -a dogpark-pds`, then `fly volumes snapshots create <volume id> -a dogpark-pds`.

**Off Fly:** `bun scripts/backup.ts` (docs/deploy.md, "Backups off Fly") runs `backup.mjs` in the
machine (a consistent archive: each SQLite database copied with `VACUUM INTO`, the rest as is; the
DID cache and temp uploads left out), copies it off, encrypts it and sends it to the backup bucket.
The archive holds every account's signing key.

## Restore

**From a snapshot:**

```sh
fly volumes list -a dogpark-pds                                      # the current volume id
fly volumes snapshots list <volume id> -a dogpark-pds                # pick one
fly machine list -a dogpark-pds
fly machine destroy <machine id> -a dogpark-pds --force              # never two PDS machines
fly volumes destroy <volume id> -a dogpark-pds --yes                 # its snapshots stay
fly volumes create pds_data_v2 --snapshot-id <snapshot id> -s 5 -r iad -a dogpark-pds --yes
bun scripts/deploy.ts --execute pds                                  # a machine on the restored volume
```

**From an archive** (decrypted by `bun scripts/backup.ts fetch`): boot without the PDS, replace
`/pds`, start again.

```sh
fly ssh console -a dogpark-pds -C "touch /pds/.maintenance"
fly apps restart dogpark-pds                                         # boots without the PDS (health checks fail: expected)
fly ssh sftp put ./pds.tar.gz /tmp/restore.tar.gz -a dogpark-pds
fly ssh console -a dogpark-pds -C "sh -c 'find /pds -mindepth 1 -maxdepth 1 ! -name .maintenance -exec rm -rf {} + && tar -xzf /tmp/restore.tar.gz -C /pds && rm /pds/.maintenance /tmp/restore.tar.gz'"
fly apps restart dogpark-pds
```

`/pds` belongs to root, as the image runs. The same archive restored into a local container of this
image signed its accounts in again (`scripts/backup.ts`, rehearsal in docs/deploy.md).

## Retiring accounts

`retire.mjs` ends accounts properly, for a wipe or a shutdown. Inside the machine
(`fly ssh console -a dogpark-pds`):

```sh
node /usr/local/lib/dogpark/retire.mjs list                       # DID, handle, and where its DID points
node /usr/local/lib/dogpark/retire.mjs delete --all --tombstone   # dry run: says what it would do
node /usr/local/lib/dogpark/retire.mjs delete --all --tombstone --yes
```

For each account: it is skipped if its DID already names another PDS (the person moved away);
otherwise `com.atproto.admin.deleteAccount` removes it, which sequences an `#account` event with
status `deleted` on the firehose (relays and Bluesky's app view drop the repo) and deletes it from
disk; then, with `--tombstone`, a `plc_tombstone` operation signed with this PDS's rotation key
retires the DID in the PLC directory for good (it then resolves to "DID not available"). Without
`--tombstone` the DID keeps resolving to this hostname, which no longer has it, for ever, and only
our rotation key could ever change that.

On a PDS whose image predates the file (the old Dog Park's), copy it in first:
`fly ssh sftp put infra/pds/retire.mjs /tmp/retire.mjs -a dogpark-pds`, then
`fly ssh console -a dogpark-pds -C "sh -c 'cd /app && node /tmp/retire.mjs list'"`; it finds the
PDS's own libraries under `/app`.

Rehearsed on 2026-12-15 against this image and a local PLC directory: three accounts, `list`, a
dry run, one deleted without tombstone (its DID still resolved), two deleted with tombstones
(their DIDs answered 404 "DID not available"); afterwards the sequencer held only the three
`#account` events and `listRepos` was empty.

`node retire.mjs tombstone --key-file <json with rotationKey> --endpoint <url> <did>... [--yes]`
tombstones DIDs that another server signs for, such as the old group host's groups (its
`host-secrets.json`), with no PDS involved. The changeover runs it in the old PDS machine
(docs/deploy.md). Rehearsed the same day: a dry run, a refusal when the endpoint did not match, a
tombstone (the PLC directory then answered 404), and a second run that skipped it.

## Replacing a PDS at the same name

Relays remember, per hostname, the last firehose number they read: `bsky.network` said
`{"hostname":"pds.dogpark.space","seq":317,"accountCount":44,"status":"active"}` on 2026-12-15
(`curl 'https://bsky.network/xrpc/com.atproto.sync.getHostStatus?hostname=pds.dogpark.space'`).
A new, empty PDS counts from 1, and asked for "everything after 317" it answers `FutureCursor`
until it has sequenced 317 events, so the relay would miss the first accounts made on it. Right
after the new PDS first starts, and before any account is made:

```sh
fly ssh console -a dogpark-pds -C "node /usr/local/lib/dogpark/seq-floor.mjs 10000 pds"
```

Its next event is then 10001, and the relay's old cursor is simply in the past. Rehearsed locally:
on a fresh PDS the floor took, and the next account's four events were 1001 to 1004. Then ask the
relay to crawl again (`curl -X POST -H 'content-type: application/json' -d '{"hostname":"pds.dogpark.space"}' https://bsky.network/xrpc/com.atproto.sync.requestCrawl`)
and check `getHostStatus` again after the first sign-up.

## Upgrades

Read the release notes (github.com/bluesky-social/pds), take a snapshot, then:

```sh
docker buildx imagetools inspect ghcr.io/bluesky-social/pds:<new tag>   # the index digest
# put the tag and digest in infra/pds/Dockerfile
bun scripts/deploy.ts --execute pds
curl https://pds.dogpark.space/xrpc/_health                            # {"version":"…"}
```

A few seconds of downtime: the machine is stopped, then started on the new image. A release that
migrates the databases may not run on the old image, so a rollback is the old image plus the
snapshot taken before. Before moving the pin, check that `createAccount` with an invite code still
answers a cross-origin preflight (the table under Sign-up).

## Branding

`PDS_SERVICE_NAME`, `PDS_HOME_URL`, `PDS_LOGO_URL` (the 512 px icon on dogpark.space) and the five
colours style the sign-up, sign-in and consent pages. `PDS_OAUTH_TRUSTED_CLIENTS` names the one
OAuth client, dogpark.space's, which makes the consent screen treat it as first-party; every
community signs in through it, so nothing else is ever added. `PDS_PRIVACY_POLICY_URL` and
`PDS_TERMS_OF_SERVICE_URL` link to dogpark.space's own pages, and `PDS_CONTACT_EMAIL_ADDRESS` is
the support address, support@oniondao.dev.

## When it is down

`fly status -a dogpark-pds`, `fly logs -a dogpark-pds`, then:

- `curl https://pds.dogpark.space/xrpc/_health`. "Partial email config" in the logs means
  `PDS_EMAIL_SMTP_URL` is missing.
- Handles not resolving: `curl https://<name>.pack.dogpark.space/.well-known/atproto-did` must
  reach the PDS (the `*.pack` records and the wildcard certificate).
- A machine that boots but runs nothing: a leftover `/pds/.maintenance` (the boot log says so).
- Nobody can sign up: check that dogpark-web's `PDS_ADMIN_PASSWORD` matches this app's (a wrong
  one makes `createInviteCode` answer 401), and the Turnstile keys on dogpark-web.
