# Dog Park

Dog Park hosts communities, free. A community gets an installable web app at `<slug>.dogpark.space`,
or on its own domain, with groups, posts, polls, channels, events with tickets, and
end-to-end encrypted chat. People can add groups from other communities to the app they already use.
The same software runs a single community on its own server.

`dogpark.space` itself is the platform's site: what Dog Park is, starting and running a
community, and accounts. The first community is **Bonfire** (`bonfire.dogpark.space`).

This file is the working agreement for anyone, human or agent, changing this repository. The README
is for setting it up and running it.

## Decisions already made (do not reopen without the owner)

| Decision | Choice |
| --- | --- |
| What it is | A hosted platform, **free for every community with every feature**: own domain, member handles, unlimited members and groups. No plans, no billing, no payment code (decided 2026-12-15; what had been built is in git at `845e9ef`). The software can also be self-hosted. |
| Who provides it | **Onion DAO**, an Illinois 501(c)(3). The platform's pages say "by Onion DAO"; a community's app shows the community's name. Support is **support@oniondao.dev**. Both come from `src/lib/platform/operator.ts` and are null on a self-hosted install. |
| License | **MIT**, copyright Onion DAO. Names and logos are not covered. |
| Clients | **The web app only, a PWA.** The phone apps were deleted in December 2026. No NativeScript, FCM, APNs, bearer sign-in or app links. |
| Code base | The social code from `../oniondao-webapp` (which began as Dog Park's). Same root layout, so fixes can be carried between the two. |
| Runtime and UI | Bun 1.4+, SvelteKit 3, Svelte 5 runes, TypeScript strict |
| Database | **Postgres** through Postgres.js. SpacetimeDB is gone. |
| Tenancy | One process, one database, one index of every group. A community is a brand, its hosts, a plan and a list of groups. It is not a separate copy of anything. |
| Record names | `space.dogpark.*`, permanent, and neutral: every deployment of this software writes them. |
| Chats | End-to-end encrypted. The server stores ciphertext and wrapped keys only. Group channels are not encrypted, so they can be moderated. |
| Design | Flat, modern, pastel. No drop shadows, no gradients. The logo is the dog in `scripts/brand/dog.png`. |
| New accounts | **Never open.** The PDS takes only single-use invite codes. Our form hands one out after **Cloudflare Turnstile** (not hCaptcha), 20 a day for one address and 100 in all; `SIGNUP_INVITE_ONLY=1` leaves only codes a site admin makes. **From outside the US** (`SIGNUP_COUNTRIES`) there is no form: the person asks, and a site admin has to say yes before an account exists, or an admin of the community they came from once a site admin has allowed that community to answer (off by default; 5 a day for one community, 50 a day in all) (decided 2026-12-15, changed 2026-12-16). Dog Park has had spam accounts before. |
| Other deployments | **Open to all of them** (docs/federation.md). A group stays at its home; a person's own app passes their requests on and makes their writes. No registry and no approval. Running a group, and encrypted chats, stay in a group's or person's own app. |
| Hosting | Fly.io. Deploys are run by the owner, or by an agent only when the owner asked for exactly that. |

## Names and hosts

| Host | What answers |
| --- | --- |
| `dogpark.space` | The platform's site, the one OAuth client and its callback, the site's DID document |
| `<slug>.dogpark.space` | A community's app. Also serves the community's DID at `/.well-known/atproto-did` |
| A community's own domain | The same app |
| `pds.dogpark.space`, `*.pack.dogpark.space` | The account server. New accounts are `name.pack.dogpark.space` |
| `groups.dogpark.space`, `*.groups.dogpark.space` | The group host |

Member handles have a level of their own (`.pack.`) so that a person's name and a community's
address can never be the same host. One shared handle domain also means a new community needs no
change to, or restart of, the PDS. A community with its own domain can give members
`name.their.domain`: the account is made under `.pack.` and the handle is changed after, which the
PDS allows for any name that resolves to the account.

## What a community is

**A community is a group.** Its *home group* is an ordinary `org.atgrp` group on the group host,
whose handle is the community's host. The home group's members are the community's members, its
roles are the community's roles (`manageGroup` in the home group = runs the community), its join
policy is the community's, and its board is the community's front page. There is no second
membership system, and a community can move to another host the way a group can.

Around the home group, the app's database keeps what is not atproto's: slug, hosts, look,
usage, and which other groups belong to the community (`packages/communities`).

- A group belongs to at most one community. Membership of a community does not make someone a
  member of its other groups; each has its own join policy.
- **Deleting a group:** its own admins can, and so can the admins of the community it belongs to. A
  community admin sees every group of the community in a list (name, size, admins), private ones
  included, but nothing inside a group they are not in. Our service account deletes the group for
  them, with the admin permissions its bot role holds in every group; it uses those for nothing else.
- A person is one DID everywhere. Their account, sign-in, encrypted chats and blocks are theirs,
  not a community's.
- **What a person sees in community X's app:** X's groups, plus the outside groups they added to
  X's app. Group search, group lists, people search, the feed, events and notifications all follow
  that. Chats are the person's and show in every community's app at its `<slug>.dogpark.space` address.
- **A sign-in on a community's own domain works for that community only:** its groups, and nothing
  else of the person's. Their chats, the chat key and its backup, groups added from elsewhere, and
  what belongs to the whole account (email, location, push devices, signing out everywhere) are at the
  community's `<slug>.dogpark.space` address, and the app says so there. Whoever holds the domain may
  hold that cookie, so the server enforces it, in one place that fails closed:
  `packages/api/src/domain/own-domain.ts` names every API route, live view and call, and refuses
  what it does not name (decided 2026-12-16).
- A direct link to a group of another community opens in any community's app if the person may read
  it there, with an "Add to <community>" button.
- Who may read what is unchanged by any of this: group membership decides, in SQL. Community scoping
  only decides what is *listed*. A bug in scoping must never be able to show private content.

- **Groups of other deployments** can be added to any community's app too. They are not in our index:
  the app asks their home each time (`/remote/<home host>/…`), and their home serves ours
  (`/federation/…`).

`packages/communities/src/types.ts` is the contract between the parts. Change it deliberately, and
change both sides together.

## Which community a request is for

`hooks.server.ts` resolves the `Host` header once, through `Communities.siteFor`, into
`event.locals.site`: the platform, a community, or unknown (a plain 404 that names no community).
Nothing else reads the host. The social API gets the community as `c.env.community`; it never
guesses one.

- **No absolute URL is stored.** Rows and records keep paths (`/media/<id>`, `/avatars/<id>`). Links
  that leave the app (share links, emails) are built from the community's primary host.
- Cookies are `__Host-` cookies, host-only: communities are siblings under one domain and must never
  read or set each other's.
- The manifest, icons, colours and name come from the community at request time.

## Signing in

There is **one OAuth client**, `dogpark.space`, for every community and every custom domain, so the
PDS trusts one client and each person has one OAuth session.

1. A community's `/login` sends the browser to `dogpark.space/login` with the community's host and a
   value bound to that browser.
2. The sign-in runs on `dogpark.space` and its callback there makes the platform session.
3. The browser returns to the community's host with a single-use code, good for a minute, tied to
   that host and that browser. The community's host swaps it for its own session cookie.

A code for one host is refused at another, and by any browser but the one that started.

A session on a community's own domain carries its domain row, and stops working when that row is no
longer the verified one or misses a recheck.

**Creating an account** happens on our own form at `dogpark.space/signup`, because the PDS's page
only knows hCaptcha. The PDS stays invite-only. The form passes Turnstile, our server checks it and
mints a single-use invite code, and **the browser sends the new account straight to the PDS**
(`com.atproto.server.createAccount`). The password never reaches our app's server. The person then
signs in the ordinary way, with their new name filled in. With no Turnstile keys (a self-hosted
install), the form asks for an invite code instead; sign-up is never open with no check at all.

**The terms** (`/terms`, `/privacy`) are accepted before anyone gets in: with a box on `/signup`, or
at `/terms/accept` for an account made elsewhere. `handOff` and `requireUser` both check
(`src/lib/server/terms.ts`), so no page has to. The version is a date in `operator.ts`; changing it
asks everyone again at their next sign-in, so change it only when the meaning changed. The privacy
notice says what the code does: change what is stored, or who it goes to, and change the notice in
the same commit.

## Layout

```
migrations/             Numbered SQL: 0001-0099 accounts and sign-in, 0100-0199 social, 0200-0299 communities
packages/
  shared/                 Types, limits, the API contract, the OAuth scope, theme tokens
  crypto/                 Chat encryption
  index/                  The two contracts (ServiceIndex, RealtimeClient) and the browser's live transport
  client/                 Client logic with no UI
  api/                    The HTTP API (Hono), the atproto gateway, media, push, the reconciler
  communities/            Communities, hosts, domains, usage and limits
data/                   Which country an address is in, for /signup (scripts/ip-countries.ts makes it)
infra/                  pds/, groups/, postgres/: the other Fly apps. Dockerfile and fly.toml at the root are this app's
lexicons/space/dogpark/ The record types
scripts/                migrate, dev-db, deploy, secrets, lexicons, browser checks; atproto-dev/ is a local network
src/lib/server/         core/ (accounts, sessions), atproto/ (OAuth), social/ (index, hub, compose), db/
src/lib/social/         The community app's screens
src/lib/platform/       The platform site's components
src/routes/             (platform)/ and (social)/, plus the shared endpoints
```

Dependency direction: `shared` <- `crypto`, `index` <- `client`; `shared`, `index`, `communities` <-
`api`; everything <- `src`. No package imports from `src`.

## The social code

- **Two seams, kept exact.** `ServiceIndex` and `RealtimeClient` in `packages/index`. Each has a
  Postgres implementation (`src/lib/server/social/index`, `hub`) and an in-memory one that is the
  executable specification (`packages/api/src/testing/memory-index.ts`,
  `packages/client/src/testing/fake-realtime.ts`). Change behaviour in both or in neither: the
  route suite runs on both (`bun run test`, `bun run test:social-pg`).
- **How a write travels.** Every write is one transaction through `withChanges`
  (`social/db/changes.ts`). After commit the index reads those rows back, then the hub re-runs the
  subscriptions the change affects. A write that skips `withChanges`, or a view that does not name
  what it depends on in `affects()`, leaves someone looking at stale data.
- **Who may read what is decided in SQL, per viewer** (`social/hub/views.ts`, `social/db/access.ts`).
  A new view or column needs a test for each audience (member, non-member, invited, moderator,
  removed), and for a person in another community's app.
- **The API writes to atproto first, the index second.** The reconciler picks up what was missed.
  It notes the index's rows before it reads their source, and writes only where nothing changed
  since; anything added to it follows that rule.
- **The server never sees chat plaintext or a chat key,** and is not trusted with keys: the rules in
  `packages/client/src/chat/engine.ts` (`admit`, `standing`) decide which key a device accepts.
  Anything that changes them gets a test under "what the server cannot do" in `chat.test.ts`.
- **Other people's servers** are called only through the guarded fetch (`packages/api/src/embed/ssrf.ts`,
  `src/lib/server/atproto/safe-fetch.ts`): public addresses, pinned, no redirects, bounded.
- **Another deployment is somebody else's server**, whichever side of a request it is on
  (`packages/api/src/federation`, docs/federation.md, "What each side checks"). The app rebuilds every
  write from what its member sent (`member-write.ts`) and makes it only in a group whose own record names
  that home; the home believes the member's signature and the group host, never the app. The shapes and
  the route list in `packages/shared/src/federation.ts` are spoken by servers we do not deploy: add to
  them, and do not change or remove.
- **One machine.** The index's memory, the hub, push, the reconciler and the OAuth refresh lock all
  assume one process.

## Limits

Every community has the same limits, in `packages/communities/src/limits.ts` and nowhere else.
Members and groups have none. Media storage and upload size do, because they cost the operator
money, and a site admin can change any limit for one community. Code asks `Communities.limits`.

- A limit stops something **new**. It never hides, deletes or locks what people already have, and
  leaving (export, moving a group) is never limited.
- A person can make three communities, and a site admin can allow more: an address is never reused,
  so this is what stops squatting.
- A self-hosted install (`SELF_HOSTED=1`) has no limits.

## Rules for code here

- SQL is Postgres.js tagged templates. Never concatenate a value into SQL.
- A new migration is a new numbered file in its area. The production database exists, so a file that
  is on `main` is never edited.
- Validate at the boundary: anything from a client, a PDS, the group host, Turnstile or a `Host` header.
- Never log tokens, cookies, emails, keys, passphrases, message text or anyone's location.
- Never commit a secret. `.env` and `infra/.secrets.env` are git-ignored.
- Svelte 5 runes only. Run the Svelte MCP autofixer on new components. SvelteKit 3 differs from 2:
  no `svelte.config.js`, `#lib/...` with file extensions, `$app/env` for variables (declared in
  `src/env.ts`), `Handle` from `@sveltejs/kit/hooks`, `PageProps` from `./$types`.
- Explicit `.ts` extensions on relative imports. No `any` without a comment saying why.
- Comments say why, not what. Each file starts with a short comment saying what it is for.
- Text people read is plain and specific, and names the community, not Dog Park, inside a
  community's app. No placeholder screens.
- A form field a page renders on the server and does not control takes `defaultValue` or
  `defaultChecked`, never `value` or `checked`: the first re-render after hydration writes those
  back over what someone typed.
- Every page works at 360px wide, touch targets are at least 44px, form fields are 16px text.
- Do not add a dependency for something a few lines do.
- Tests sit beside the code as `*.test.ts`. Anything that touches the database is tested against a
  real Postgres (`createTestDb()`).
- The whole suite takes about four seconds; keep it there. A test waits for something to happen, never
  for an amount of time to pass, makes the smallest file that shows the point, and passes while the
  machine is busy with three other runs.

## Commands

```sh
bun install
bun run db:up                # local Postgres in Docker, port 54339 (Onion DAO's is 54329)
bun run db:setup             # create, migrate and seed the dev database (--reset to start over)
bun run dev                  # http://localhost:5173 is the platform, http://bonfire.localhost:5173 a community
bun run test                 # unit and database tests, a worker per core; add a path to run some
bun run test:social-pg       # the API's route suite again, on the Postgres index
bun run check                # svelte-check + TypeScript
bun run typecheck:packages   # tsc in each package
bun run --bun build          # production build
```

Two checks run against real account servers and group hosts on this machine (docs/auth.md, "The live
check"): `scripts/atproto-dev/check.ts`, and `federation-check.ts` for two deployments. Run them before a
deploy that touches sign-in, the gateway, the reconciler or federation.

Never deploy, create Fly resources or change DNS unless the owner asked for exactly that.
