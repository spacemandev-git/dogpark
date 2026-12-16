# Signing in with atproto

How Dog Park signs people in, on the platform (`dogpark.space`) and on every community's host;
how a new account is made; what it asks a PDS for and why; how the social space (groups, posts,
chats, events: `packages/api`) runs on that same sign-in; the settings it depends on; and how to
run the whole flow on one machine. `CLAUDE.md` ("Names and hosts", "Signing in") states the rules;
this is how they are built.

There is one sign-in, the platform's. The social API has no sessions, cookies, tokens or login
routes of its own: it is told who is asking by the site (see "The social space" below).

## Hosts, cookies and sessions

`hooks.server.ts` resolves the `Host` header once (`siteOf`, `src/lib/server/site.ts`, over
`Communities.siteFor`) into `event.locals.site`: the platform, a community, or unknown, which is a
plain 404 naming nothing. `www.` and a community's old hosts redirect. Until the real
`createCommunities` is wired in, `src/lib/server/communities.ts` is a stand-in with the same
interface: in development `bonfire` and `meadow`, answering at `<slug>.<platform host>`
(`http://bonfire.localhost:5173`).

- Cookies are host-only `__Host-dp_session`, `__Host-dp_login` and `__Host-dp_handoff` (path `/`,
  `Secure`, `HttpOnly`, `SameSite=Lax`, no `Domain`), so communities, which are siblings under one
  domain, can neither read nor set each other's. Over plain http in development the same cookies
  are `dp_session`, `dp_login`, `dp_handoff` (`core/cookie-rules.ts`).
- A session row records the host it was made for; `getSessionUser(db, token, host)` refuses it at
  any other host. Signing out on one host ends that session only.
- Every non-GET request whose `Origin` is not this host's own origin is refused (403), so a page on
  a sibling community cannot post to this one (`request-guard.ts`). `/xrpc` is exempt.

## The flow

1. **`/login` on a community's host** has nothing to fill in. It sets `dp_handoff`, a random
   token bound to this browser, and sends the browser to the platform's
   `/login?host=<this host>&bind=<sha256 of the token>&returnTo=<path>`. `returnTo` is only ever a
   path on the host it started from (`safeReturnTo`).
2. **`/login` on the platform.** The visitor types a handle or DID. We resolve it to a PDS, find
   its authorization server, and send the browser there. `dp_login`, another random token, is
   stored hashed in the OAuth state with the hand-off target, if any. Someone already signed in on
   the platform whom a community sent here is offered **"Continue to <community>"** instead: one
   POST button, never an automatic redirect, so no other page can sign anyone in behind their
   back. The scope asked for is the scope ladder (below).
3. The person approves on their PDS, which sends them to **`/auth/callback`** on the platform.
   Before any code is exchanged, the callback checks `dp_login` against the state. A callback URL
   opened in another browser (login CSRF) is refused with `error=other-browser`, and its state is
   deleted.
4. The library exchanges the code with `private_key_jwt` + DPoP and checks that the token's issuer
   is the authorization server for the account's PDS, resolved again from the DID.
5. `com.atproto.server.getSession` gives `email` and `emailConfirmed`. `completeSignIn` makes or
   updates the `accounts` row (under an advisory lock on the DID) and makes it a site admin when
   the DID is in `SITE_ADMIN_DIDS`, or the email is in `ADMIN_EMAILS` and confirmed by a trusted
   issuer about an account on that issuer's own PDS; either is audited. Someone who is a site admin
   and is named by neither loses it at that sign-in (`admin.remove` in the audit log). Then the platform session is made.
6. **The hand-off.** If a community sent the person, the callback checks the target again (it may
   have changed while they signed in) and stores a code: single use, good for 60 seconds, bound to
   that host and to the community's browser token (`core/handoff.ts`, only hashes are stored). The
   browser goes to `<community>/auth/handoff?code=…`, which takes the code (`DELETE … RETURNING`),
   checks it is unexpired, for this host, and that this browser's `dp_handoff` hashes to the bound
   value, then makes that host's session and goes to `returnTo`. A code used twice, after a
   minute, at another host or in another browser gets a plain page saying to start again. A
   custom domain works the same way as a subdomain.
7. Otherwise the browser goes to `/auth/verify-email` for a new account whose email is not
   confirmed yet, or to `returnTo`.

A suspended account gets a plain "Account suspended" page and its OAuth session is revoked, and so
does someone on the `/admin/federation` block lists ("Account blocked"), by DID or by their PDS's host. A
suspension takes effect at once: every session and hand-off code is deleted, and a session read
for a suspended account deletes the rest.

With the social space on, the callback also records what the sign-in was granted for it
(`recordSocialGrant`) and forgets the cached social access.

- **`POST /logout`** ends this host's session. If it was the person's last session anywhere, it
  also revokes the OAuth session at the PDS and deletes our copy. It tells the sign-out hook.
- **`POST /logout/everywhere`** ("Sign out everywhere" on `/account`) ends every session on every
  host, revokes the OAuth session and deletes our copy whatever the PDS says. A site admin's "Sign
  out everywhere" and a suspension do the same (`admin/actions.ts`), audited in the same
  transaction.

Both answer a form with a 303 to `/`, and `Accept: application/json` with `{ "ok": true }`.

OAuth state and sessions live in `oauth_states` and `oauth_sessions`, sealed with AES-256-GCM under
a key derived by HKDF from `APP_SECRET`, each row bound to its own key (`seal.ts`). Token refreshes
are serialised across machines with a Postgres advisory lock.

## Making an account (`/signup`)

The PDS stays invite-only, and its own sign-up page only knows hCaptcha, so accounts are made on
our form, on the platform host only. A community's "Create account" goes to the platform's
`/signup` with the same `host`/`bind` hand-off as `/login`, and the person ends up back there.

1. The form asks for a name (shown as `name.pack.dogpark.space`), an email, a password and, with
   Turnstile keys set, shows the Turnstile widget (action `signup`), loaded on this page only.
2. The page posts `{ name, token }` to **`/signup/code`** (`signup/code.ts`). A body with any key
   that looks like a password is refused, as is anything but those two strings. Ten tries per
   address per ten minutes (an IPv6 /64 is one address). The name is checked (3 to 18 letters, digits, hyphens) and looked up
   on our PDS before the token is spent; then siteverify is asked, with a 10 s timeout, failing
   closed: `success === true`, action `signup`, hostname the platform's. Only then is one
   single-use invite code minted through the PDS admin API and returned: at most 20 a day for one
   address and `SIGNUPS_PER_DAY` (100) in all, because people can be paid to pass Turnstile. The
   counts are in memory and start again with the process.
3. The browser calls `com.atproto.server.createAccount` on our PDS itself. The password goes to the
   PDS only: its input has no `name`, and the form never submits to this site. The session tokens
   the PDS returns are dropped unread. If the PDS refuses (name taken, email in use, weak password),
   the reason shows by its field and the same unused code is tried again, with no new Turnstile
   check. The widget is reset whenever a new token is needed.
4. "Sign in with your new password" is the ordinary sign-in with the new handle; the OAuth client
   sends it as `login_hint`. `prompt=create` is not used anywhere.

### From another country

`SIGNUP_COUNTRIES` names the countries the form is open to; dogpark.space has the US and its
territories. The server looks the address up in `data/ip-countries.bin.gz` (DB-IP's free list, packed
by `scripts/ip-countries.ts`; `signup/country.ts` reads it), so it is sent to nobody. From any other
country, or when the list does not know, `/signup` shows a form to ask with instead, and
`/signup/code` refuses (`needs-approval`): no account exists until somebody says yes.

1. The person gives a name, an email and a note on who they are, past Turnstile. At most 10 requests
   a day from one address and 50 for one community. They get a link of their own,
   `<platform>/signup?request=<token>`, which shows the answer. It is always on the platform's host,
   never a community's own domain.
2. **The site admins** answer at `/admin/requests`, which shows which community each came from;
   support@oniondao.dev is told at most once an hour. **The admins of the community they came from**
   answer too, at `/manage/<slug>` after a notification in its app, but only once a site admin has
   allowed that community to (`/admin/communities/<id>`, "Requests for an account", audited as
   `community.approvals`). It is off for every community until then, and its requests follow the
   switch. They see the name, the country and the note, and never the email. A suspended
   community's admins cannot answer.
3. A yes mints the single-use code there and then and mails the person their link (`RESEND_API_KEY`).
   Approvals have their own budget, apart from `SIGNUPS_PER_DAY`: 5 a day by one community's admins
   and 50 a day in all (`APPROVALS_PER_COMMUNITY_PER_DAY`, `APPROVALS_PER_DAY` in
   `packages/communities/src/limits.ts`), counted from the answered requests. The link then shows the ordinary form with the code in
   place of Turnstile. The code is listed at `/admin/invites`, with who said yes and the account it
   became, and the answer is in the audit log.
4. The email is deleted with the answer, the rest 30 days later (`signup_requests`).

What it does not do: a VPN with an exit in the US passes; someone from the US on a foreign network has
to ask; and it is about accounts made here, so a person with an account on another server (Bluesky's)
signs in from anywhere, and the community's own join policy decides about them.

Bring the list up to date a few times a year: `bun scripts/ip-countries.ts`, then commit the file. The
deploy script says when it is six months old. DB-IP's license asks for the link on `/signup`.

### Without Turnstile

With no Turnstile keys (a self-hosted install), or with `SIGNUP_INVITE_ONLY=1`, the form asks for an
invite code instead, made by a site admin at `/admin/invites`. That switch is for when spam gets
through: set it in `fly.toml` and deploy the web step. Turnstile keys without `PDS_ADMIN_PASSWORD` close sign-up and log
why. Sign-up is never open with neither. Cloudflare's test keys (`1x000…AA`) answer
`hostname: "example.com"` and no `action`; those two checks are relaxed for exactly the test
secrets, and `src/env.ts` refuses to start a production server that has a test key.

The CSP allows `https://challenges.cloudflare.com` for scripts and frames and our PDS's origin for
`connect-src`. SvelteKit's CSP is one for the whole site, so these apply on every page.

## Scopes, and why

| Who | Scope | Why |
| --- | --- | --- |
| Any PDS | `atproto account:email` | `getSession` only returns `email`/`emailConfirmed` when the session may read the account's email. Without it every PDS strips them, and no email could make anyone a site admin. |
| Our own PDS | `atproto account:email?action=manage` | `manage` includes `read`, and also allows `requestEmailConfirmation` / `confirmEmail`, which the verify-email page needs. |

With the social space off the client metadata declares exactly
`atproto account:email account:email?action=manage transition:email`. With it on, it declares
that plus the social scope (`SCOPE_DECLARED_SOCIAL`).

### The social scope

Written once, in `packages/shared/src/oauth-scope.ts` (`SOCIAL_SCOPES`, `SOCIAL_SCOPE`),
and imported by the site's metadata and sign-in:

```
include:space.dogpark.authFull
include:org.atgrp.authParticipate
rpc:org.atgrp.internal.createGroup?aud=*
rpc:org.atgrp.internal.redeemAdmission?aud=*
rpc:org.atgrp.internal.deleteGroup?aud=*
rpc:org.atgrp.internal.getGroup?aud=*
rpc:org.atgrp.internal.getGroupAuth?aud=*
rpc:org.atgrp.internal.listInvites?aud=*
rpc:org.atgrp.listJoinRequests?aud=*
rpc:org.atgrp.denyJoinRequest?aud=*
rpc:org.atgrp.mod.querySubjects?aud=*
rpc:org.atgrp.mod.updateSubject?aud=*
```

`space.dogpark.authFull` is Dog Park's permission set (posts, comments, messages, the profile
record); `org.atgrp.authParticipate` the group host's (joining, leaving, the inbox, reports). A
permission set may only name methods under its own NSID, so the group host's admin methods are
listed one by one. The PDS expands a permission set into the `repo:`/`space:`/`rpc:` scopes it
names, so the granted scope rarely contains `include:` itself; `grantsSocial(granted)` reads it
either way, and needs every admin method for any audience.

`redeemAdmission` is how a member becomes a founder on our closed group host on the site's word
(see "Vouching for members" below). Adding it changed the scope: a grant from before it does not
pass `grantsSocial`, so everyone who signed in with the social space on before it was added is
`consent` until they sign in once more. Nobody is signed out. Any later change to the social
scope has the same effect.

### The scope ladder

`scopeLadder` in `metadata.ts`; `startSignIn` tries each rung only after the one above it was
answered `invalid_scope` (any other error stops at once and is `pds-unreachable`). One
`invalid_scope` is not a refusal by the server: `Scope "…" is not declared in the client
metadata` means the PDS holds a copy of our metadata from before the social space was switched
on, or before the social scope last changed (the reference PDS caches it for ten minutes). The
rungs below are then asked with no `social` mark, so the callback records nothing and the
member stays `consent` rather than being wrongly recorded as `unsupported`
(`isUndeclaredScope`, logged as "holds old client metadata"):

| | Another PDS | Our PDS (and "Create an account") |
| --- | --- | --- |
| Social off | `atproto account:email`, then `atproto transition:email` | `atproto account:email?action=manage` |
| Social on, rung 1 | `atproto account:email` + social scope (state: `social: requested`) | `atproto account:email?action=manage` + social scope (`requested`) |
| Social on, rung 2 | `atproto account:email` (`refused`) | `atproto account:email?action=manage` (`refused`) |
| Social on, rung 3 | `atproto transition:email` (`refused`) | none |

With the social space off, the requests and the OAuth state are byte for byte what they were
before it existed (the state has no `social` key). The callback, with it on:

- `requested` and `grantsSocial(granted scope)`: any refusal on record for the DID is deleted;
- `requested` but not granted, or `refused`: the DID goes into `oauth_scope_refusals`
  (migration `0011`).

Checked against the PDS image we run (`ghcr.io/bluesky-social/pds:0.4.600`: pds 0.6.0,
oauth-provider 0.28.0, oauth-scopes 0.6.0):

- `getSession` removes `email`, `emailConfirmed` and `emailAuthFactor` unless
  `permissions.allowsAccount({ attr: 'email', action: 'read' })`.
- `transition:email` also passes that test. We use the granular scope instead, because it is the
  narrower one and `transition:*` is meant to go away. One exception: when a sign-in server other
  than ours refuses the granular scope with `invalid_scope` (a PDS from before permission scopes),
  `startSignIn` asks again once with `atproto transition:email` (`SCOPE_SIGN_IN_FALLBACK`), which
  is why that scope is declared in the client metadata.
- `requestEmailConfirmation` and `confirmEmail` call `assertAccount({ attr: 'email', action: 'manage' })`.
- An account made through the OAuth sign-up page starts with its email **unconfirmed**, and the PDS
  sends no confirmation email on its own. That is why `/auth/verify-email` exists.

Whether bsky.social accepts `account:email` on its entryway can only be checked against
bsky.social itself. If a PDS rejects the scope when the request is pushed, the person sees the
"could not reach the server" message on `/login`, and the server log has the PDS's error. If it is
refused later, on the PDS's own screen, they come back with `error=failed`.

## The social space

Mounted by `src/lib/server/social/` (`mount.ts`, `runtime.ts`) when `SOCIAL_ENABLED` is on. The
API is a Hono app called in process as `app.fetch(request, { identity })`.

### Who is asking

`requestIdentity(user: SessionUser | null): Promise<RequestIdentity | null>`
(`src/lib/server/social/identity/index.ts`) turns `event.locals.user` into

```ts
interface RequestIdentity {
  did: string;
  handle: string;               // 'handle.invalid' when the member's handle no longer resolves
  sessionId: string;            // the site's `sessions.id` (not the cookie), one per browser
  access: 'granted' | 'consent' | 'unsupported';
}
```

`access` (`identity/access.ts`) comes from the scope of the member's **stored** OAuth session
(read without refreshing it):

- `granted`: it carries the social scope;
- `unsupported`: it does not, and the DID is in `oauth_scope_refusals`;
- `consent`: it does not for any other reason: they signed in before the social scope was asked
  for, or their OAuth session is gone.

The answer is cached per DID for 60 s and forgotten at every sign-in (the callback) and sign-out
(the sign-out hook), so it changes at once on this machine. With `DEV_AUTH=1` everyone is
`granted`: dev sign-in has no OAuth session and the gateway is the in-memory one.

A `consent` member is sent to `/login?returnTo=<where they were>`. Signing in again starts at rung
1, so the new grant carries the social scope; the library stores the new OAuth session over the
old one, the callback records the grant, and the member is `granted` on their next request.

### The API's auth layer

`packages/api/src/auth/middleware.ts` reads `c.env.identity`:

- none: `401 AuthRequired`;
- `consent`: `403 SocialConsentNeeded`;
- `unsupported`: `403 SocialUnsupported`;
- `granted`: the viewer. The first request makes the member's social rows, calls the gateway's
  `welcome` (which creates their group inbox in the background with the live gateway; a failure
  is logged and tried again on a later request, and never touches the sign-in), and writes are
  rate limited per DID.

`optionalViewer` treats anyone not `granted` as a visitor. There is no CORS and no Origin check in
the API: `hooks.server.ts` (`request-guard.ts`) refuses every non-GET/HEAD/OPTIONS request whose
`Origin` is not the site's, for every content type, when it carries a session cookie and, under
`/api`, always.

A PDS that does not implement spaces answers `MethodNotImplemented` / `XRPCNotSupported` / 501;
the gateway turns that into `403 SpacesUnsupported` with a message saying so. A PDS answering
`ExpiredToken` / `InvalidToken` / `AuthMissing` / `AuthenticationRequired` is `403
SocialConsentNeeded`.

### Acting at the member's PDS

The gateway never holds a token. The package defines `PersonSessions`
(`packages/api/src/atproto/people.ts`):

```ts
interface PersonSession { readonly did: `did:${string}:${string}`; fetchHandler(path: string, init: RequestInit): Promise<Response> }
interface PersonSessions { restore(did: string): Promise<PersonSession | null> }
```

The site implements it with `createPersonSessions(sql)` (`identity/sessions.ts`) on
`restoreSession` and the OAuth session's `fetchHandler`. A session that is gone is `null` (the API
answers `SocialConsentNeeded`); one still stored but not refreshable right now is
`502 UpstreamFailure`.

It restores through a second OAuth client, `getSocialOAuth()`, over the same `oauth_sessions` and
the same per-account refresh lock as sign-in's, so neither can refresh behind the other's back.
The two differ only in their fetch budget:

| Client | Per call to a host outside our configuration |
| --- | --- |
| `getOAuth()` (sign-in, recheck, verify-email) | 10 s, 1 MB (`safe-fetch` defaults, unchanged) |
| `getSocialOAuth()` (the social space acting as a member) | 30 s, 8 MB (`SOCIAL_FETCH_BUDGET`) |

Both go through `safe-fetch`'s SSRF guard. Space reads do not use member sessions at all: they use
the service account and the API's own guarded fetch: 10 s and 256 KB for a DID document or handle,
30 s and 8 MB for another group host, 30 s and 16 MB for one member's repo in a space. The service account
is unchanged.

### The account is the profile

The social `user` row for a person is a copy of their `accounts` row (`identity/profile.ts`):
handle, `name` as the display name, `bio`, and the avatar as `/avatars/<accountId>?v=<version>`.
It is made to match when a `granted` person's identity is resolved, at most once a minute, and
written only when something differs. Names, bios and pictures are edited on the platform's
`/account`, which says plainly that they are public.

**What goes to the person's public repository.** A `space.dogpark.profile` record (name and bio)
is written for every account that is not suspended (`PeopleDirectory.listed`); a suspended
account's is deleted the next time it would be written. Nothing is written to a PDS as a side
effect of a GET that another site could have caused.

Avatars (`/avatars/<id>`) are public, except a suspended account's, which is a 404.

People search finds every account but a suspended one (`PeopleDirectory.findable`,
`identity/directory.ts`): the suspended DIDs, read again every minute and at once after a
suspension; until the first read nobody is findable. In a community's app it looks among the
community's members, and only for someone who may read its home group: a private community's
members are found by its members alone (`routes/me.ts`).

### Signing out reaches the social space

`onSignedOut(listener)` (`identity/signed-out.ts`) runs `listener({ did, sessionId })` after
`/logout` (`sessionId` of that browser, or null when it was their last session),
`/logout/everywhere`, a site admin's sign-out everywhere and a suspension (null: every session). The social
runtime registers one listener (`ComposedSocial.signedOut`, `social/compose.ts`): it closes the
member's realtime streams (that session's, or all of them), and when every session ended it also
deletes every push device of the member, so a lost phone or a suspended account stops receiving
notifications. A listener that throws is logged and skipped.

One browser signing out while others stay signed in is handled in that browser: the sign-out
form (`components/site/sign-out.ts`, and the social app's Settings) first asks the server to
forget this browser's push device and ends the browser's own push subscription, then submits.
It still signs out if that step fails or JavaScript is off, and the push service drops a device
whose endpoint answers 404 or 410 at the next send. Push devices are not yet tied to a session
in the database; until they are, this browser-side step is what keeps a signed-out browser quiet.

A suspension and "sign out everywhere" also revoke the member's OAuth session at their PDS and delete it
here (`atproto/end.ts`), after their transaction has committed: nothing is left that could act for
them, in the social space included. The delete takes the same advisory lock the OAuth library
holds while it refreshes a token, so a refresh in flight cannot write the session back.

### Vouching for members (founders on the closed group host)

Our group host runs with `INVITE_REQUIRED=true` and `FOUNDER_ISSUERS=<the site's DID>`: only a
founder may start a group, and the site may make its members founders. The site's DID is
`did:web:<host of PUBLIC_URL>` (`siteDidFor`), and `/.well-known/did.json`
(`src/routes/.well-known/did.json/+server.ts`) serves its document: one `#atproto` Multikey, the
public half of `SITE_DID_PRIVATE_JWK` (P-256). It is served only with the social space on and the
key set (else 404), as `public, max-age=300` with `Access-Control-Allow-Origin: *`, and the
service worker leaves `/.well-known` alone. infra/groups/README.md has the host's side.

When `createGroup` at the host answers `NotAllowed` (not a founder), the live gateway
(`packages/api/src/atproto/live/index.ts`, `asFounder`) signs an admission
(`atproto/admission.ts`): an ES256 JWT with a low-S signature, `iss` the site's DID, `aud`
`GROUP_HOST_DID`, `sub` the signed-in member (only ever them: the gateway checks the session is
theirs), `lxm` `org.atgrp.internal.redeemAdmission`, ten minutes, a random `jti`. It sends it
through the member's own PDS to the host (`atproto-proxy: <host>#atgrp`), which is why the scope
names that method, logs "member admitted as a founder" (the DID and the issuer, never the token
or the key), and tries `createGroup` once more. A founder stays one, so this happens once per
member. A refused admission is `403 Forbidden` with a message asking them to tell us. Without the
key the gateway does not vouch, and a member who is not a founder cannot start a group.

### The client (`packages/client`)

Cookie only. `Session`:

- `init()` asks `GET /api/me`. Its state is `unknown`, `signedOut`, `signedIn`, or
  `{ status: 'blocked', reason: 'consent' | 'unsupported', message }` when the API answers one of
  the two 403s (to `/api/me` or later; realtime is closed then).
- `signInUrl(returnTo)` is `/login?returnTo=…`; the app navigates there.
- `signOut()` posts the site's `/logout`; `signOutEverywhere()` its `/logout/everywhere`, and
  throws if that failed.
- A 401 from any call still means signed out.

## Confirming an email on our PDS

`/auth/verify-email` (platform only) sends nothing itself; the app has no mailer.

- **"Email me a code"** calls `requestEmailConfirmation` on the person's own PDS session. The PDS
  then mails a code like `ABCDE-FGHIJ`.
- **Confirm** calls `confirmEmail` with that code and reads the account again.
- If the session lacks `manage` (granted before the scope existed), the page links to the PDS's own
  account page and offers "Check again" (`/account?/recheck`).
- Accounts on other PDSes are told to confirm their email there.

## Settings the app needs

All are declared in `src/env.ts`. Sign-in reads one more, `SOCIAL_ENABLED` (through
`socialEnabled` in `config.ts`): whether the metadata declares, and sign-in asks for, the social
scope.

| Variable | Production | Notes |
| --- | --- | --- |
| `PUBLIC_URL` | `https://dogpark.space` | The platform. Its host is the platform host; communities are `<slug>.<that host>`. The client_id is `${PUBLIC_URL}/oauth/client-metadata.json`; the redirect is `${PUBLIC_URL}/auth/callback`. |
| `APP_SECRET` | 32+ random bytes | Seals OAuth rows. Changing it makes every stored OAuth session unreadable. |
| `OAUTH_PRIVATE_JWK` | from `bun run secrets:generate` | Required when `PUBLIC_URL` is https. See rotation below. |
| `PDS_URL` | `https://pds.dogpark.space` | Where `/signup` makes accounts; the PDS whose sessions get `manage`. |
| `PDS_HANDLE_DOMAIN` | `.pack.dogpark.space` | New handles are `name.pack.dogpark.space`. |
| `PDS_ADMIN_PASSWORD` | the PDS's | Mints invite codes for `/signup` and `/admin/invites`. Secret. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare's | `/signup`'s bot check. Empty: an invite code is asked for. Test keys refused in production. |
| `SIGNUP_INVITE_ONLY` | `0` | `1`: `/signup` takes only codes from `/admin/invites`. |
| `SIGNUPS_PER_DAY` | `100` | New accounts a day, everyone together. |
| `SIGNUP_COUNTRIES` | `US,PR,GU,VI,AS,MP` | Open sign-up is for these. Elsewhere a person asks and admins decide. Empty: every country. |
| `RESEND_API_KEY`, `MAIL_FROM` | Resend's, `Dog Park <noreply@dogpark.space>` | Mail about approved requests. No key: none is sent. |
| `ADMIN_EMAILS`, `SITE_ADMIN_DIDS` | | Who becomes a site admin on sign-in (email only if a trusted issuer confirmed it). |
| `TRUSTED_EMAIL_ISSUERS` | empty | Empty means `PDS_URL` + `https://bsky.social`. Compared with the token's `iss`, as origins. An issuer is believed only about accounts on its own origin, or for `https://bsky.social` on `https://*.host.bsky.network`: any PDS can name any issuer. |
| `PLC_URL` | `https://plc.directory` | Resolves `did:plc`. |
| `SITE_DID_PRIVATE_JWK` | from infra/groups/README.md | The site's DID key, read only with the social space on. Never logged. |

Public endpoints, platform only unless said: `/oauth/client-metadata.json` and `/oauth/jwks.json`
(both 404 in loopback mode), `/auth/callback`, `/auth/verify-email`, `/signup`, `/signup/code`,
`/.well-known/did.json`. On every host: `/login`, `/logout`, `/logout/everywhere`, `/healthz`,
`/avatars/<id>`, `/dev/login` with `DEV_AUTH=1`. Community hosts only: `/auth/handoff`, and
`/.well-known/atproto-did`, which answers the community's home group's DID.

Turning `SOCIAL_ENABLED` on changes the published metadata. People who signed in before are
`consent` until they sign in again; nobody is signed out.

### Settings on our PDS that the flow depends on

These are in `infra/pds/fly.toml`:

- `PDS_EMAIL_SMTP_URL` and `PDS_EMAIL_FROM_ADDRESS`: without them no confirmation code is sent.
- `PDS_OAUTH_TRUSTED_CLIENTS=https://dogpark.space/oauth/client-metadata.json`: the consent screen
  treats us as first-party. It has to match `PUBLIC_URL`.
- `PDS_SERVICE_HANDLE_DOMAINS=.pack.dogpark.space`, matching `PDS_HANDLE_DOMAIN`.
- `PDS_INVITE_REQUIRED=true`: every account needs a code, which `/signup` mints after Turnstile.
- CORS: the reference PDS answers it for `createAccount`, which `/signup` calls from the browser.
- `PDS_HOSTNAME=pds.dogpark.space`: the issuer, which must equal `PDS_URL`'s origin to be trusted
  by default.

## Rotating the client key

`OAUTH_PRIVATE_JWK` holds either one private JWK with a `kid`, or `{"keys":[…]}`. The first key
signs new client assertions; every key is published in `jwks.json`. An existing OAuth session
remembers the `kid` it was made with and keeps using that key on refresh.

1. Generate a new key (`bun run secrets:generate` prints one), and set
   `OAUTH_PRIVATE_JWK={"keys":[<new>,<old>]}`. Deploy.
2. New sign-ins now use the new key. A session made with the old key keeps using it on every
   refresh, and never moves to the new one.
3. Remove the old key and deploy. Anyone whose OAuth session still used it has to sign in again
   at their next PDS call (recheck, verify-email), but their app session is not affected. On the
   reference PDS, an unused confidential-client refresh token lasts 3 months and a session lasts
   up to 2 years, so waiting longer than about 3 months only spares people who are still active.

To revoke a leaked key at once, remove it straight away: sessions that used it will fail to
refresh, and those people sign in again.

## Local development

There are two ways to run it.

### Loopback client (quick, no network needed)

With `PUBLIC_URL=http://localhost:5173` and no `OAUTH_PRIVATE_JWK`, the app is an atproto
"loopback" client: no metadata endpoint and no key. The spec requires the redirect to go to
`127.0.0.1`, so `/login` first moves the browser there, and Vite has to listen on it:

```sh
bun run dev
```

`/dev/login` works on any host with `DEV_AUTH=1` and never touches a PDS: on a community's host it
goes through the platform and the hand-off like a real sign-in, so
`http://bonfire.localhost:5173/login` is the way to try a community. `bun run db:setup` seeds
invented accounts and the `bonfire` and `meadow` communities.

### The local atproto network (the real confidential flow)

`scripts/atproto-dev/` runs a PLC directory, a PDS, a mailbox, and an https front for the app, all
on this machine. It has its own `package.json` (`@atproto/dev-env`) and runs under Node.

```sh
cd scripts/atproto-dev && npm install          # once
DOGPARK_APP_PORT=5173 ./start.sh               # PLC :2582, PDS :2583, mailbox :2584, front :2443
DATABASE_URL=… DEV_AUTH=1 ./app-dev.sh          # the app on :5173 with .data/app.env loaded
./stop.sh
```

- The app is reached at **`https://app.dogpark.internal:2443`**, which proxies to the dev server.
  The PDS refuses client IDs under `.test`/`.local`/`.localhost`, so the name ends in `.internal`.
- To use it in your own browser, add `127.0.0.1 app.dogpark.internal` to `/etc/hosts` (or start
  Chrome with `--host-resolver-rules="MAP app.dogpark.internal 127.0.0.1"`), and accept the
  self-signed certificate (`.data/fronts-cert.pem`).
- `start.sh` writes `.data/app.env`:
  - `PUBLIC_URL`, `PDS_URL`, `PLC_URL`, `PDS_HANDLE_DOMAIN=.pack.test`, `PDS_ADMIN_PASSWORD`;
  - `TRUSTED_EMAIL_ISSUERS=http://localhost:2583`;
  - a freshly generated `OAUTH_PRIVATE_JWK`;
  - the Vite allowed host.
- Codes the PDS would email can be read at `http://127.0.0.1:2584/mail?to=<email>`.

### The live check

`scripts/atproto-dev/check.ts` runs the whole product against that network, with nothing mocked:
people sign up and sign in through the site's pages in Chrome and the PDS's own screens, start
communities, and use them. Results are read back from the API, the database, the PDS and the group
host. It starts, kills and restarts the app itself, so nothing may be listening on the app port, and
it wants a database of its own:

```sh
DOGPARK_APP_PORT=5183 ./scripts/atproto-dev/start.sh
bun scripts/dev-db.ts dogpark_live --no-seed
DATABASE_URL=postgres://…/dogpark_live bun scripts/atproto-dev/check.ts
./scripts/atproto-dev/stop.sh
```

About 170 checks in two and a half minutes, then an eleven-minute wait for a registration at the
group host to lapse; `CHECK_SKIP_EXPIRY=1` leaves that last part out. The script's header lists the
parts and how to run some of them. Run it before a deploy that touches sign-in, the gateway or the
reconciler, and after moving the PDS or the group host to a new version.

Not covered: a PDS without spaces (`SpacesUnsupported`), a token refresh during a call, and push.

`scripts/atproto-dev/federation-check.ts` runs two whole deployments on this machine, each with its
own PDS and group host, and has a person of each add, join and use the other's groups
(docs/federation.md). It starts both apps itself, and wants a database for each:

```sh
./scripts/atproto-dev/start.sh && ATPROTO_DEV_NET=2 ./scripts/atproto-dev/start.sh
bun scripts/dev-db.ts dogpark_one --no-seed && bun scripts/dev-db.ts dogpark_two --no-seed
DATABASE_URL_1=postgres://…/dogpark_one DATABASE_URL_2=postgres://…/dogpark_two bun scripts/atproto-dev/federation-check.ts
ATPROTO_DEV_NET=2 ./scripts/atproto-dev/stop.sh && ./scripts/atproto-dev/stop.sh
```

`--second ../oniondao-webapp` runs that site as the second one. Run it before a deploy that touches
`packages/api/src/federation`, the gateway or the reconciler.

Unit tests: `bun run test src/lib/server`.

## Fetching other servers

Everything the OAuth library fetches (DID documents, handles, PDS and authorization-server
metadata, and a member's PDS when the social space acts for them) goes through `safe-fetch.ts`:

- a 10-second timeout and a 1 MB cap on the body for sign-in (30 s and 8 MB for the social
  space's client, `SOCIAL_FETCH_BUDGET`);
- no redirects;
- default ports only;
- a host is refused unless every address it resolves to is public, and under Bun the connection is
  pinned to the address that was checked.

`PDS_URL` and `PLC_URL` are the only hosts exempt from those checks. Handles and DIDs are checked
for syntax before anything is resolved.
