# Dog Park

Dog Park is a Facebook-Groups-like product built on atproto Spaces and the Atmosphere Groups spec.
People who have never used atproto sign up on Dog Park's own PDS (`*.dogpark.space`); people with
an existing atproto account sign in with it. It ships as a website and as iOS and Android apps.

This file is the working agreement for anyone (human or agent) changing this repository. The
README covers setup and deployment for operators; this file covers how the system is put together
and the rules code here follows.

## Decisions already made (do not reopen without the owner)

| Decision | Choice |
| --- | --- |
| Runtime and UI | Bun, Svelte 5 (runes). Web is SvelteKit in SPA mode. |
| Mobile | NativeScript with a **native UI written in Svelte 5** (`@nativescript-community/svelte-native` 5.x, webpack). Not a WebView shell. |
| Database | **SpacetimeDB**, one self-hosted instance. Not Postgres. |
| Chats | **End-to-end encrypted.** The server stores ciphertext only. Group channels are not encrypted, so they can be moderated. |
| Hosting | Fly.io, deployable from this repo. Deployment is run by the owner, never by an agent on its own. |
| Design | Flat, modern, pastel. Tokens in `packages/shared/src/theme.ts`. No drop shadows, no gradients. The logo is the dog in `apps/web/scripts/dog.png`; `bun scripts/icons.ts` (in `apps/web`) makes every icon from it. |

## Services

| Service | Fly app | Hostname | What it is |
| --- | --- | --- | --- |
| App | `dogpark-app` | `dogpark.space` | `apps/api` (Bun) serving the API, the built web app, media, OAuth and OIDC |
| PDS | `dogpark-pds` | `pds.dogpark.space`, handles `*.dogpark.space` | The reference atproto PDS, with Spaces |
| Group host | `dogpark-groups` | `groups.dogpark.space`, handles `*.groups.dogpark.space` | `bluesky-social/group-host`: the "PDS for group accounts" |
| Database | `dogpark-stdb` | `db.dogpark.space` | SpacetimeDB standalone, with a proxy that exposes only the subscribe route |
| Media | Tigris bucket | none (private) | S3-compatible object storage, read only through the API |

## Where data lives

There are three stores, and each fact has exactly one home.

1. **atproto (canonical for group content).** Posts, comments, channel messages, events, group
   settings, role flairs and profiles are atproto records. A member's records live in that member's
   own repo on their own PDS, inside a space whose authority is the group. A poll's question and
   options are part of its post's record. Groups, roles,
   memberships, join requests and invites are the group host's.
2. **SpacetimeDB (index plus app-private data).** A queryable, realtime copy of the atproto data,
   and the only home of what is not an atproto record: people's last locations, RSVPs, tickets and
   check-ins, poll votes, notifications and notification settings, read markers, push device tokens, sessions,
   and encrypted chats.
3. **Object storage.** Media bytes. Rows in the `media` table say who may read each object.

Everything in SpacetimeDB that mirrors atproto can be rebuilt from atproto. The app-private data
cannot, so the database volume must be backed up.

## How a write flows

```
client ──HTTP──▶ apps/api ──▶ person's PDS (com.atproto.space.*)   canonical write
                     │
                     └─────▶ SpacetimeDB reducer (ServiceIndex)     index write, same request
client ◀──subscription── SpacetimeDB views                          everyone sees it live
```

- Clients **read** from SpacetimeDB views over a WebSocket and **write** through the API. The
  exceptions are encrypted chats, read markers and "mark notifications read", which are client
  reducers called directly (see `packages/stdb/src/contract.ts`).
- The API writes to atproto first and to the index second. If the atproto write fails, nothing is
  indexed and the request fails. If the index write fails after atproto succeeded, the reconciler
  picks the record up.
- The **reconciler** (`apps/api/src/sync`) reads each group's spaces as a member (the Dog Park
  service account, which holds the `dogpark-app` bot role in every Dog Park group) and brings the
  index in line: records written by other apps, edits, deletions, role and membership changes. It
  runs when the group host calls `com.atproto.space.notifySpaceUpdate`, and on a five-minute sweep
  that also renews those notification registrations (they lapse with the read credential). The
  group host sends a notification once and does not retry, so the sweep is what guarantees that a
  change made elsewhere arrives. `SYNC_NOTIFY_URL` is the origin the group host is told to call
  (default `PUBLIC_URL`).
- The reconciler compares a whole space with the index each time, and it is often reading a source
  while a route writes the rows that mirror it (a route's own write to the group host is what
  triggers the notification). So a pass **notes the index's rows before it reads their source**,
  and writes or deletes a row only where what it read differs from the note and the index still
  holds the note. Otherwise it leaves the row to the route and runs again, three times at most.
  For the tables the API caches, the check and the write happen together inside
  `ServiceIndex.whenSettled`, because a write that has been sent does not show in the index's
  reads until it resolves. Anything added to the reconciler follows this rule; a pass that simply
  writes what it read will undo a route's write.
- The reconciler's cost grows with the size of the space. If one member's PDS cannot be reached,
  that space's pass fails and nothing is deleted; a deactivated or taken-down account's records
  leave the index.
- What the reconciler does not do: mirror join requests and invites (the service account has no
  admin power), send notifications for records other apps wrote, or re-apply a group's area to
  posts, comments or messages already indexed.

## Repository layout

```
apps/api            Bun HTTP server: auth, atproto gateway, routes, sync, media, push
apps/web            SvelteKit SPA (adapter-static). Built output is served by apps/api
apps/mobile         NativeScript + svelte-native. Not a Bun workspace (its own node_modules)
packages/shared     Types and pure logic used everywhere: API contract, records, areas, rich text, powers, theme
packages/crypto     End-to-end encryption primitives (pure TypeScript, @noble/*)
packages/stdb       Schema contract, generated SpacetimeDB bindings, typed view and reducer helpers, ServiceIndex
packages/client-core  Everything a client does that is not UI: API client, realtime stores, chat engine
spacetime           The SpacetimeDB module (TypeScript): tables, reducers, views
lexicons            Dog Park's atproto lexicons (space.dogpark.*)
infra               One directory per Fly app: fly.toml, Dockerfile, entrypoint
scripts             dev, deploy, secrets, lexicon publishing
```

Dependency direction: `shared` ← `crypto`, `stdb` ← `client-core` ← `web`, `mobile`; and
`shared`, `stdb` ← `api`. Nothing imports from an app. `shared` and `crypto` must stay free of
Node, Bun, DOM and NativeScript APIs so every runtime can load them.

`spacetime` and `apps/mobile` are not Bun workspaces: each has its own install. The module imports
`packages/shared` by relative path. `scripts/atproto-dev` (a local PLC, PDS and group host, and an
end-to-end script for the live gateway) has its own `node_modules` too.

## The contracts

These files are the interfaces between parts of the system. Change them deliberately, and change
both sides in the same commit.

- `packages/shared/src/api.ts` — every HTTP route, its body, query and response (`ApiRoutes`).
- `packages/stdb/src/rows.ts` — every SpacetimeDB table and column.
- `packages/stdb/src/contract.ts` — the views clients subscribe to and the reducers they call.
- `packages/stdb/src/service-index.ts` — `ServiceIndex`, how the API reads and writes the index.

## atproto model

Lexicon NSIDs live flat under `space.dogpark.*` (constants in `packages/shared/src/constants.ts`,
JSON in `/lexicons`), so one `_lexicon.dogpark.space` TXT record resolves all of them.

Each Dog Park group is a group on the group host with these spaces:

| Space | Key | Holds | Who writes |
| --- | --- | --- | --- |
| `org.atgrp.meta` | `self` | `org.atgrp.about`, `org.atgrp.config` | the group |
| `org.atgrp.members` | `self` | roles, memberships, confirmations, rules, labels | the group; members write their own confirmation |
| `space.dogpark.board` | `self` | `space.dogpark.post`, `space.dogpark.comment` by members; `space.dogpark.settings` and `space.dogpark.flair` by the group | members and the group |
| `space.dogpark.channel` | a TID per channel | `space.dogpark.message` by members; `space.dogpark.channelInfo` by the group | members and the group |
| `space.dogpark.events` | `self` | `space.dogpark.event` | the group |

A person's `space.dogpark.profile` record is in their public repo.

Records name media by Dog Park media ID (`MediaRef`), not by atproto blob: the bytes are in Dog
Park's object storage, behind the API's access check. atproto's data model has no floating-point
numbers, so an event's coordinates are decimal strings in the record (`EventLocationRecord`) and
numbers everywhere else.

**Public and private.** A public group has `publicRead` on its board space and a public `meta`
space; anyone signed in can read its posts. A private group's board is members only. `listed`
decides whether the group appears in search. The join policy (`open`, `approval`, `invite`) is the
group host's.

**Roles and powers.** Roles are `org.atgrp.role` records with atproto permission strings. Dog Park
shows admins five powers (`packages/shared/src/powers.ts`), each a fixed set of permission strings.
A role's flair (colour and emoji) is a `space.dogpark.flair` record keyed by the role ID.
`manageGroup` carries the group host's admin permission set, which includes member management, so
a role with `manageGroup` always shows `manageMembers` too.

On the group host a role's permissions alone do not let its holders write as the group in the
board, events and channel spaces: that comes from each space's policy. The live gateway therefore
rewrites every Dog Park space's policy to follow the roles whenever a role, the group's privacy or
a channel changes (`apps/api/src/atproto/live/policies.ts`). The in-memory gateway does not model
this; it checks powers directly.

**Acting as a person.** The API is a confidential atproto OAuth client (`@atproto/oauth-client`
with `@atproto/jwk-jose`; `@atproto/oauth-client-node` does not load under Bun). It holds each
person's OAuth session (encrypted, in `kv_secret`) and writes their records through their own PDS.
Sessions are refreshed under an in-process lock, which is one of the reasons the API runs as a
single machine.

**Acting as a group.** Group-authored writes (settings, roles, memberships, channels, events,
takedown labels) use a short-lived group token from the group host's `getGroupAuth`, obtained with
service auth from the acting member's PDS, so the group host itself checks that the member's roles
allow the write. A new group is made as the person creating it, with
`org.atgrp.internal.createGroup`, which needs the group host to let any signed-in account start a
group (`INVITE_REQUIRED=false`, the default in `infra/groups`). Dog Park vouching for its own
people on a closed host is not built; `infra/README.md` says what it would take.

A membership has two halves: the group's record and the member's own confirmation. Joining an open
group or accepting an invite writes both. When an admin approves a join request, the gateway
writes the confirmation with the session it holds for that person, if it is still valid. The group
host has no "approve": admitting someone is writing their membership, which it accepts for anyone.
So the gateway first checks, at the host, that a request from that person is waiting. Nothing
else may use a person's stored session to confirm a membership they did not ask for.

**The gateway.** All atproto and group-host calls go through one interface in
`apps/api/src/atproto`. It has a live implementation and an in-memory one. The in-memory one backs
`DEV_AUTH=1` (sign in as a made-up account, no PDS needed) and the API's tests. Route code never
calls a PDS or the group host directly.

**Other people's servers.** A handle or a DID document can name any host, so every call the live
gateway makes to a server it did not configure goes through `guardedFetch`
(`apps/api/src/embed/ssrf.ts`): public addresses only, the connection pinned to the address that
was checked, no redirects. The OAuth client, the DID resolver and the space reader are all given
it; the PDS, group host and PLC directory named in the configuration are called as they are. Each
XRPC call has a 30-second limit and its answer is read up to 8 MB (`xrpc.ts`). Anything new that
fetches from a host a person chose takes the same `fetch`.

**Group areas.** A group may set an area: a centre and a radius in miles or km
(`packages/shared/src/area.ts`), kept in its `space.dogpark.settings` record. A member whose last
location (from their browser or phone, rounded to about 100 m, in `user_private.location`) is
outside it, or who has shared none, is read-only there: no new posts, comments or channel
messages. Holders of `manageGroup` are exempt, so admins cannot lock themselves out. Members write
to their own PDS, so atproto cannot enforce this. Dog Park enforces it twice: the API refuses the
write (`OutsideArea`), and the reconciler does not index a post, comment or message whose author
fails the area when it is first indexed. Map tiles go through the API (`/map/tiles/…`, cached,
same auth as media) so the tile server never sees who looks where. Dog Park used to have a home
ZIP code rule; its columns (`user_private.zip`, `group.zipMode`, `group.zipList`) are retired,
always empty, and cannot be dropped.

## SpacetimeDB model

- Database name `dogpark`. Module source in `/spacetime`. Bindings are generated into
  `packages/stdb/src/generated` (`bun run stdb:generate`) and committed.
- **Identity.** The API is an OIDC issuer (`/.well-known/openid-configuration`, ES256). It mints a
  one-hour JWT per person with `sub` = their DID (see the next point for the one addition) and
  `aud` = `dogpark-stdb`; the module rejects any other issuer or audience when a client connects
  and records identity → DID in `identity_map`.
  The API's own identity (`sub` = `service:dogpark-api`) publishes the module and therefore owns
  the database; `init` records it, and every service reducer checks the caller against it.
- **Signing out everywhere.** SpacetimeDB derives a connection's identity from its token's
  issuer and subject, a view knows its caller only by that identity, a module cannot close a
  connection that is open, and a token is never looked at again once it has connected. So the
  subject of a person's token is their DID and, once they have signed out everywhere, `#` and
  the moment they last did (`stdbSubject` in `packages/shared/src/stdb-subject.ts`; the API reads
  the moment from `ServiceIndex.signedOutAt`). `POST /api/auth/logout-all` (`Sessions.endAll`)
  deletes the person's sessions and push devices and calls `revoke_identity`, which drops their
  `identity_map` rows and moves that moment on; `on_connect` refuses a subject naming any other.
  What was connected stays nobody, old tokens are refused, and the next sign-in is a new
  identity. `revocation` rows are never deleted, or a person would go back to their first
  identity and an old connection with them. Never tell tokens apart by `iat`: the SDK swaps a
  token for a short one at `/v1/identity/websocket-token` before connecting, and SpacetimeDB
  dates the swapped token "now". client-core's `Session` watches `my_profile`; when the row
  goes it asks the API, whose 401 signs that device out. `stdb.test.ts` and the smoke test hold
  all of this against a real database.
- **Privacy.** Tables are private. Clients read through per-user views that check membership on
  every evaluation. `user` is the one public table (handle, name, avatar, public key).
- **Paging.** Subscriptions have no `ORDER BY` or `LIMIT`. Posts, channel messages and chat
  messages carry a per-container sequence number the module assigns, and views take a `limit` and
  return rows with `seq > newest - limit` using the `(container, seq)` index. "Load more" means
  subscribing again with a larger limit.
- **Schema changes.** A column can never be renamed, retyped, reordered or removed once it holds
  data; a new column must go at the end with a default. Put anything likely to change in a JSON
  string column. Index tables that mirror atproto may be dropped and rebuilt; never do that to
  `user_private`, `chat*`, `rsvp`, `ticket`, `poll_vote`, `notification`, `notify_setting`,
  `push_device`, `app_session`, `kv_secret`, `media` or `revocation`.
- **Publishing a new column.** SpacetimeDB counts a column added to a table clients can see as
  breaking them, and `spacetime publish` stops ("Publishing aborted by user") unless told to go
  on. The data migrates fine. `bun run dev` passes `--break-clients` itself (a local database);
  production needs `bun run deploy --only publish --break-clients`, on purpose: clients built
  against the old bindings stop decoding that table's rows, which matters once phone apps are in
  people's hands. Prefer a JSON string column that already exists.
- **Bounds the module keeps.** A view that takes a `limit` returns at most 500 rows. A person
  keeps their newest 500 notifications (`NOTIFICATIONS_KEPT`). One person can start 30 chats and
  name 500 people in them per hour (`chat_quota`). `group.memberCount` is recounted from the
  memberships and leaves out holders of a bot role, so the service account is not counted.
- **Notification settings.** A person's settings for one group, chat or event are a JSON row in
  `notify_setting` (shapes, defaults and parsing in `packages/shared/src/notify-settings.ts`),
  set through `PUT /api/notify-settings` and read by clients from `my_notify_settings`. No row
  means the defaults; a row set back to them is deleted. The module applies them where it stores
  every notification (`addNotification`, through `notifyLevelFor`): `off` stores nothing, `app`
  stores the row without the `notification_event` row that drives push. The API applies them to
  what it decides itself: chat pushes, who hears of every new post, and event reminders. A chat
  muted "until I turn it back on" is `chat_member.muted`; a timed mute is the setting's
  `mutedUntil`, and client-core's `ChatSummary.muted` is either.
- **Polls.** A post may carry a poll (`packages/shared/src/poll.ts`): its text is the question,
  2 to 6 options, and it closes 24 hours after the post was created, whatever a record says.
  The options are in the record and in `post.poll`; the votes are `poll_vote` rows, one per
  person, set through `POST /api/posts/vote` and counted by the module into `post.pollTally`.
  Votes are anonymous: `my_poll_votes` hands a person only their own. An edit never changes a
  poll; options changed by another app drop the votes. Voting is not held to the group's area.
- **Search.** There is no full-text search. Group search runs in the API over its cached `group`
  table.
- **What the API caches.** `ServiceIndex` keeps most tables in memory on its one connection and
  reads them synchronously. Posts, comments and channel messages are not cached: they are read
  with short one-off subscriptions (`getPost`, `listPosts` and the like), because the client SDK
  has no one-off query.
- **Naming.** The module keeps column names exactly as written (the default policy mangles
  `e2eePublicKey`), and `stdb:generate` restores that one name in the bindings.
- **Bootstrap.** `scripts/stdb.ts publish` publishes as the API's service identity and then calls
  the `configure` reducer with the issuer and audience the module should accept. SpacetimeDB
  fetches the issuer's discovery document to check the token, so the API must be serving it first.

## API (`apps/api`)

- Bun + Hono. One process serves `/api/*` (JSON), `/auth/*` (OAuth redirects), `/media/*` (bytes),
  `/xrpc/*` (the sync notifications other servers send us), the OIDC and OAuth client metadata
  documents, and the built web app as a fallback. A path under `/_app/` that names no file is a
  404, never the page: a tab left open across a deploy asks for scripts that are gone.
- Every route in `ApiRoutes` validates its input, checks the caller's rights against the index,
  then calls the gateway and the index. Errors are `{ error, message }` with an `ApiErrorCode`;
  `message` is written for the person using the app.
- Sessions are opaque random tokens; only their SHA-256 is stored. Web gets an `HttpOnly`,
  `Secure`, `SameSite=Lax` cookie; mobile gets a bearer token after exchanging a one-time code.
  State-changing requests with a cookie must carry an `Origin` that matches the app.
- A sign-in finishes only where it started. `/auth/login` sets a fifteen-minute `HttpOnly` cookie
  (`dp_login`) whose hash is kept with the OAuth state, and `/auth/callback` refuses without it,
  so a callback link made with one account cannot sign someone else in as that account. A phone
  app also sends `challenge`, the SHA-256 of a secret it keeps in secure storage, and must present
  the secret (`verifier`) to `POST /api/auth/exchange`: any app can register for `dogpark://` and
  see the code. client-core's `Session` does both; `newSignInProof` is in `@dogpark/crypto`.
- A request body is read with `readTextCapped` (`readJson` uses it), never with `req.text()` or
  `req.json()`: a body sent in chunks has no `Content-Length` to refuse it by, and Bun will buffer
  hundreds of megabytes of one.
- Configuration is environment variables parsed once in `apps/api/src/config.ts`; nothing else
  reads `process.env`. `.env.example` lists every variable.
- One machine only. The reconciler, push delivery, the OAuth refresh lock and the index cache all
  assume a single process (`infra/app/fly.toml` says what would have to change).
- At boot the API serves the OIDC documents at once and `/healthz` answers 503 until the index is
  connected; with the live gateway it also signs the service account in and exits if it cannot.
  `/livez` answers 200 from the first moment and is what Fly checks: its proxy routes nobody to a
  machine whose check fails, and SpacetimeDB must read the OIDC documents through that proxy
  before the index can connect. Never point Fly's check at anything that waits for the index.
- `GET /api/events/shared/:token` needs no session (`auth.optionalViewer`): the link is the
  permission, for that event alone. The banner URL it returns carries `?share=<token>`, which
  `/media/:id` accepts for that event's banner and nothing else. A guest who has answered an event
  can read its banner too.
- `POST /api/events/checkin` takes the event the scanner has open (`eventUri`) and refuses a
  ticket for any other, even another event of the same host.
- `GET /api/groups/:did` also takes a handle, so a `/g/<handle>` link to an unlisted group opens.
- `GET /api/users/:did/profile` (also by handle; the web page is `/u/<handle>`) is a person's public
  profile: their public groups (listed, or unlisted ones the viewer is in too), their newest posts in
  those, and upcoming events they are going to that show attendees. A group's events and who is
  going are for its members, public group or not, so events come only from groups the viewer shares.
  Posts by author come from `ServiceIndex.listPostsBy`, a one-off read on the `post.authorDid` index.
- `/auth/login` takes `returnTo`, a path in the app to land on after signing in.
- Sign-up on Dog Park's PDS needs an invite code (`PDS_INVITE_REQUIRED=true`). The only site-wide
  role is **site admin**: the DIDs in `SITE_ADMIN_DIDS` (`MeResponse.siteAdmin`). They alone may
  use `/api/admin/invite-codes` (`routes/site-admin.ts`), which lists, makes and switches off codes
  through `PdsAdmin` (`atproto/pds-admin.ts`: the PDS's admin API with `PDS_ADMIN_PASSWORD`; an
  in-memory one under DEV_AUTH and in tests). Without the password those routes answer 503
  `Unavailable`. A code's note and maker are sealed in `kv_secret` under `invite-note:<code>`.
- Event reminders (`apps/api/src/push/reminders.ts`) are a sweep once a minute, started beside the
  push service, that remembers in memory only the moment it last ran, starting at boot. A
  reminder that fell due while the API was down is never sent.
- A shared event link is `<origin>/e/<token>`. The website shows it; the phone apps claim it once
  `ANDROID_CERT_FINGERPRINTS` and `APPLE_APP_IDS` are set, which makes the API serve
  `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`
  (`apps/api/src/app-links.ts`).
- Code that reads a request body as a stream lets go of its reader with `stopReading`
  (`apps/api/src/http/streams.ts`), never with `releaseLock()` or `cancel()` directly. Under Bun
  1.3.14 `releaseLock()` throws on a request body that was not read to its end, and only when the
  request came over a real socket, so a test that uses `app.request` does not see it. Anything
  that reads an upload has a test that goes through `Bun.serve` and `fetch` (see "over a real
  socket" in `media.test.ts`).

## Media

- Uploads go to `POST /api/media` and are stored in object storage under a random key. A file up
  to 25 MB is stored (images are re-encoded to strip metadata and get a thumbnail). A larger image,
  video or audio file is compressed with sharp or ffmpeg until it is under 25 MB, or rejected if
  it cannot be. Larger documents are rejected. Nothing over 500 MB is accepted at all. The rules
  are `planUpload` in `packages/shared/src/media.ts`.
- HEIC photos from phones are a grid of tiles. sharp's bundled libvips cannot decode them and
  ffmpeg's command line decodes a single tile, so they go through libheif's `heif-dec`
  (`HEIF_DEC_PATH`, present in the app image). Without it a grid HEIC is refused, never cropped.
- At most two ffmpeg jobs run at once and four wait; beyond that an upload is refused. Images
  have a queue of their own (`imageQueue`: two at once, thirty-two waiting, one libvips thread
  each) and are refused over 120 megapixels, which together bound the memory decoding can take.
  The preview images of links are decoded in the same queue. Anything new that decodes a picture
  with sharp goes through it.
- An upload is bounded before it costs anything. `scopeKind` and `scopeId` come before `file` in
  the form, and the API checks them when the file part starts, so someone who may not post
  somewhere never gets their file onto the disk. One person has at most four uploads under way
  (client-core sends three at a time and queues the rest). Bytes on disk are counted across
  everyone as they arrive against one budget of 3 GB, six of the largest uploads. Encrypted chat
  files are written to disk as they arrive too, not held in memory.
- Media is never public. `GET /media/:id` checks that the caller may read the scope the media
  belongs to (a group, a chat or a profile). A file the caller may not read answers 404, the same
  as one that does not exist.
- In encrypted chats the client encrypts each file before upload, so the server can neither
  compress it nor strip its metadata. A camera's photo (JPEG, HEIC, HEIF: `isCameraPhoto`) is
  therefore always re-encoded on the device through `Platform.shrinkImage`, which drops where it
  was taken and turns an iPhone's HEIC into a JPEG every device opens; a device that cannot read
  the photo refuses to send it. Other images are shrunk only over 25 MB, and other files over
  25 MB are refused (`planEncryptedUpload`). A platform's `shrinkImage` writes a JPEG with no
  metadata, the right way up, and never enlarges.
- Files are deleted by the route that deletes or edits the thing that named them: `dropMedia`
  (`apps/api/src/domain/content.ts`) for posts, comments and channel messages, everything in the
  group's scope when a group is deleted, and `DELETE /api/media/:id` for an encrypted chat
  attachment, which client-core calls when its message is deleted (the server cannot tell which
  message carries which file). The reconciler never deletes files: a record that has vanished can
  come back (a reactivated account), and bytes cannot be rebuilt from atproto. Uploads never
  posted and replaced avatars and banners are not swept.
- Embeds: `GET /api/embed` fetches a link's metadata server-side (with SSRF protection) and returns
  an `Embed`. Preview images are proxied. Only allow-listed providers get a playable iframe.

## End-to-end encrypted chat (`packages/crypto`, `packages/client-core/src/chat`)

- Each person has one X25519 key pair. The public key is in `user.e2eePublicKey`. The private key
  stays on the device, and a copy encrypted with the person's recovery passphrase (scrypt, then
  XChaCha20-Poly1305) is stored in `user_private.keyBackup` so a new device can restore it. Both
  are set through the API (`PUT /api/me/e2ee`), which checks their shape; there is no reducer.
- Each chat has a random 32-byte key per epoch, sealed to each member's public key and
  authenticated by the identity key of the member who sealed it (`wrap.ts`: ephemeral X25519 plus
  a static X25519 term, HKDF-SHA256, XChaCha20-Poly1305), stored as `chat_key` rows. Sealed in
  with the key are `members`, a digest of the DIDs it was made for, and `link`, an HKDF of the
  chat's previous key. The format byte is `0x02`; nothing older is opened.
- A message is a JSON `ChatPayload` encrypted with the epoch key (XChaCha20-Poly1305, random
  24-byte nonce, associated data binding chat, epoch and sender).
- Any membership change starts a new epoch with a new key sealed to exactly the new membership.
  Every reducer that supplies a key requires `newEpoch === keyEpoch + 1`.
- **Leaving supplies no key.** `leave_chat` moves `keyEpoch` on and leaves `keyedEpoch` behind;
  nothing can be sent until a remaining member calls `rekey_chat`. client-core does that when a
  subscribed chat list shows a chat without a key (`noticeKeyless`, after a random short wait so
  that most members find it done), and before a send.
- **A direct message's ID is derived**: `dmChatId(a, b)` is `dm-` plus 40 hex characters of a
  SHA-256 over the two DIDs. The module computes it too (`spacetime/src/dm-id.ts`, its own
  SHA-256, held to the crypto package's by `dm-id.test.ts`) and refuses any other ID for a
  direct message, and a `dm-` ID for a group.

**The server is not trusted with keys.** It stores the rows, publishes the public keys and says
who is in a chat. The chat engine (`engine.ts`, `admit` and `standing`) uses a key only if:

1. it opens with the public key this device **first saw** for whoever sealed it (`KeyManager.pins`
   in the platform's storage), not the one published today. A changed key shows as
   `ChatSummary.changedKeys`; nothing is sealed to it until `acceptKey`, which then re-keys the
   chats shared with that person;
2. it **links** to the nearest key this device already trusts in that chat: a newer key carries
   the link from the trusted one below it, an older key is the one the trusted key above links
   from. A key in the epoch next to a trusted one, and not linked with it, is refused;
3. with nothing to link to (a new device, a chat just joined, someone removed and added back) it
   is the chat's **current** key, newer than any held, whose `members` equals the digest of the
   members the chat shows, sealed by one of them. The current key is checked against the shown
   members again before every send; a mismatch that lasts is `untrusted` and nothing is sent;
4. it is **not older** than the newest key this device has used in that chat;
5. in a `dm-` chat, it was made by and for the two people the ID derives from, whoever else the
   server says has joined.

Opened keys are kept on the device (`keptChatKeysName`), re-sealed to the person's own key, so
they outlast the row and a change of the sealer's key. Anything that changes these rules gets a
test in `chat.test.ts` under "what the server cannot do"; the fake backend there
(`testing/fake-realtime.ts`) plays the server and must keep the module's rules for chat IDs.

Known limits, which the README states for users:

- **Group chats:** the server can add an account of its own to a group chat's member list and,
  by skipping an epoch as a leave does, have it supply a key that rule 3 accepts. The account is
  visible to every member and reads only what follows. Rule 5 closes this for direct messages.
- No forward secrecy within an epoch, no per-message signatures, and public keys are trusted on
  first use (the UI shows a safety number people can compare).
- A person who resets their key loses their history: what was sealed to the old key shows as
  `corrupt` on their devices. `noKey` means only "from before you joined".

## Clients

- `packages/client-core` holds all non-UI client logic and is shared by web and mobile. It is plain
  TypeScript that exposes Svelte stores (`svelte/store`), so it needs no Svelte compiler and runs
  the same under Vite and under NativeScript's webpack. Platform differences (storage, secure
  storage, file picking, push registration) go through a `Platform` interface each app implements.
- `apps/web` and `apps/mobile` contain UI only. If logic is needed by both, it belongs in
  `client-core`.
- Most `my_*` views hand out a table's own rows, which have a primary key, and the SDK reports a
  changed row of that kind only through `onUpdate`. The realtime client (`packages/stdb/src/realtime.ts`)
  listens to insert, delete and update; anything else that watches the client cache must too, or
  changes to rows already on screen show only after a reload.
- The website is an installable PWA. Its service worker (`apps/web/src/service-worker`) is
  registered on every load (`lib/data/pwa.svelte.ts`), precaches the build and static files,
  fetches pages network first with the cached shell as the offline fallback, and never caches
  anything under the API's paths: answers, media and tiles are private, and a browser may be
  shared. It shows pushes, keeps the icon badge, and sends a tapped notification's path to an open
  window (`dogpark:open`) rather than reloading it. The API serves `service-worker.js` and the
  manifest with `no-cache`. iPhone and iPad Safari push only to a Home Screen app, so Settings shows
  how to add it there before offering push.
- The mobile app uses pure-JS crypto (`@noble/*`) because the NativeScript runtime has no AES-GCM
  or ECDH in WebCrypto, and a WebSocket polyfill (`@valor/nativescript-websockets`).
- iOS has rules of its own, found on the first simulator run (`apps/mobile/README.md` has the
  detail). A tab's page is not a view controller UIKit will present from, so modals open from
  the root view or the modal on top (`app/nav/nav.ts`). Nothing resizes for the keyboard, so
  `app/lib/native/keyboard.ts` does it; IQKeyboardManager slid the whole window and was removed.
  The Keychain outlives the app, so the first run after an install clears the app's own items
  (`secure-storage.ios.ts`). A simulator build needs `NSSkipMLKitFromIOSSimulator=1`, and a
  device build must not have it. A view that holds buttons must not itself be `accessible`, or
  VoiceOver cannot reach them.
- NativeScript's JS engine has no Unicode or locale tables: `Intl` is missing, `\p{…}` does not
  compile, `String.prototype.normalize` hands its input back and `toLocaleString` formats nothing.
  So `shared`, `crypto`, `stdb` and `client-core` use none of them (a test in client-core guards
  it). Names become IDs through `foldLatin`, counts are written with `formatCount`, and the mobile
  app installs the operating system's NFKC normalizer with `setNormalizer` from `@dogpark/crypto`
  before anything touches a passphrase; without one the crypto package refuses to make or open a
  key backup, because a passphrase must derive the same key on every device.

## Commands

```sh
bun install              # workspaces (everything but apps/mobile)
bun run dev              # local stack: SpacetimeDB, module publish, API, web
                         #   --no-hot --no-web: an API that stays put, for an emulator or a second Vite server
bun test                 # unit tests
bun run typecheck        # every workspace, and scripts/
bun run smoke            # 18 steps through client-core against a running `bun run dev`
bun run stdb:publish     # publish the module to the local SpacetimeDB
bun run stdb:generate    # regenerate packages/stdb/src/generated
bun run secrets:generate # print fresh values for every secret (never written to the repo)
bun run lexicons:publish # publish /lexicons to a PDS (refuses a non-local one without --yes-publish)
bun run deploy           # deploy to Fly.io (owner only); --dry-run prints every command
```

The live gateway and the reconciler are checked against real servers, not mocks:

```sh
DOGPARK_API_PORT=8791 ./scripts/atproto-dev/start.sh   # local PLC, PDS and group host (needs Docker)
bun scripts/atproto-dev/e2e.ts                         # 47 steps: sign-in, groups, records, polls, sync
bun run dev --live                                     # the whole API on the live gateway (port 8791)
bun run smoke --live                                   # the smoke test, with real accounts and OAuth
./scripts/atproto-dev/stop.sh
```

`e2e.ts` and `dev --live` listen on the same port, so run one at a time. Run both checks after
changing anything under `apps/api/src/atproto/live` or `apps/api/src/sync`: the reconciler's races
with the routes only show against the real group host, and more than one run in a row is worth it
(the sign-in limit allows two smoke runs a minute).

## Rules for code in this repo

- TypeScript, strict, ES modules, explicit `.ts` import extensions inside packages. No `any`
  unless a comment says why. No default exports except where a framework requires one.
- Validate at the boundary. Anything from a client, a PDS, the group host or another app's record
  is untrusted: check its shape and size before using it. Records from other apps may be malformed;
  the reconciler skips them, it never throws on them.
- Never build SQL by concatenating unchecked strings. View arguments go through the helpers in
  `packages/stdb`, which escape them.
- Never log tokens, passphrases, keys, message plaintext or anyone's location.
- Comments say why, not what. Each file starts with a short comment saying what it is for.
- User-facing text is plain and specific. No lorem ipsum, no placeholder screens.
- Svelte 5 runes only (`$state`, `$derived`, `$props`, `$effect`); no legacy `export let` or
  `$:`. Run the Svelte MCP autofixer on new components when it is available.
- Tests sit next to the code as `*.test.ts` and run with `bun test`. Logic in `shared`, `crypto`
  and `stdb` is tested directly; API routes are tested against the in-memory gateway and a local
  SpacetimeDB.
- Do not add a dependency for something a few lines do. Do not add speculative abstractions.
- Never commit secrets. Never run a deploy, create Fly resources, or publish to a non-local
  SpacetimeDB unless the owner asked for exactly that.
