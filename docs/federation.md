# Groups across deployments

Anyone can run this software on their own server ([self-hosting.md](self-hosting.md)). A person who
uses one deployment's app can add groups and communities of any other to it, and read, join, post
and follow them there. This page says how to connect a deployment, then specifies the protocol, for
anyone who wants to check it or speak it from other software.

Two words are used throughout. A group's **home** is the deployment that hosts it. The **app** is
the deployment a member uses. `dogpark.space` and `oniondao.dev` are each both.

- [Connect your deployment](#connect-your-deployment)
- [How it works](#how-it-works)
- [The protocol](#the-protocol)
- [What each side checks](#what-each-side-checks)
- [What is left out](#what-is-left-out)

## Connect your deployment

There is nothing to register and nobody to ask. Two settings, in the app's environment:

| Setting | What it does | Default |
| --- | --- | --- |
| `FEDERATION` | `0` turns all of this off, both ways | on |
| `FEDERATION_PEERS` | Hosts whose communities your members can browse, separated by commas, such as `dogpark.space,oniondao.dev` | none |

A peer is only a listing. Your members can add a group of any deployment by its address, and members
of any deployment can add yours.

**To be found,** a community must be listed (its setting "Listed in the directory") and a group must
be listed or public. To be browsable in Dog Park's own list, open an issue on
[the repository](https://github.com/spacemandev-git/dogpark/issues) with your host.

**Check it** from any machine:

```sh
# Your deployment answers for itself, and names its DID.
curl https://example.org/xrpc/space.dogpark.federation.describe
# Its DID document is there.
curl https://example.org/.well-known/did.json
# The communities it lists.
curl https://example.org/xrpc/space.dogpark.federation.listCommunities
# One community and its groups.
curl 'https://example.org/xrpc/space.dogpark.federation.getCommunity?community=bonfire.example.org'
```

Then sign in to another deployment's app, open **Groups**, choose **Add a group from another
community**, and enter your community's address.

If it does not work:

| What you see | Why |
| --- | --- |
| "We could not reach …" | The host does not answer over https on port 443, or answers with a redirect. The protocol follows none. |
| A group is refused as "not at home" there | It was started before its deployment ran this version, so it has no `space.dogpark.home` record. One of its admins opens the group's settings and saves once. |
| `SocialConsentNeeded` on the way in | The member signed in before their app asked for the permission. They sign in once more. |

**Keep people out.** A site admin can block one person, or everyone whose account lives on one
account server, at `/admin/federation`. A blocked person, or anyone on a blocked server, cannot sign in
to this site either, unless their DID is in `SITE_ADMIN_DIDS`. Each block and unblock is in the audit
log. What they write is kept out of the index too, even when they join a group at the group host
and write from their own server: at each space's next read (a group's daily full read at the latest)
new posts, comments and channel messages of theirs are left out, and those already there are hidden.
A local account a site admin suspended is treated the same. Unblocking shows them again at the next
read, except what a group's moderators hid themselves. A group's own bans work on members from
anywhere, since the group host holds them.

**When a member's server fails.** Each member's records in a space are read from their own server,
separately: one that fails, is slow (30 s) or sends too much (16 MB, or more than 20,000 records in
one space) is left unread that time. What the index holds of theirs stays as it is (never taken for
deleted, nor them for gone), the rest of the group is brought up to date, and the space is read again
at the next sweep. Only the group's own repo failing stops the read of a space.

**Keep spam out of your own server too.** Run your account server by invite code, never with open
sign-up ([self-hosting.md](self-hosting.md#keep-sign-up-closed)). Other deployments can block every
account on a server that lets spam through, yours included.

## How it works

Nothing is copied. A group's posts, members and files stay at its home, and the home decides who
reads them, the same way it does for its own members.

```
 member's browser ──> member's app ──> group's home        reading, files, live updates, votes, RSVPs
                           │
                           └─────────> member's account server ──> group host     posts, joining, leaving
```

1. The browser talks only to its own app, which passes requests on to the home. The home sees the
   app's address and the member's DID, not the member's device.
2. The member's account server vouches for them to the home, with a signed token for that home alone.
   The home gives back a session of fifteen minutes.
3. In that session the home runs its ordinary API for them, held to a list of routes.
4. Records are atproto's: a post is written by its author, through their own account server, into the
   group's space. Only the member's app can do that. So when a request leads to a write, the home
   answers "this needs writing", the app checks it is what the member asked for, writes it, and tells
   the home, which finishes the request.

## The protocol

Version 1. JSON over HTTPS on port 443. Names, types and the route list are in
[`packages/shared/src/federation.ts`](../packages/shared/src/federation.ts), which is the reference
where this page is unclear.

### Names

A deployment is `did:web:<host>`, with a document at `https://<host>/.well-known/did.json`. All calls
go to that host, never to a community's. Errors are `{ "error": "<Code>", "message": "<for people>" }`
with a 4xx or 5xx status.

### Discovery

Anyone may ask these, without signing in. They are XRPC queries, under `/xrpc/`.

| Method | Parameters | Answers |
| --- | --- | --- |
| `space.dogpark.federation.describe` | none | `FederationService`: `version`, `service` (the DID), `name`, `terms`, and `community`, the address of the community the asked host belongs to |
| `space.dogpark.federation.listCommunities` | `cursor`, `limit` (100 at most) | `communities`, `cursor` |
| `space.dogpark.federation.getCommunity` | `community`, its address | `community`, `groups` (its listed ones, the home group first) |
| `space.dogpark.federation.getGroup` | `group`, a DID or a handle | `group` |

`describe` answers on every host of a deployment, a community's included, so an address a person
typed is enough: ask it, take `service`, and ask that host again. Only its answer counts.

`getGroup` answers for a group its home does not list only with what a link to it shows: its name,
picture and how people join. `NotFound` is also the answer for a hidden group.

### Session

The app asks the member's account server for a token:

```
GET com.atproto.server.getServiceAuth
    ?aud=<the home's DID>&lxm=space.dogpark.federation.createSession&exp=<60 seconds from now>
```

and posts it to the home:

```
POST /xrpc/space.dogpark.federation.createSession
Authorization: Bearer <token>

{ "version": 1, "app": "did:web:dogpark.space", "client": "<random, kept for one sign-in>",
  "displayName": "Ana", "avatarUrl": "https://…", "terms": "2026-12-15" }

200 { "token": "…", "expiresAt": "2027-01-01T12:15:00Z", "did": "did:plc:…", "handle": "ana.example.org" }
```

The member's sign-in must allow that call: `rpc:space.dogpark.federation.createSession?aud=*`, which
is in the permission set `space.dogpark.authFull`.

- `terms` is the version from `describe` that the person agreed to, or null when the home has none.
  With any other version the answer is 403 `TermsRequired`.
- `client` is the same for each token of one sign-in, so live streams survive a new token.
- `FederationOff`, `Blocked` and `VersionUnsupported` are the other refusals.
- A home takes 120 discovery and sign-in requests a minute from one address (an IPv6 /64 is one), and
  at most 30 people it has never seen in a minute from everywhere together. Past either, 429
  `RateLimited`: try again in a minute.
- `deleteSession`, with the session token, ends it.

### A member's requests

With `Authorization: Bearer <session token>`, under `/federation` on the home:

```
GET /federation/api/groups/did:plc:…
```

is the home's own `GET /api/groups/did:plc:…`, as that member. The routes are `FEDERATED_ROUTES`,
and the shapes are the app's own API, in
[`packages/shared/src/api.ts`](../packages/shared/src/api.ts). Anything else is 404. A 401 means the
session ended: make a new one and try once more.

Send `Origin: https://<home host>` too. It is needed on a request with a form or no body, such as an
upload: a home's web server refuses one of those without it, as it would a form another site sent.

**Live updates** are the same Server-Sent Events the home's own app uses, at
`/federation/api/realtime/*`, for the views in `FEDERATED_VIEWS`. A stream ends when its sign-in has no
session left, so renew while the member is there and reconnect when it drops. Open it with GET: HEAD
is 405. A home holds at most 250 streams of members of other deployments, 100 through one app and
100 from one app server's address, apart from its own members'; past that, 429 with `Retry-After`.
Every stream, its own members' too, is closed after an hour, and reconnects.

**Files** go to `POST /federation/api/media` and come from `/federation/media/<id>`. They go to one of
the home's groups (`scopeKind` `group`); a home refuses `profile`, since a member's profile is kept by
their own app. The form has `scopeKind`, `scopeId`, an optional `alt` and the `file`, each once, and
nothing else.

### Writes

A request that leads to a write is answered like this, and the home holds it open for 30 seconds:

```
202 { "write": { "id": "…", "method": "putRecord", "input": { … } } }
```

The app makes the write and says how it went:

```
POST /xrpc/space.dogpark.federation.completeWrite
Authorization: Bearer <session token>

{ "id": "…", "ok": true, "result": … }
{ "id": "…", "ok": false, "error": "Forbidden", "message": "…" }
```

The answer is the original request's, or another 202, three at most.

| Method | Input | What the app does | Result |
| --- | --- | --- | --- |
| `putRecord` | `space`, `collection`, `rkey`, `record` | `com.atproto.space.putRecord`, as the member | `uri`, `cid` |
| `deleteRecord` | `ref` | `com.atproto.space.deleteRecord` | null |
| `requestJoin` | `groupDid`, `message` | `org.atgrp.requestJoin`, and on `admitted` the member's confirmation | `admitted` or `pending` |
| `cancelJoinRequest`, `leaveGroup` | `groupDid` | the `org.atgrp` call of that name | null |
| `respondToInvite` | `groupDid`, `accept` | joins, or removes the invite | `admitted` or `declined` |
| `submitReport` | `groupDid`, `subject`, `reason`, `text` | a report to the group | null |

Calls to the group go to **the group's own host**, which its DID document names, wherever it is.

If the app never says how it went, the request fails and the record may still exist. That is safe: the
group host tells the home about every record, and the home adds what it missed.

### Where a group lives

The record `space.dogpark.home/self` in a group's public repo names its deployment
([lexicon](../lexicons/space/dogpark/home.json)):

```json
{ "$type": "space.dogpark.home", "service": "did:web:dogpark.space", "createdAt": "2027-01-01T12:00:00Z" }
```

Only the group's admins can write there. An app reads it from the group host before it adds a group
and before it writes to one, and refuses when it names anyone but the home it is talking to.

### Changes

`version` goes up only for a change an older server could not live with. A new field, route or method
is not one: ignore fields you do not know, and expect 404 for what the other side does not have.

## What each side checks

Each deployment is somebody else's server to the other. These rules are the point of the design, and
each has a test.

**The app does not trust the home:**

- It rebuilds every write from what the member sent: the group, the words, the link, the files and
  which record. The home supplies only a new record's key and time, the stored files' details and
  which comment a deep reply hangs from. Anything else is refused and nothing is written
  ([`member-write.ts`](../packages/api/src/federation/member-write.ts)). An edited post keeps a poll
  only with the options the member's browser showed, which it sends as `poll` with
  `PATCH /api/posts`; a home cannot add one.
- It writes only to groups whose own record names that home.
- It asks for a token for the DID of the host it is calling, and only when that host describes
  itself as that DID and is not the app's own, so a home cannot have a token for somebody else and
  pass it on.
- It calls only public addresses, follows no redirect, and passes back no cookie. Files from a home
  are shown only as images, video and audio; everything else is a download.
- It shows a group's handle only when the handle resolves to that group; otherwise the group goes by
  its DID.
- A home's `SocialConsentNeeded` or `SocialUnsupported` is passed to the browser as a failure of that
  home: only the app decides about the member's sign-in here.
- A home the member has no group of is called only from the app's own pages
  (`Sec-Fetch-Site: same-origin`, not a navigation), so a link elsewhere cannot tell it who they are.

**The home does not trust the app:**

- The member's signature counts, not the app's word: the token must be signed by the key in the
  member's DID document, for this home and this call, and is good once (by its `jti`, or by the
  signed text when it has none).
- It looks the member's handle up itself, and shows their chosen name beside it.
- It works out where a record went from the request, not from the app's answer. After a join it asks
  the group host whether the person is a member.
- A member of another deployment is held to the same rights, rate limits and blocks as its own.

**Neither copies** the other's data. An app keeps the list of groups each member added, and which
terms they agreed to. A home keeps the person's DID, handle, display name, app and what they did
there. Their name and picture are kept beside their posts only once they join or write something;
for someone with no membership, post or file there, unseen for a week, those are removed.

## What is left out

- **Running a group:** roles, letting people in, moderation, channels, events and settings are done
  in the group's own app. Members of other deployments can hold roles; they open the group there to
  use them.
- **Encrypted chats** stay in a person's own app.
- **Push notifications** for groups elsewhere: they show in the app's list, not on the lock screen.
