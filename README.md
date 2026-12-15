# Dog Park

Dog Park is a groups product, in the spirit of Facebook Groups, built on
[atproto Spaces](https://atproto.com/blog/atproto-spaces-alpha) and the
[Atmosphere Groups](https://github.com/bluesky-social/group-host) spec. It runs as a website and as
native iOS and Android apps.

People who have never used atproto create an account on Dog Park's own PDS and get a handle like
`alex.dogpark.space`. People who already have an atproto account sign in with it. Either way, what
a member posts in a group is stored in that member's own repository, inside a space the group
controls, so the content is theirs and other atproto apps can work with it.

This file is for whoever runs or deploys Dog Park. [CLAUDE.md](CLAUDE.md) is for whoever changes
the code, and [infra/README.md](infra/README.md) is the operator runbook.

## What it does

- **Accounts.** Sign up on `dogpark.space` or sign in with an existing atproto handle. Signing up
  for a Dog Park account needs an invite code, which Dog Park's site admins (`SITE_ADMIN_DIDS`)
  issue from Settings → Invite codes; signing in with an account from elsewhere needs none.
  Sign-up asks for a display name, and offers to share the person's **location** from their browser or phone.
  Dog Park keeps only the last location shared, refreshes it when the app opens if the person has
  allowed it, and lets them update or forget it in Settings.
- **Home.** New posts from every group the person belongs to, upcoming events from those groups,
  and a sidebar of their chats and channels with unread counts.
- **Groups.** Search for groups or create one. A group is public or private, and joining is open,
  by approval or by invitation.
  - Custom roles, each with a flair (a colour and an emoji) shown next to members' names.
  - Admins grant roles five powers: manage the group, manage members (approve join requests,
    invite, remove, assign roles), moderate, manage channels, manage events.
  - Posts with images, video, files and link embeds; comments with nested replies; @mentions in
    posts and comments.
  - Polls: a post can ask a question with 2 to 6 answers. Members vote for one, can change or
    take back their vote, and the poll closes after 24 hours. Everyone sees the counts; nobody
    sees who voted for what.
  - A group can set an **area**: a point on a map and a radius in miles or kilometres. Members
    whose last location is outside it can read the group but not post, comment or write in its
    channels. Admins who can manage the group are not held to it.
  - Channels: live chats inside the group.
- **Events.** Name, description, banner, date and time, location. The guest list can be shown or
  hidden. An event can be for members only, or open to anyone a member shares its link with.
  Everyone who is going gets a unique QR ticket, and event admins check people in by scanning it.
- **Chats.** One-to-one and group chats, end-to-end encrypted. People can be added and removed.
- **Media.** Posts, comments, channel messages and chats all take attachments and embeds. Each
  attachment is at most 25 MB as stored; larger images, video and audio are compressed to fit.
- **Notifications.** In the app, by web push, and by push on iOS and Android.
- **Installable website.** The website is a progressive web app: it can be installed from the
  browser (Settings → Install Dog Park), opens without a network once it has loaded, and gets push
  notifications and an unread badge like an app. On iPhone and iPad, Safari delivers web push only
  to a site added to the Home Screen, so Settings walks people through that first.

## How it is put together

```
                         ┌──────────────────────────── Fly.io ────────────────────────────┐
 web (SvelteKit SPA) ───▶│ dogpark-app      API (Bun + Hono), built web app, media, OIDC   │
 iOS / Android       ───▶│   dogpark.space                                                 │
 (NativeScript)          │        │ writes records            │ index writes   │ bytes     │
                         │        ▼                            ▼                ▼           │
                         │ dogpark-pds                   dogpark-stdb       Tigris bucket   │
                         │   pds.dogpark.space             db.dogpark.space  (private)      │
                         │   *.dogpark.space handles       SpacetimeDB                      │
                         │        ▲                            ▲                            │
                         │ dogpark-groups                      │ live subscriptions         │
                         │   groups.dogpark.space              │ (read only, per person)    │
                         │   *.groups.dogpark.space handles    │                            │
                         └─────────────────────────────────────┼────────────────────────────┘
 web, iOS, Android ◀───────────────────────────────────────────┘
```

| Service | Fly app | Hostname | What it is |
| --- | --- | --- | --- |
| App | `dogpark-app` | `dogpark.space` | The API, the built website, media, OAuth and OIDC |
| PDS | `dogpark-pds` | `pds.dogpark.space`, handles `*.dogpark.space` | The reference atproto PDS, with Spaces |
| Group host | `dogpark-groups` | `groups.dogpark.space`, handles `*.groups.dogpark.space` | `bluesky-social/group-host`, the server that holds group accounts, roles and memberships |
| Database | `dogpark-stdb` | `db.dogpark.space` | SpacetimeDB, behind a proxy that exposes only the subscribe route |
| Media | Tigris bucket | none | Private object storage, read only through the API |

There are three stores, and each fact lives in exactly one of them:

1. **atproto** holds group content: posts, comments, channel messages, events, group settings,
   role flairs and profiles are records. Groups, roles, memberships, join requests and invites
   belong to the group host.
2. **SpacetimeDB** holds a realtime, queryable copy of that content, plus everything that is not an
   atproto record: people's last locations, RSVPs, tickets and check-ins, poll votes, notifications, read markers, push
   device tokens, sessions and encrypted chats.
3. **Object storage** holds media bytes.

Clients read from SpacetimeDB over a WebSocket, through views that check on every evaluation what
the signed-in person may see, and write through the API. The API writes to the person's PDS first
and to the index second. A reconciler reads each group's spaces and brings the index in line with
records written by other apps, edits, deletions and membership changes.

The copy of atproto data in SpacetimeDB can be rebuilt from atproto. The app-private data cannot.
**Back up the database volume.**

## Why SpacetimeDB

The brief asked whether [SpacetimeDB](https://spacetimedb.com/docs/) is a good choice over hosted
Postgres. It is a workable choice for this product, and it is what Dog Park uses, but it comes with
costs that anyone running this should know.

What it buys:

- Channels, chats, the feed, unread counts and notifications are live for every client with no
  realtime layer to build: clients subscribe to views and rows arrive as they change.
- Access control sits next to the data. Tables are private; a view decides, per person and on every
  evaluation, which rows that person gets.
- One process and one volume to run, instead of a database plus a WebSocket fan-out service.
- Most of what it stores is an index of atproto, so the worst case for that part is a rebuild.

What it costs:

- **No `ORDER BY` or `LIMIT` in subscriptions.** Paging is built by hand: posts, channel messages
  and chat messages carry a per-container sequence number, and views return the newest *n* by
  index range.
- **No full-text search.** Group search runs in the API over its in-memory copy of the group
  table. That is fine for thousands of groups and will need replacing well before millions.
- **Restrictive schema changes.** A column that holds data cannot be renamed, retyped, reordered
  or removed; new columns go at the end with a default. Fields likely to change are stored as JSON
  strings for that reason.
- **One node.** A self-hosted instance has no replication or failover. Backups are volume
  snapshots plus the procedure in [infra/README.md](infra/README.md). An outage of
  `dogpark-stdb` takes reading offline until it is back.
- **Open publishing.** A SpacetimeDB server lets any client publish a new database. The public
  hostname therefore reaches only a proxy that passes the `dogpark` database's subscribe route;
  the full HTTP API is reachable only on Fly's private network.
- **Licence.** SpacetimeDB is under the Business Source License 1.1, whose additional use grant
  permits one production instance. Dog Park runs one. Read the licence before changing that.
- **Maturity.** The TypeScript module API and views with arguments are recent (views with
  arguments arrived in 2.13; this repository pins 2.17). Expect to read release notes before
  upgrading.

If any of these becomes a blocker, the migration path is contained: the API reads and writes the
index through one interface (`ServiceIndex`) and clients read through one (`RealtimeClient`).

## Run it locally

You need [Bun](https://bun.sh) 1.3 or later, the [SpacetimeDB CLI](https://spacetimedb.com/install)
at 2.17 (`spacetime version install 2.17.0 && spacetime version use 2.17.0`), and `ffmpeg` on your
`PATH` for video and audio compression.

```sh
bun install
cp .env.example .env
bun run dev
```

`bun run dev` starts a local SpacetimeDB with its data under `.data/`, publishes the module, starts
the API on <http://localhost:8787> and the website on <http://localhost:5173>. With `DEV_AUTH=1`
(the default in `.env.example`) you sign in as made-up accounts and no PDS or group host is needed:
groups, roles and records are kept in an in-memory stand-in for atproto, so they are gone when the
API restarts, while the SpacetimeDB data under `.data/` stays.

```sh
bun test                 # unit and API tests
bun run typecheck
bun run stdb:publish     # republish the module after changing /spacetime
bun run stdb:generate    # regenerate the client bindings after changing the schema
```

Photos from iPhones are HEIC files. To accept them locally, install libheif
(`brew install libheif`, or `libheif-examples` on Debian); without it those photos are refused and
everything else works. The production image has it.

## Check it end to end

`bun test` checks each part against stand-ins for the others. The tests that need a database
start a throwaway SpacetimeDB of their own and stop it when they finish; if a run is killed
part-way one can be left behind, and `pkill -f dogpark-stdb-test-` stops them. Two more checks
run the parts against each other.

**The smoke test** drives the client library the website and the phone apps are built on, as four
people, against a running API and a real SpacetimeDB. It covers sign-in, a public group, posts
with mentions, threaded comments, a poll, an image upload, a role with a flair and a power, moderation, a
channel with unread counts, an event with RSVPs, QR tickets and check-in, a group area, a
private group with join requests, encrypted chats with an attachment, a removed member and a
second device, and signing out everywhere.

```sh
bun run dev      # in one terminal
bun run smoke    # in another: 18 steps
```

**Against real atproto servers.** `scripts/atproto-dev` runs a PLC directory, a PDS and a group
host on this machine (the group host needs Docker). With them up, the API runs as it does in
production: real OAuth, real groups on the group host, no `DEV_AUTH`.

```sh
DOGPARK_API_PORT=8791 ./scripts/atproto-dev/start.sh
bun run dev --live       # the API on the live gateway, port 8791
bun run smoke --live     # the same 18 steps, with accounts made on the local PDS
./scripts/atproto-dev/stop.sh
```

`bun scripts/atproto-dev/e2e.ts` checks the gateway and the reconciler on their own against the
same servers, in 47 steps. It listens on the API's port, so stop `bun run dev --live` first.

Two things to know about the live mode. A browser cannot finish signing in, because the local PDS
sends it back to an address only the local servers can resolve; the smoke test signs in the way
the phone apps do instead. And the API allows 30 sign-ins a minute from one address, of which one
smoke run uses about 15, so a third run inside a minute is refused.

## Phone apps

`apps/mobile` is the iOS and Android app: NativeScript with a native interface written in
Svelte 5, not a web page in a wrapper. It shares everything that is not interface with the
website (`packages/client-core`): the API client, the live data, the chat encryption.

It is not part of the Bun workspace and has its own install:

```sh
cd apps/mobile
npm install
adb reverse tcp:8787 tcp:8787 && adb reverse tcp:3000 tcp:3000   # an emulator's localhost is not yours
npm run android        # or: npm run ios (needs a Mac with Xcode)
```

A debug build talks to `bun run dev` on this machine and offers the development sign-in. A
release build talks to `https://dogpark.space` and refuses anything that is not HTTPS.

Before the apps can go to the stores, the owner supplies what cannot live in a repository: the
Firebase files that make push notifications work, the Android and iOS signing keys, and the
signing fingerprints that let `https://dogpark.space/e/<token>` open the app
(`ANDROID_CERT_FINGERPRINTS` and `APPLE_APP_IDS` on the API). Without the Firebase files the
apps build and run, and Settings says push is unavailable. [apps/mobile/README.md](apps/mobile/README.md)
lists each item and where it goes.

## Encrypted chats: what is protected and what is not

One-to-one and group chats are end-to-end encrypted. The server stores ciphertext and cannot read
messages, chat titles or chat attachments.

- Each person has one X25519 key pair. The private key stays on the device. A copy encrypted with
  the person's **recovery passphrase** (scrypt, then XChaCha20-Poly1305) is stored on the server
  so a new device can restore it. **If the passphrase is forgotten and no signed-in device still
  has the key, the chat history cannot be recovered by anyone.**
- Each chat has a random key per epoch, sealed to each member's public key and authenticated by
  the member who sealed it. Any change of membership starts a new epoch, so a removed member
  cannot read what comes after and an added member cannot read what came before.

The server stores the sealed keys, publishes everyone's public key and says who is in each chat.
The apps take none of that on trust:

- **A key is opened with the public key the device first saw for whoever sealed it**, not with the
  one the server publishes today. If a different key is later published for someone, every chat
  shared with them says so, the safety number shows as changed, and nothing is sealed to the new
  key until the person using the app accepts it.
- **Each new chat key carries proof that whoever made it held the one before**, so only someone
  who was in the chat can move it forward, and a device never goes back to a key older than one it
  has used.
- **A device starting from nothing** (a new phone, a chat just joined) accepts only the chat's
  current key, made for exactly the people the chat lists, by one of them. The same is checked
  before every send. If the list and the key disagree, nothing is sent.
- **A one-to-one chat's ID is computed from its two members.** The apps know who such a chat is
  between without asking, and use no key made by or for anyone else. The database refuses a
  one-to-one chat under any other ID.
- **Someone who leaves a chat does not choose its next key.** The chat has no key until the app of
  a member who remains supplies one, which happens within about a second while that app is open,
  or when one of them next sends.

Limits, stated plainly:

- **A group chat's member list comes from the server.** A server that had been taken over could
  add an account of its own to a group chat, as if a member had added it. It cannot do that
  unseen: the account is in the member list on every device, and it can read only what is sent
  after it appears. One-to-one chats are not open to this.
- Public keys are trusted on first use. The first key a device sees for someone could already be
  the wrong one. Two people can compare the safety number the app shows, in person or over
  another channel, to rule that out.
- No forward secrecy within an epoch: someone who obtains an epoch key can read every message of
  that epoch.
- No per-message signatures: members of a chat are trusted not to forge each other's messages.
- If someone replaces their encryption key (they forgot their passphrase and started again), they
  lose their own chat history. Until the people they chat with accept the new key, what those
  people send is still sealed to the old one, and the person who started again cannot read it.
- The server sees who is in which chat, when messages are sent and roughly how large they are
  (messages are padded). It can also drop, replay or reorder messages within a chat, or refuse
  service altogether.
- A link preview in a chat is fetched through the server, which therefore sees that link.
- Push notifications for chats cannot show message text.
- Group channels are **not** encrypted, deliberately, so moderators can moderate them.

## Locations and group areas

A person's location is app-private data: the browser or phone reports it, the API rounds it to
about 100 metres, and it is stored in SpacetimeDB, never written to atproto, never shown to other
people and never logged. Only the last one is kept. It is what the device says, so someone
determined to can pretend to be elsewhere; the area keeps a group local, it does not prove where
anyone lives.

A group's area (its centre and radius) is in the group's settings record, so it is public to
anyone who can read the group. It is enforced in two places, because members write to their own
PDS and atproto cannot enforce it: the API refuses a post, comment or channel message before
writing it, and the reconciler does not index one whose author's last location was outside the
area when it was first seen. Something written directly to a member's PDS by another app
therefore exists in their repository but never appears in Dog Park. Changing an area later does
not hide what was already written.

Map tiles come from OpenStreetMap (`MAP_TILE_URL`), fetched and cached by the API, so the tile
server never learns who is looking at which place.

## Media

- A file up to 25 MB is stored as it is, except that images are re-encoded to strip metadata
  (including location) and to make a thumbnail.
- A larger image, video or audio file is compressed until it is under 25 MB, or rejected if it
  cannot be. Larger documents are rejected. Nothing over 500 MB is accepted.
- In encrypted chats the server never sees the plaintext, so it can neither compress a file nor
  strip a photo's metadata. The app does both before encrypting. A photo (a JPEG, or an iPhone's
  HEIC) is always re-encoded on the device as a JPEG, which removes where it was taken and lets
  every device open it. Other images are shrunk only when they are over 25 MB, and other files
  over 25 MB are refused. A browser that cannot read HEIC, which is every browser but Safari,
  refuses to send one and says why.
- Media is never public. Every read goes through the API, which checks that the caller may read
  the group, chat or profile the file belongs to.
- Deleting something deletes its files. A post, comment or channel message takes its attachments
  with it, as does an edit that removes one. Deleting a channel or a group deletes everything
  uploaded to it. Deleting a chat message deletes its encrypted attachments.
- One person can have four uploads under way at a time; the apps send three at once and queue the
  rest. A photo of more than 120 megapixels is refused.

## Security

What the server does to protect accounts and itself, beyond the encryption above:

- **Sessions.** The website's session is an `HttpOnly`, `Secure`, `SameSite=Lax` cookie, and any
  request that changes something must come from the site's own origin. The phone apps hold a
  token in the device's secure storage. Only a hash of either is stored.
- **Signing out everywhere.** "Sign out of all devices" in Settings ends every session of the
  account and stops its browsers and phones receiving push notifications. It also cuts off every
  connection the account has open to the database, for good: to the database the account's next
  sign-in is someone new, so a connection left open on a lost phone reads nothing from then on,
  and the token that phone holds opens no new one. Other devices signed in to the account notice
  and go back to the welcome screen by themselves.
- **Sign-in finishes where it started.** A sign-in is tied to the browser that began it, so a
  link made with one account cannot sign someone else in as that account. A phone app also proves
  it is the app that began the sign-in before it is given a session, because other apps on a
  phone can see the link that brings the person back.
- **Nobody is added to a group they did not ask to join.** An admin can approve only a request
  that is waiting, invite someone (who must accept), or remove a member.
- **Media is private.** A file is served only to someone who may read the group, chat or profile
  it belongs to, and the API checks that the uploader may post somewhere before it accepts a byte
  of the file.
- **Other servers are not trusted.** A person's records live on a server they choose. Dog Park
  checks the shape and size of everything it reads from one, gives each call thirty seconds, and
  refuses to call an address that is not on the public internet. Link previews are fetched under
  the same rule, and their images are proxied so that viewers never contact the linked site.
- **A ticket is checked in at its own event.** The scanner sends the event it has open, and a
  ticket for any other event is refused there.
- **An event's share link shows only that event.** Someone holding the link sees the event and
  its banner without signing in, and nothing else of the group. Answering it needs an account.
- **Limits.** Sign-in is limited to 30 attempts a minute from one address and writes to 120 a
  minute for one person. One person can start 30 chats an hour and name 500 people in them.
  Request bodies, uploads on disk, and image and video processing all have fixed bounds, so one
  person cannot use up the machine.

Two reviews of the code for security problems were done while it was built, one of the API and
one of the database module and the encryption. Everything they found was fixed, except the limit
on group chat member lists stated above, which is a property of the design and not something a
fix removes. The tests that came out of both reviews are in the suite.

## Configuration

The API is configured by environment variables. [.env.example](.env.example) lists every one with a
comment, and `apps/api/src/config.ts` is the only code that reads them. Locally the defaults work.
For production `bun run secrets:generate` prints a fresh value for every secret and the deploy
script sets them; [infra/README.md](infra/README.md) has a table of what each one is and what it
costs to change. Three are worth knowing about before then:

- `DEV_AUTH=1` lets anyone sign in as any made-up account. It is for local work only.
- `OIDC_ISSUER` is part of the identity that owns the database. Set it once and leave it.
- `SYNC_NOTIFY_URL` is where the group host reports that a space changed. It defaults to the app's
  public address; set it only if the group host reaches the API some other way.

## Deploying

Everything deploys to Fly.io from this repository: four apps, three volumes and one Tigris bucket,
for a fixed cost of about $44 a month plus storage and traffic. Deploying is the owner's job, from
a laptop with `flyctl`, `bun` and the `spacetime` CLI; nothing in this repository deploys by
itself.

```sh
bun run secrets:generate > infra/.secrets.env   # git-ignored; then fill in the blanks it leaves
bun run deploy --dry-run                        # prints every command and runs none
bun run deploy                                  # lists what it will create, asks, then does it
```

The deploy prints the DNS records to create as it goes, and can be resumed from any step with
`--from <step>`. [infra/README.md](infra/README.md) is the runbook: the first deploy, DNS,
secrets, upgrades, rollbacks, backups and restore, costs, and what to check when something is
down.

### Who can start a group

As configured, any atproto account can start a group on `groups.dogpark.space`, in Dog Park or by
calling the group host directly. This is the setup that was built and tested. The group host can
instead be closed so that only people an operator admits may start groups
(`GROUP_HOST_MODE=founders`), but then ordinary Dog Park members cannot create groups either. The
middle ground, where the host is closed to outsiders and Dog Park vouches for its own members, is
supported by the group host but not built here; `infra/README.md` says what it would take.

## What has been tried, and what has not

Everything below ran on one Mac, except the deploy to Fly.io at the end of the first list. No
real person has used it.

Tried:

- `bun test` and `bun run typecheck` pass. The tests that need a database run against a real
  local SpacetimeDB, not a stand-in.
- The smoke test passes against `bun run dev`, and against a local PLC directory, PDS and group
  host (`--live`), several runs each. `e2e.ts` passes against the same servers.
- The four images in `infra/` build. The app image was run on its own with the development
  sign-in: the smoke test passes against it, it serves the website's pages, and a 12-megapixel
  iPhone-style HEIC comes out whole. The backup and restore steps in `infra/README.md` were run
  against the PDS, group host and database images.
- `bun run deploy --dry-run` prints its commands and stops.
- The website, by script, with a separate browser for each person, against the running stack,
  in Chromium and again in WebKit (Safari's engine as Playwright builds it; the group and
  sign-out checks at an iPhone's size, with touch): signing in and onboarding; making a group, a post, a join request and its
  approval, comments and replies, a notification, a channel and the home feed; encrypted chats
  between four people (a picture, removing someone, someone leaving, a new browser unlocked with
  the passphrase, a changed key and accepting it); a shared event link opened signed out and
  followed through to a ticket and check-in; and signing out everywhere, where a second browser
  lands on the welcome page by itself. Every screen was also loaded from sample data at four
  widths, light and dark.
- The Android app on an emulator and the iOS app on an iPhone simulator (iOS 27.2), each flow
  against the running stack with scripted people at the other end, and a release build of each
  inspected. From both, a 12-megapixel photo with a GPS position, as JPEG and as HEIC, sent in
  an encrypted chat was decrypted at the other end and measured: an upright JPEG, no larger
  than it was taken, with no position in it. [apps/mobile/README.md](apps/mobile/README.md)
  lists each flow.
- **The deploy to Fly.io**, once, on 2026-12-08, with `bun run deploy` a step at a time: four
  apps, three volumes, the bucket and seven certificates, two of them wildcards. Afterwards every
  public address answered as `infra/README.md` says it should, the API was connected to its
  database over the private network, the database's admin routes were closed from outside, and
  starting a sign-up from the site reached the PDS's own page. Five things were wrong on the
  way and are fixed here: Fly's free plan cannot hold this and a new account is held to 5 GB a
  volume; the deploy script gave flyctl paths it reads differently; Bun crashed building the
  website on Fly's builder, so that step runs under Node; Fly's check of the app waited for the
  database, which was waiting for the app; and the lexicons were not published, without which
  nobody can sign in.

Not tried:

- **Anyone using the deployed site.** No account has been made through it, so no verification
  email has been seen to arrive, no sign-in has been finished in a browser there, and nothing
  past the welcome page has been used: no group, post, upload to the bucket, chat or push.
- **On Fly.io:** a volume snapshot or a restore, the group host telling the app that a space
  changed, and a second deploy of the PDS, the group host or the database server.
- **The iOS app on a real iPhone.** It runs on the simulator. It has not been signed, archived
  or installed on a device.
- **Push notifications arriving**, on the web or on a phone. Sending is tested against
  stand-ins for Google's, Apple's and the browsers' push services; nothing has been sent to the
  real ones, and no browser or phone has shown one. Phones need the owner's Firebase files first.
- **Scanning a ticket with a phone's camera.** Check-in was done by typing the code.
- **A real atproto sign-in in a browser or on a phone.** The local PDS cannot send a browser back
  (see "Check it end to end"), so OAuth was exercised by script, the way the phone apps do it.
  Signing in with an account from bsky.social or another PDS has not been done at all.
- **Some screens of the website against the running stack**: roles and flairs, moderation,
  invites, group areas, and creating or editing an event. They were looked at with sample
  data, and the smoke test does the same things through the client library the screens call.
- **A real phone**, Safari itself (on a Mac or an iPhone), Firefox, and a screen reader.
- **A photo taken with an iPhone.** The HEIC files used were made on the Mac: a 24 MB one in
  tiles, and one stored on its side with a note to turn it, as a phone held upright writes them.
  Both come out whole and upright, and a test holds the second. A real camera's file has not
  been through it.
- **Load.** Nothing has been measured with more than a handful of people or a group with more
  than a few dozen records.
- **Rotating the key that signs database tokens**, as "Known limits" says.

## Known limits

- **One API machine.** The reconciler, push delivery, the OAuth refresh lock and the API's
  in-memory copy of the index all assume a single process. `infra/app/fly.toml` says what would
  have to change to run two.
- **Changes made by other apps can take five minutes to appear.** The group host tells Dog Park
  when a space changes, once and without retrying. If that message is lost, the change is picked
  up by a sweep that runs every five minutes. What people do in Dog Park itself appears at once.
- **The reconciler reads a whole space each time**, so its cost grows with the size of a group.
  It does not mirror join requests or invites made in other apps, does not send notifications for
  records other apps wrote, and applies a group's area only when a post, comment or message is first indexed.
- **Push notifications are best effort.** One raised while the API is disconnected from the
  database is not pushed; it still shows in the app.
- **A person keeps their newest 500 notifications.** Older ones are dropped, and the unread badge
  counts only the notifications a client has loaded.
- **Unlocking chats is slow on purpose.** Deriving the key from the recovery passphrase takes a
  few seconds on a laptop and longer on a phone.
- **Some files are never cleaned up.** Uploads that were never posted, avatars and banners that
  were replaced, attachments on other people's comments under a deleted post, and the files of
  anything deleted through another atproto app stay in storage. Nothing sweeps them yet.
- **Search is a scan** of group names and descriptions in the API's memory. See "Why SpacetimeDB".
- **Rotating the key that signs database tokens** (`OIDC_PRIVATE_JWK`) may need a SpacetimeDB
  restart before new tokens are accepted. This has not been tried.
