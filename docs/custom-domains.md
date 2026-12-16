# Custom domains: certificates on dogpark-web

This is the contract for the code that adds a community's own domain (`packages/communities`,
the `Certificates` port, and its Fly implementation under `src/lib/server/platform/`). The domain
flow itself, verification included, is in docs/communities.md. This page covers what Fly does and
what an admin is told.

Every host the web app answers needs a TLS certificate **on the Fly app `dogpark-web`**. Fly's edge
terminates TLS and picks the certificate by the name the browser asked for:

| Hosts | Certificate | Added by | Cost |
| --- | --- | --- | --- |
| `dogpark.space`, `www.dogpark.space` | one each | the deploy (`hostnames` step) | in the 10 free hostnames |
| `<slug>.dogpark.space`, every community | the one wildcard `*.dogpark.space` | the deploy, once | $1/month, already paid |
| `club.example.org`, a community's own domain | one per hostname | **the app, at run time** (below) | $0.10/month each past the org's first 10 hostnames |
| `*.club.example.org`, members' handles on that domain | one wildcard per domain | **the app, at run time** | $1/month each |

A new community on `*.dogpark.space` needs nothing from Fly. Prices are Fly's, read 2026-12-15
(fly.io/docs/about/pricing). They are per month and not prorated, and they count across the whole
organization. The org already uses 4 of its 10 free hostnames (dogpark.space, www, pds, groups),
so 6 custom domains cost nothing.

## The API

Fly's Machines API, certificates resource (fly.io/docs/machines/api/certificates-resource).

| | |
| --- | --- |
| Base URL | `http://_api.internal:4280/v1` from inside a Fly machine (Fly's private network); `https://api.machines.dev/v1` from anywhere else. Same paths, same token. |
| App | `process.env.FLY_APP_NAME` (Fly sets it on every machine: `dogpark-web`) |
| Token | `FLY_CERTS_TOKEN`, a Fly secret on dogpark-web (below) |
| Header | `Authorization: FlyV1 fm2_…`, that is, the token exactly as `fly tokens create` prints it. Fly's docs also accept `Authorization: Bearer <the whole string>`. |
| Wildcards in a path | URL-encode the `*`: `/certificates/%2A.club.example.org` |

### The token

```sh
fly tokens create deploy -a dogpark-web --name custom-domains --expiry 8760h
```

The owner pastes the output into `infra/.secrets.env` as `FLY_CERTS_TOKEN`. The `web` step sets it on the
app. It is the narrowest token flyctl makes with documented flags: it acts on **dogpark-web only**, but
on everything in it (deploys, secrets, machines), not just certificates. `fly tokens attenuate`
can narrow a macaroon further, but the caveat that would allow only certificates is not documented,
so nothing narrower is set up or tested here. Treat the token like `APP_SECRET`: never log it, and
never send it anywhere except the API above. It expires after one year. Make a new one before then
and set it with `bun scripts/deploy.ts --execute web`.

With `FLY_CERTS_TOKEN` empty (a self-hosted install, or before the owner has made it), the
`Certificates` implementation must answer `{ state: 'none' }` and request nothing. A self-hosted
server's Caddy gets its own certificates (docs/self-hosting.md).

### Rate limits

- **Fly:** 1 request per second for each action, with bursts of 3. Reading a certificate counts
  as an action. Over the limit the API answers `429`. Wait at least a second, then retry with
  backoff. Never poll faster than once every 30 s per host.
- **Let's Encrypt** (fly.io/docs/networking/custom-domain): 50 certificates a week for each
  registered domain, and 5 of the same certificate a week. After 5 failed validations for one
  hostname in an hour, Fly stops trying and sets `rate_limited_until`. **So request a certificate
  only after the domain is verified and its DNS points at us** (`pointsAtUs` in
  `packages/communities/src/domains.ts`), never on a timer for a domain whose DNS is wrong.

### Calls

All of these were read from Fly's documentation. The response shapes were checked on 2026-12-15
with read-only `GET`s against Dog Park's live apps (below), not with POST or DELETE, which nothing
here has run.

**Look at a hostname.** Do this first, so a repeat never adds twice.

```
GET /v1/apps/dogpark-web/certificates/club.example.org
→ 200  the detail object (below)
→ 404  the hostname is not on the app
```

**Add a hostname and request its certificate:**

```
POST /v1/apps/dogpark-web/certificates/acme
Content-Type: application/json

{"hostname": "club.example.org"}

→ 201  the detail object, usually with no certificate yet
→ 422  refused (not a valid hostname, already on another app, …): {"error": "<words>"}
```

**Ask Fly to look again now** (after an admin says "I've added the records"):

```
POST /v1/apps/dogpark-web/certificates/club.example.org/check
→ 200  the detail object plus "dns_records": {
         "a": [...], "aaaa": [...], "cname": [...], "resolved_addresses": [...],
         "soa": "ns1.example.com", "acme_challenge_cname": "...", "ownership_txt": "..." }
```

`dns_records` is what Fly sees in DNS **now**. It is the best thing to show an admin next to what
the records should be.

**Remove a hostname** (the domain was removed, or its recheck finally failed):

```
DELETE /v1/apps/dogpark-web/certificates/club.example.org
→ 204  (removes the hostname with every certificate on it)
```

**List** (only for an admin page or a repair script, never in a request path):

```
GET /v1/apps/dogpark-web/certificates?filter=example.org&limit=50&cursor=<next_cursor>
→ 200  {"certificates": [{"hostname", "status", "configured", "acme_requested",
         "acme_dns_configured", "acme_alpn_configured", "acme_http_configured",
         "ownership_txt_configured", "has_fly_certificate", "has_custom_certificate",
         "key_types", "created_at", "updated_at"}, …],
        "next_cursor": "q8pe1p", "total_count": 2}
```

### The detail object

This is a real answer, `GET /v1/apps/dogpark-pds/certificates/%2A.dogpark.space`, 2026-12-15:

```json
{
  "hostname": "*.dogpark.space",
  "configured": true,
  "acme_requested": true,
  "status": "Ready",
  "dns_provider": "enom",
  "rate_limited_until": null,
  "key_types": ["ecdsa-p256", "rsa-2048"],
  "certificates": [
    {
      "source": "fly",
      "status": "active",
      "created_at": "2026-12-08T06:07:11.236Z",
      "expires_at": "2027-03-08T05:08:47.000Z",
      "issued": [
        { "type": "rsa", "key_type": "rsa-2048", "expires_at": "2027-03-08T05:08:47.000Z", "certificate_authority": "lets_encrypt" },
        { "type": "ecdsa", "key_type": "ecdsa-p256", "expires_at": "2027-03-08T05:08:38.000Z", "certificate_authority": "lets_encrypt" }
      ]
    }
  ],
  "validation": { "dns_configured": true, "alpn_configured": false, "http_configured": false, "ownership_txt_configured": false },
  "dns_requirements": {
    "a": ["66.241.124.199"],
    "aaaa": ["2a09:8280:1::244:2b05:0"],
    "cname": "j9n3zme.dogpark-pds.fly.dev",
    "acme_challenge": { "name": "_acme-challenge.dogpark.space", "target": "dogpark.space.j9n3zme.flydns.net." },
    "ownership": { "name": "_fly-ownership.dogpark.space", "app_value": "app-j9n3zme", "org_value": "org-5rryex" }
  },
  "validation_errors": []
}
```

The live API and the docs differ in two ways. Code must accept both:

- The **top-level `status`** is a human phrase live ("Ready", "Awaiting certificates",
  "Awaiting configuration", or a hint). In the docs' examples it is `active` /
  `pending_validation`. Show it as text. Never branch on it.
- `validation_errors` entries are `{code, message, remediation, timestamp}` in the docs. None was
  seen live. Read them defensively.

`dns_requirements` is **per app**: `cname` is `<app id>.dogpark-web.fly.dev` (the example above is
dogpark-pds), and `acme_challenge.target` is `<hostname>.<app id>.flydns.net.`. Take both from the
API. Never build them yourself, and never hard-code `dogpark-web.fly.dev`. The addresses are the
app's own. They do not change unless the app's IPs are released.

### From the detail object to `CertificateState`

Decide in this order:

| Condition | `state` | `detail` |
| --- | --- | --- |
| `GET` answered 404, or no token | `none` | |
| any `certificates[i]` with `source: "fly"` and `status: "active"` (or a non-empty `issued`) | `issued` | expiry, from `expires_at` |
| `rate_limited_until` in the future | `failed` | "Too many failed tries; Fly tries again after <time>." |
| `validation_errors` not empty | `failed` | the first error's `message`, plus its `remediation` |
| anything else (`acme_requested: true`, nothing active yet) | `pending` | the top-level `status` text |

What each state means to a community admin (`certificateMessage` in `packages/communities/src/ports.ts`):

- **none**: nothing is being done yet. The domain is not verified, or its DNS does not point at
  us. Show the records still missing.
- **pending**: Fly has the hostname and is getting a certificate from Let's Encrypt, usually in 1–5
  minutes once the records are right. The site is not reachable over HTTPS at that name yet. Show
  "Check again" (the `check` call), at most once a minute.
- **issued**: the domain works. Links may now be built from it (`makePrimary`). Fly renews it by
  itself before `expires_at` for as long as the DNS still points here.
- **failed**: Let's Encrypt could not validate. The cause is nearly always a record that is wrong,
  missing, or behind a proxy. Show Fly's words and the records side by side, with "Try again". Do
  not request again automatically.

Re-check issued certificates about once a day (`recheck`). A domain whose DNS moved away will
stop renewing. That shows up as validation errors weeks before it expires.

## The records an admin adds

Always shown with **the values from the API**. Besides these, the domain proves ownership first
with `TXT _dogpark-challenge.<host> = "dogpark-verify=<token>"` (docs/communities.md).

**A subdomain** (`club.example.org`), the usual case:

| Type | Name | Value |
| --- | --- | --- |
| CNAME | `club` | `dns_requirements.cname` (for example `abc123x.dogpark-web.fly.dev`) |

**An apex** (`example.org` itself): a CNAME is not allowed there.

| Type | Name | Value |
| --- | --- | --- |
| A | `@` | `dns_requirements.a[0]` |
| AAAA | `@` | `dns_requirements.aaaa[0]` |

Providers with ALIAS, ANAME or "CNAME flattening" (Cloudflare) can point the apex at the CNAME
target instead, and that also works. Suggest `www` as a CNAME too, with the community's choice of
primary host.

**Telling an apex from a subdomain:** `host.split('.').length === 2` (in `pointRecords`, domains.ts)
is wrong for `club.co.uk`, which is an apex with three labels. A zone apex has an SOA record of its
own and a subdomain usually does not, so `resolveSoa(host)` succeeding is the better test. When
unsure, show both forms and accept either: `pointsAtUs` already does.

**A domain behind Cloudflare's proxy** (orange cloud): Let's Encrypt cannot reach Fly through it
over TLS-ALPN or HTTP. The admin either turns the proxy off for that record (grey cloud) or adds
`CNAME _acme-challenge.club = dns_requirements.acme_challenge.target`, which validates over DNS.
Cloudflare's own edge then also needs `TXT _fly-ownership.club = dns_requirements.ownership.app_value`
before Fly will serve the name. Show those two records when the `check` call's `dns_records.cname`
or `resolved_addresses` are Cloudflare's rather than ours.

### Member handles on the domain

A member's handle `alice.club.example.org` is checked over HTTPS at
`https://alice.club.example.org/.well-known/atproto-did`, which the web app answers
(docs/communities.md, "Member handles on a custom domain"). That needs every name under the domain
to reach dogpark-web with a valid certificate. So `setUpHandles` requests a **wildcard**:

```
POST /v1/apps/dogpark-web/certificates/acme
{"hostname": "*.club.example.org"}
```

A wildcard validates **only over DNS** (Let's Encrypt's rule), so the admin adds two records:

| Type | Name | Value |
| --- | --- | --- |
| CNAME | `*.club` | `dns_requirements.cname` (the same target as `club`) |
| CNAME | `_acme-challenge.club` | `dns_requirements.acme_challenge.target` of the wildcard |

For an apex domain (`example.org`), the names are `*` and `_acme-challenge`. The wildcard costs
**$1 a month** for as long as it is on the app. It is not prorated, and Fly bills it even while
nobody uses it. Any community can have its own domain, so ask for a wildcard only when an admin
turns member handles on, and delete it when they turn them off, remove the domain, or the domain's
recheck finally fails (docs/communities.md).

A wildcard covers one level only: `alice.club.example.org`, not `a.b.club.example.org`, and not
`club.example.org` itself, which keeps its own certificate.

## Sessions on a community's own domain

The domain is its owner's, not ours: they can point it at their own server whenever they like, and
a browser that has signed in there sends its session cookie to whoever answers. So:

- **Signing in** names the host on the Continue and terms steps, and says it is the community's own
  domain and not run by the platform.
- **A session made there** stores the domain row's ID (`sessions.domain_id`) and is good only while
  that row is the verified one for the host and its last recheck passed (`misses = 0`). A later claim
  of the same name is a new row, so it never revives an old session.
- **A recheck that misses** (the TXT token gone, or the host not pointing here) stops those sessions
  at once; a later pass brings them back. When DNS cannot be asked at all, the domain gets a day
  since its last answer (`DNS_UNAVAILABLE_GRACE_MS`); after that every try is a miss, so an owner whose
  servers fail only our resolver's questions is not given forever.
- **Removing the domain, or its final failure,** deletes its sessions and its hand-off codes.
- **What such a session can reach** is that community's own groups only: chats, the chat key and
  its backup, and groups added from elsewhere (other communities, other deployments, `/remote`)
  stay on the community's dogpark.space address. The account-wide things that would reach past the
  community are refused there too: setting or clearing a location, push devices, a profile picture,
  encrypted uploads, deleting files, signing out everywhere. The site's pages there never carry the
  person's email or whether they are a site admin (`asSeenOnOwnDomain`). The request's host decides (`mount.ts` sets
  `RequestCommunity.ownDomain` for any host that is one of the community's domains, whatever its
  state), never anything the client sends.
- **One place decides it,** `packages/api/src/domain/own-domain.ts`, and fails closed:
  - every API route is named there, allowed or refused, and one not named is refused
    (`src/lib/server/social/own-domain.test.ts` fails until a new route is named);
  - every group an allowed request names (path, query, JSON body, a share token) must belong to the
    community, and while it runs every other group counts as closed (`isClosed`, `rolesOf`), so
    no one has powers there either;
  - every live view and client call is named (a missing one does not compile). Chat views and
    calls are refused; the rest are kept to the community's groups on every run, the person's key
    backup and location are blanked, and notifications about anything else are not sent to
    the stream. Marking notifications read marks only the community's.
- **In the app** there, the chats pages, the "groups from other communities" part of Groups, and the
  account-wide part of Settings show one line with a link to the dogpark.space address instead.
- **Signing in** at an own domain cannot be turned into a session at the dogpark.space address: the
  cookie is host-only, and a hand-off code is good for the host it was made for.

## What is not tested

- No POST or DELETE has been sent to Fly from this repository. The deploy and the docs above are
  dry runs and reads.
- `_api.internal:4280` from inside Fly. The token was made and read dogpark-web's certificates through
  `api.machines.dev` on 2026-12-15, and is refused (404) for the org's other apps.
- What `POST /certificates/acme` answers for a hostname already on this app, or on another app in
  the org (expected: 422). Look before adding, as above.
