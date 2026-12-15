# dogpark-groups: Dog Park's group host at groups.dogpark.space

Bluesky's group host (`ghcr.io/bluesky-social/group-host:0.15.0`, pinned by digest in
`Dockerfile`), unchanged, with its console and a Caddy front, on one Fly machine with one volume.
Every group, every community's home group included, is an atproto account here (`<name>.groups.dogpark.space`):
its repo, its spaces, its members and its keys. The web app reaches it through each member's PDS.
The same setup as `../oniondao-webapp`'s group host; names, domain, branding and who may vouch
differ. The old Dog Park ran 0.14.0 on the volume `groups_data`; the changeover starts 0.15.0 on an
empty `groups_data_v2` and leaves the old volume detached (docs/deploy.md).

| | |
| --- | --- |
| Fly app | `dogpark-groups`, region `iad`, shared-cpu-1x, 512 MB |
| Hostnames | `groups.dogpark.space` (the host and its console), `*.groups.dogpark.space` (each group's address) |
| Volume | `groups_data_v2` → `/data`, 5 GB, daily snapshots kept 30 days |
| Health | `GET /xrpc/_health` (the host) and `GET /_app/version.json` (the console), every 30 s |
| Files | `fly.toml` (all settings), `Dockerfile` (image pins), `entrypoint.sh` (boot: one-machine check, volume owner, maintenance switch), `run.sh` (host + console + Caddy), `Caddyfile` (path split), `single-machine.mjs`, `backup.mjs` |

Inside the machine, Caddy on :8080 sends `/xrpc/*`, `/oauth/*`, `/.well-known/*`, `/img/*` and
every request for a group's own address to the host (:2600, firehose WebSocket included), and
everything else to the console (:2601). The host's `/tls/ask` is not exposed.

Deploy with `bun scripts/deploy.ts --execute groups` (docs/deploy.md has the order).

## Settings

All in `fly.toml` `[env]`, checked against the host's `docs/reference/config.md` at 0.15.0. The
ones that are decisions:

| Name | Value | Why |
| --- | --- | --- |
| `INVITE_REQUIRED` | `true` | The host is closed: only founders start groups (below). |
| `FOUNDER_ISSUERS` | `did:web:dogpark.space` | The platform may vouch for people. Every community signs in through dogpark.space (the one OAuth client), so it vouches for them all; no community's host is ever listed. |
| `HOST_ADMINS` | secret, from `GROUP_HOST_ADMINS` | The operators' DIDs. They may read the host's logs and usage, make invite codes and name founders, and are always founders themselves. |
| `RESERVED_ADDRESSES` | `www,api,app,admin,help,support,official,dogpark,dog-park,groups,pds,pack,mail,status,docs,billing` | Group addresses nobody may take (new in 0.15.0). Add to it before the names are wanted; it does not take back a name already used. |
| `SIGNUP_PDS` | `https://pds.dogpark.space` | Where the console sends someone with no atproto account. |
| `SERVICE_NAME`, `HOME_URL`, `CONTACT_EMAIL`, `PRIVACY_POLICY_URL`, `TERMS_OF_SERVICE_URL`, `PRIMARY_COLOR`, `PRIMARY_COLOR_DARK`, `PALETTE`, `LOGO_URL` | Dog Park Groups, dogpark.space, support@oniondao.dev, dogpark.space/privacy, dogpark.space/terms, `#2F8F65`, `#8FD9B3`, `sage`, the dog icon | The console's look. The host fetches the logo at start; if dogpark.space is not up yet it starts without it, so deploy the host again once the web app answers. |
| `BLOB_UPLOAD_LIMIT` | 5 MB | A group's avatar and banner. Members' media goes to the site's bucket, not here. |
| `PROVISIONING_CLIENTS` | unset | `provisionGroup` would let the site start a group for someone, but the person must still be a founder; vouching covers it. |

A community's home group is an ordinary group here whose handle is the community's host
(`bonfire.dogpark.space`, or a custom domain); the handle is set with the host's own handle change
(`atgrp group handle`), which needs that host to resolve to the group's DID. The web app answers
`/.well-known/atproto-did` on every community host for that (CLAUDE.md, "Names and hosts").

## Who may start a group

The host is closed (`INVITE_REQUIRED=true`), and the site vouches for its own members. Anyone
signed in to Dog Park, in any community's app, can start a group; nobody else can start one here, neither by
calling the host nor in its console, nor by moving a group or an account here. Groups already
started stay open to anyone their own join
policy lets in: only *starting* a group is limited.

Someone is a founder when one of these happened:

1. An operator (`HOST_ADMINS`) is always one.
2. An operator named them a founder, or made an invite code they redeemed.
3. They redeemed an admission the site signed for them (`org.atgrp.internal.redeemAdmission`).

Founding is checked once, inside the host's `createGroup` (`crates/group-host/src/group.rs`,
`founding()`), so the console, a direct call with service auth, a call through a PDS and
`provisionGroup` all meet the same test. Founder status lasts: it is not checked again later.

`bun scripts/atproto-dev/vouch.ts` proves this on the local network (23 checks): an account the
site has not vouched for is refused through its PDS and straight at the host, with a made-up
invite code, with an admission for someone else, from a stranger issuer, under a forged key,
expired, for another host and for another method; once the site's admission is redeemed the same
account starts groups through its PDS, and the outsider is still refused. The console was not
driven in a browser; it calls the same `createGroup`, and `getViewer`, which it reads to offer
"Start a group", answers `canCreateGroup: false` for the outsider (check 4).

### How the site vouches for its members

Written: `packages/api/src/atproto/admission.ts` (the token and the DID document),
`asFounder` in `live/index.ts` (the retry), and `src/routes/.well-known/did.json/+server.ts`.
docs/auth.md ("Vouching for members") describes the app's side; this is the contract.

**The site's identity.** The site is `did:web:<host of PUBLIC_URL>`, `did:web:dogpark.space`. It needs:

- A key: `SITE_DID_PRIVATE_JWK`, one ES256 (P-256) private JWK on one line with a `kid`, made by
  `bun scripts/secrets.ts` (or `--add`). Never the same key as `OAUTH_PRIVATE_JWK`; the deploy
  check refuses that. Declared in `src/env.ts` and read only with the social space on; a value that
  is not a P-256 private JWK stops the app at start, with a message that never quotes it.
- A DID document, served at `GET https://<host of PUBLIC_URL>/.well-known/did.json`, with
  `Content-Type: application/json`, no sign-in, no redirect:

  ```json
  {
    "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
    "id": "did:web:dogpark.space",
    "verificationMethod": [{
      "id": "did:web:dogpark.space#atproto",
      "type": "Multikey",
      "controller": "did:web:dogpark.space",
      "publicKeyMultibase": "z…"
    }]
  }
  ```

  `publicKeyMultibase` is the public key as a Multikey: the bytes `0x80 0x24` (multicodec
  p256-pub) followed by the 33-byte compressed point (`0x02`/`0x03` by the parity of y, then x),
  base58btc, prefixed `z`. No `service` entry is needed. `scripts/atproto-dev/site-did.mjs`
  (`didForOrigin`, `didDocument`, `p256Multibase`) is a working reference in about 100 lines of
  WebCrypto; port it rather than adding a package.

**The admission.** A compact JWT, signed with that key:

| Part | Value |
| --- | --- |
| header | `{"alg":"ES256","typ":"JWT"}` |
| `iss` | the site's DID (`did:web:dogpark.space`); must be in the host's `FOUNDER_ISSUERS` |
| `aud` | the host's DID, `GROUP_HOST_DID` (`did:web:groups.dogpark.space`) |
| `sub` | the member's DID: the person the session belongs to, never one taken from a request |
| `lxm` | `org.atgrp.internal.redeemAdmission` |
| `iat`, `exp` | now, and now + 600 s |
| `jti` | 16 random bytes, base64url |
| signature | ES256 over `header.claims`, 64 bytes r‖s, **low-S** (if s > n/2 use n − s; WebCrypto may return either, and atproto refuses high-S) |

The site signs one only for a signed-in member, at the moment it is used; nothing stores it.

**Redeeming it, as the member, through their PDS** (as the gateway already calls `createGroup`,
`GroupHost.procedure` in `live/host.ts`):

```
POST <member's PDS>/xrpc/org.atgrp.internal.redeemAdmission
atproto-proxy: did:web:groups.dogpark.space#atgrp
Content-Type: application/json

{"token": "<the admission>"}

→ 200 {"issuer": "did:web:dogpark.space"}
```

The PDS turns the member's OAuth session into service auth from the member to the host, so the
host sees the member as the caller and compares it to `sub`. Errors: `AdmissionForAnother` (the
caller is not `sub`), `InvalidAdmission` (anything else wrong: unknown issuer, key, signature,
`aud`, `lxm`, expired), `RateLimitExceeded`. Redeeming again is harmless (200 again).

**When to redeem.** Lazily: call `createGroup`; if the host answers `403 NotAllowed`, redeem an
admission and call `createGroup` once more. That redeems once per member, ever, and costs nothing
for operators and members already admitted. (`org.atgrp.internal.getViewer` →
`actor.canCreateGroup` tells ahead of time, if the site wants to show it.) Members on
pds.dogpark.space all reach the host from the PDS's address, which the host's limits count as one
caller: `redeemAdmission` 30 per 5 minutes, `createGroup` 100 per 5 minutes. Lazy redemption
keeps redeem calls rare enough for that.

**The OAuth scope.** `org.atgrp.authParticipate` does not include `redeemAdmission`, so the
sign-in must ask for it as the other group-host methods are asked for:
`rpc:org.atgrp.internal.redeemAdmission?aud=*`, added to `SOCIAL_ADMIN_RPC` in
`packages/shared/src/oauth-scope.ts` (which also declares it in the client metadata). A
member signed in before that change is missing the scope until they sign in again (they are
`consent`, and the site sends them to sign in). Verified on the local network both with a
password session (`vouch.ts`) and with members' OAuth sessions through the site's own API
(`social-e2e.ts`: a member who is not a founder starts a group, the site vouches once, and their
second group needs no vouching).

**Configured where:**

| What | Where |
| --- | --- |
| The key | `SITE_DID_PRIVATE_JWK`: `infra/.secrets.env` → secret on `dogpark-web` (deploy's web step) |
| The site's DID | derived from `PUBLIC_URL` in `fly.toml`, not configured separately |
| The host's DID | `GROUP_HOST_DID` in `fly.toml` (`did:web:groups.dogpark.space`) |
| Which sites the host believes | `FOUNDER_ISSUERS` in `infra/groups/fly.toml` |
| `/.well-known/did.json` | `src/routes/.well-known/did.json/+server.ts`, from `PUBLIC_URL` and the key; 404 with the social space off or no key |

**One site DID.** Communities never vouch on their own: the vouching happens through
dogpark.space, so a custom domain needs nothing here. To change the key: publish the new key in
`did.json`, then sign with it; how long the host caches a site's DID document was not checked, so
expect admissions to fail for a while after a change.

## What must never be lost

1. **The volume** (`/data`): `host.sqlite` (every group's account, repo, spaces, members, tokens
   and the index) and the blobs. Lose it and every group is gone; their DIDs remain in the PLC
   directory but nothing here can answer for them.
2. **`/data/host-secrets.json`**: the host writes it the first time it starts; it is not in any
   config or secrets file. Among its keys is the rotation key the host signs **every group's PLC
   operations** with. Lose it and a group whose stewards hold no recovery key of their own can
   never change its identity (handle, keys, moving host) again. Anyone who holds it can change
   every group's identity, so it is kept apart from the other backups, encrypted, readable by as
   few people as possible.

`logs.sqlite` and `stats.sqlite` need no backup.

## Backups

**Automatic:** daily volume snapshots, kept 30 days. Take one before any upgrade:

```sh
fly volumes list -a dogpark-groups
fly volumes snapshots create <volume id> -a dogpark-groups
```

**Off Fly:** `bun scripts/backup.ts` (docs/deploy.md, "Backups off Fly") runs `backup.mjs` in the
machine (each SQLite database copied with `VACUUM INTO`, files as they are; logs, stats and
`host-secrets.json` left out of the archive), copies it off, and sends it to the backup bucket
encrypted. It sends `host-secrets.json` as a piece of its own (`--only groups-keys`), under
`keys/`, so the bucket can keep it longer than the rest. Right after the first deploy, also copy
`host-secrets.json` into the password manager:

```sh
fly ssh sftp get /data/host-secrets.json ./host-secrets.json -a dogpark-groups   # then delete the local copy
```

## Restore

**From a snapshot:**

```sh
fly volumes list -a dogpark-groups                                   # the current volume id
fly volumes snapshots list <volume id> -a dogpark-groups             # pick one
fly machine list -a dogpark-groups
fly machine destroy <machine id> -a dogpark-groups --force           # the host must never run twice
fly volumes destroy <volume id> -a dogpark-groups --yes              # its snapshots stay; exactly one groups_data_v2 may exist
fly volumes create groups_data_v2 --snapshot-id <snapshot id> -s 5 -r iad -a dogpark-groups --yes
bun scripts/deploy.ts --execute groups                                # a machine on the restored volume
```

**From an archive** (decrypted by `bun scripts/backup.ts fetch`): boot the machine without the host, replace `/data`, start it again.

```sh
fly ssh console -a dogpark-groups -C "touch /data/.maintenance"
fly apps restart dogpark-groups                                      # boots without the host (health checks fail: expected)
fly ssh sftp put ./groups.tar.gz /tmp/restore.tar.gz -a dogpark-groups
fly ssh sftp put ./host-secrets.json /tmp/host-secrets.json -a dogpark-groups
fly ssh console -a dogpark-groups -C "sh -c 'find /data -mindepth 1 -maxdepth 1 ! -name .maintenance -exec rm -rf {} + && tar -xzf /tmp/restore.tar.gz -C /data && mv /tmp/host-secrets.json /data/ && chmod 600 /data/host-secrets.json && chown -R 1000:1000 /data && rm /data/.maintenance /tmp/restore.tar.gz'"
fly apps restart dogpark-groups
```

The archive and the key file were rehearsed locally on 2026-12-15 with `scripts/backup.ts`
against this image in `infra/selfhost/compose.yaml` (docs/deploy.md, "Backups off Fly"): after a
wipe, the restored host served the same `did:web` key. No group existed in that rehearsal, and
neither these Fly commands nor the snapshot path have been run on Fly.

## One machine

The host's database is its groups' repos and its writes take turns only within one process, so
there must never be two hosts. Enforced four ways: one volume (the deploy script refuses to go on
if there are two), the rolling (stop, then start) update a machine with a volume gets,
`--ha=false` on every deploy, and `single-machine.mjs` at boot, which refuses to start the host if
Fly's private DNS lists another machine of the app. Never run `fly scale count 2`,
`fly machine clone`, or a bluegreen or canary deploy on it.

## Replacing the host at the same name

The changeover (docs/deploy.md) starts this app on an empty volume, `groups_data_v2`, at the same
hostname. Two things follow from the old host having lived there.

**Relays' cursors.** Relays remember the last firehose number they read from
`groups.dogpark.space`: on 2026-12-15 `bsky.network` said 98 and `relay1.us-east.bsky.network`
12. A new host counts from 1 and would answer `FutureCursor` until it passed those. Right after
the new host first starts, before any group is made:

```sh
fly ssh console -a dogpark-groups -C "node /usr/local/lib/dogpark/seq-floor.mjs 10000 groups"
# {"table":"event","floor":10000,"next":10001}
curl -X POST -H 'content-type: application/json' -d '{"hostname":"groups.dogpark.space"}' \
  https://bsky.network/xrpc/com.atproto.sync.requestCrawl
```

`seq-floor.mjs` raises `sqlite_sequence` for the `event` table in `host.sqlite`; it never lowers
it and running it twice is harmless. Rehearsed locally against this image (the floor read back as
10000).

**The old groups.** Three groups lived on the old host (oniondao, delhi-ncr-charades,
chicago-bike). Ending them properly, so their DIDs stop pointing at a host that no longer knows
them, happens on the **old** machine before it is destroyed:

1. Their managers run `atgrp group delete <group>` ("delete a group, its spaces and its identity,
   for good"): the host deletes the group and tombstones its DID in the PLC directory.
2. For a group nobody deletes, the old `host-secrets.json` (kept in the old volume and in the
   last backup, under `keys/`) holds the rotation key that can sign a `plc_tombstone` for it.
   `infra/pds/retire.mjs` shows how (`@did-plc/lib`'s `Client.tombstone`); it is not run against
   groups by any script.

The old volume `groups_data` stays detached, untouched, until the owner is sure nothing more is
needed from it.

## Upgrades

One version at a time. Read `CHANGELOG.md` upstream for each, take a snapshot, then:

```sh
docker buildx imagetools inspect ghcr.io/bluesky-social/group-host:<new tag>   # the digest
# put the tag and digest in infra/groups/Dockerfile, with a line on what changed
bun scripts/deploy.ts --execute groups
curl https://groups.dogpark.space/xrpc/_health                                  # {"version":"…"}
```

A release may migrate `host.sqlite`, and then the old image will not run on it: a rollback is the
old image plus the snapshot taken before. The local network (`scripts/atproto-dev`) reads the pin
from `Dockerfile`, so `./scripts/atproto-dev/start.sh` and the sign-in and vouching checks run
against the new version before it is deployed.

## When it is down

`fly status -a dogpark-groups`, `fly logs -a dogpark-groups`, then:

- `curl https://groups.dogpark.space/xrpc/_health` (the host) and
  `curl -o /dev/null -w '%{http_code}' https://groups.dogpark.space/_app/version.json` (the console).
- A group's address not answering: `*.groups.dogpark.space` must have its own A/AAAA records and the
  wildcard certificate (`fly certs check '*.groups.dogpark.space' -a dogpark-groups`). The
  `*.dogpark.space` records (the web app's) do not cover it once `groups` has records of its own.
- "another machine of this app is running" in the boot log: `single-machine.mjs` did its job.
  Destroy the extra machine (`fly machine list`, the one without the volume).
- A machine that boots but runs nothing: a leftover `/data/.maintenance` (the boot log says so).
