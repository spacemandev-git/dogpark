# Communities: state machines, domains, plans and billing

For whoever maintains `packages/communities`. What a community *is* is in CLAUDE.md; the contract
is `packages/communities/src/types.ts`. Tables are in `migrations/0200_communities.sql`.

## The service

`createCommunities({ db, platformHost, platformOrigin, now, log, defaultPlan })` loads every
community, domain, group link, billing row and member handle into memory and answers the contract's
reads synchronously. Every write is one transaction, followed by a reload. The Postgres.js client
must use `transform: postgres.camel`. Added groups (per person) are updated in place rather than
reloaded.

A community's home group is the community: `homeOf(groupDid)` answers its community ID, and the API
must refuse to delete a group for which it is not null. `forgetGroup` never forgets a home group.

Errors are `CommunityError` with a stable `code` (`slug-taken`, `domain-taken`, `limit`, ...).

## Community status and provisioning

```
status:  provisioning ──> active <──> suspended
step:    made ─> group_created ─> handle_set ─> active
```

`create` makes the row (status `provisioning`, step `made`) and takes the slug forever
(`community_slugs` is never deleted from). `createProvisioner(service, { host, serviceDid })`
then runs `advance(id)`, which takes a five-minute lease on the row and runs each remaining step:

| Step | Outside call | Retry safety |
| --- | --- | --- |
| made | `host.findGroup(key)`, else `host.createGroup({ key, ... })` | The key is stored before any call; a retry finds the group made under it |
| group_created | `host.setHandle(did, '<slug>.<platformHost>')` | Setting the same handle twice succeeds |
| handle_set | `host.putCommunityRecord(did, record or null)` | A put overwrites |

A failure stores `provision_error`, frees the lease and answers `{ state: 'failed', step }`; the
next `advance` resumes there. A community made beyond its maker's free allowance answers
`awaiting-plan` until it is on Plus. `pending()` lists what a periodic sweep should retry.

Suspension keeps the step, so `restore` returns to `active` or `provisioning` as it was.

## Hosts

`siteFor(host)`: the platform host and `www.` are the platform; `<label>.<platformHost>` is the
community with that slug (any deeper name is unknown); anything else is a verified custom domain.
A verified domain the plan no longer covers answers `{ kind: 'community', redirectTo }`: the app
redirects to the subdomain with the same path. `primaryHost` is the primary domain once verified
**and** its certificate is issued, else the subdomain.

## Custom domains

`createDomains(service, { dns, certificates, target, ownDomains })`.

1. `add(id, input)` normalises the name (IDNA, no port or path) and refuses our own domains, IP
   addresses, single labels, special-use names, a host another community has verified, and going
   over the plan's `customDomains`. It answers the records to add: TXT
   `_dogpark-challenge.<host>` = `dogpark-verify=<token>`, and a CNAME to `target.cnames[0]` (or
   A/AAAA to `target.addresses` for an apex).
2. `verify(domainId)` needs both the token and the host pointing at us (its CNAME is one of ours,
   or every address it resolves to is ours). Any number of communities may hold a pending claim;
   the partial unique index on verified hosts decides a race. The first verified domain becomes
   primary, and a certificate is requested.
3. `refreshCertificate`, `makePrimary`, `remove` (removes certificates too).
4. `recheck()` from a timer, every 6 hours per domain. A miss counts only when DNS answered; the
   domain is marked `failed` (stops answering, primary falls back to the subdomain) after 3 misses
   **and** at least 3 days since the first. One success clears the count. A failed domain can be
   verified again.

Certificates are an interface (`Certificates`: request, check, remove) with states `none`,
`pending`, `issued`, `failed`; `certificateMessage(state)` is what a person is told. Production
is Fly's certificate API, implemented by the app.

### Member handles on a custom domain

For `name.their.domain` to resolve to a member, atproto handle resolution must reach us over
HTTPS at `https://name.their.domain/.well-known/atproto-did` (a DNS TXT per member is not
practical). So the community adds a wildcard: `*.their.domain` CNAME to our target, plus whatever
records the certificate provider needs for a wildcard certificate (a DNS-01 challenge CNAME on
Fly). `setUpHandles(domainId)` probes a random label and requests `*.their.domain`; when both work
the domain is `handles_ready`. Then `setMemberHandle(id, did, label)` stores the handle, the app
serves `handleFor(host)` at `/.well-known/atproto-did`, and the PDS is asked to change the
member's handle (the account itself stays under `.pack.`).

## Plans and limits

`plans.ts` is the only place plans are described.

| | free | plus | selfhost |
| --- | --- | --- | --- |
| Price | $0 | $20/month, $200/year | never sold |
| Members | 150 | no limit | no limit |
| Groups (besides home) | 10 | no limit | no limit |
| Media storage | 5 GB | 50 GB | no limit |
| Largest upload | 100 MB | 500 MB | 4 GB |
| Custom domains | 0 | 1, with member handles | many |
| "Powered by Dog Park" | yes | no | no |

`null` is no limit everywhere: `check` answers `ok` without counting, warnings skip it.

- A site admin's overrides (`setLimitOverrides`) replace any limit for one community, including
  putting a number on a Plus community's members or groups.
- `check` refuses only what is new: `used + adding > limit`. It never removes anything; a Plus
  community back on free keeps every member and group and is only stopped from adding more.
  `ok` carries a `warning` once the result reaches 80%.
- Where two requests could take the last place (joins, uploads, claiming groups), call
  `checkInTx(tx, ...)` inside the transaction that writes the row: it holds an advisory lock on
  that community's count until commit.
- Usage: members are counted live from `social_memberships` of the home group, leaving out holders
  of an `is_bot` role; storage is `social_media.size` of the community's groups (scope `group`,
  not `failed`); groups and domains from our own tables.
- Never limited on any plan: history, export, encrypted chat, push, RSVPs and check-in, adding
  outside groups, moving a group away (`NEVER_LIMITED`).
- One free community per person who makes them (`FREE_COMMUNITIES_PER_PERSON`); `setAllowance`
  gives someone more. Beyond that a community waits in `provisioning` for Plus.

## Billing (Coinflow)

`createBilling(service, { config: billingConfigFromEnv(env), fetch, background })`. `Billing` is
provider-neutral (`enabled`, `checkout`, `cancel`, `webhook`, `state`, `recheck`) and so are the
columns; `billing.ts` is its one implementation, for Coinflow subscriptions. With any of
`COINFLOW_ENV` (sandbox|prod), `COINFLOW_MERCHANT_ID`, `COINFLOW_API_KEY`, `COINFLOW_WEBHOOK_KEYS`
(comma separated), `COINFLOW_PLAN_MONTH`, `COINFLOW_PLAN_YEAR` missing, `enabled` is false: plans
are set by a site admin (`setPlan`) and no page should offer to take money.

**What changes a plan:** a verified webhook, our own `cancel`, or `recheck`. Never the payment
page's success message.

**Checkout.** `checkout(id, { interval, email })` asks `POST /checkout/link` with the API key, the
community's ID as the customer (`x-coinflow-auth-user-id`), the plan code, `webhookInfo:
{ community_id }` and an idempotency key that stays the same until a subscription ends (two tabs
make one purchase). It answers `{ url, messageOrigin }`. The page (on `dogpark.space` only: that is
the domain whitelisted for the iframe) shows `<iframe allow="payment" src=url>`, listens for a
`message` event whose `origin` is `messageOrigin` and whose JSON `data` is `"success"`, then polls
`state(id)` until the webhook has arrived. No standalone redirect link: it is bound to one IP
address, which breaks for people switching between IPv4 and IPv6.

Refused while subscribed (`already-subscribed`) and while paid through a date after cancelling
(`resubscribe-after`, `detail.after`). Coinflow has no plan switching or card update, so:

- **Monthly to yearly (or back):** cancel; Plus lasts to the end of what was paid; subscribe again then.
- **A new card while active:** the same; there is no API to change a subscription's card.
- **A new card while past due:** `checkout` cancels the failing subscription at Coinflow and waits
  for Coinflow to confirm before it makes a link, so the old card cannot be charged as well. Grace
  continues until the new subscription arrives.
- **Never two live subscriptions:** a second one that appears is cancelled at Coinflow at once
  (`duplicate-subscription`, logged); its first payment must be refunded by hand.

**Webhooks.** `webhook(rawBody, header)`: `Coinflow-Signature: t=<s>,v1=<hex>` is HMAC-SHA256 of
`<t>.<raw body>` under any of the validation keys. A signature up to 48 hours old is accepted
(retries are not documented to be re-signed and run 18 to 36 hours), more than 5 minutes in the
future is not. The plain `Authorization` header variant is not accepted. Coinflow sends no event ID,
so a delivery is deduplicated on a hash of its type, its payment, refund, chargeback or subscription
ID, and `created`, stored in the same transaction that applies it. Events older than the newest
applied for that community are `stale`. Unknown names are acknowledged with 200 and ignored. Calls to
Coinflow (cancellations) happen after the answer, which must come within 5 seconds.

| Coinflow | Our state | Plan |
| --- | --- | --- |
| Subscription Created, Settled (with `subscription`) | active; `period_end` from `nextPaymentAt` | plus |
| Subscription Failure | past_due | plus for 14 days from the failure, then free limits |
| Settled again after a failure | active | plus |
| Subscription Canceled / Expired, or our `cancel` | cancelling until `period_end` | plus, then free |
| Canceled while past due | cancelled | free now |
| Card / PayPal / Venmo Payment Chargeback Lost, ACH Chargeback | cancelled, subscription cancelled at Coinflow | free now |
| Refund, Card Payment Declined / Authorized, chargeback opened or won, anything else | unchanged | unchanged |

A failed renewal: the docs say a `Failed` subscription is suspended, "Coinflow will retry payment
according to retry schedule" (not published) and "may automatically cancel after multiple failures".
Recovery shows as a `Settled` event for the subscription (and `Active` in the recheck); a final
give-up as `Subscription Canceled` or `Expired`. Our 14 days of grace run regardless.

A full refund changes nothing by itself: refunds are something we do, from Coinflow's dashboard, so
whoever refunds also cancels (`cancel`, or `setPlan` for a comp). A lost chargeback ends Plus at once.

**Recheck.** `recheck()` from a timer (hourly): retries cancellations Coinflow has not confirmed,
ends cancelled periods that have run out, then reads `GET /merchant/subscription/plans` and each of
our two plans' `/subscribers`, and applies what it says per community (Active, Failed, or ended).
It changes nothing if any request fails or any answer is not what it expects, and a community
missing from the list is left as it is.

When a community leaves Plus its custom domain redirects to the subdomain (it does not go dark),
and member handles on it keep resolving for 90 days from the end of the paid period. Paying again
restores both.

### Coinflow dashboard setup (owner)

1. **Plans** (Subscriptions > Plans): `Plus monthly`, Monthly, 2000 cents USD, code e.g.
   `dogpark-plus-month`; `Plus yearly`, Yearly, 20000 cents USD, code e.g. `dogpark-plus-year`. If
   `duration` must be set, set it as high as allowed: a plan that reaches its duration ends the
   subscription (`Concluded`). Put the codes in `COINFLOW_PLAN_MONTH` / `COINFLOW_PLAN_YEAR`. A
   plan's price cannot be changed later; a new price is a new plan code.
2. **Webhook** (Developers > Webhooks): URL `https://dogpark.space/<the route the app mounts>`,
   latest webhook version, and at least: Subscription Created, Subscription Canceled, Subscription
   Expired, Subscription Failure, Settled, Card Payment Chargeback Lost, PayPal Payment Chargeback
   Lost, Venmo Payment Chargeback Lost, ACH Chargeback. Generate a validation key and put it in
   `COINFLOW_WEBHOOK_KEYS`.
3. **Embedding** (frame-ancestors whitelist): `https://dogpark.space`.
4. **API key** (API keys) into `COINFLOW_API_KEY`; the merchant ID into `COINFLOW_MERCHANT_ID`.
5. **Fees: the customer pays a flat $20 (or $200).** Coinflow's samples add card fees on top of the
   plan amount (500 + 46 = 546 cents), and the docs do not say where to turn that off. Ask Coinflow
   to set the account so the merchant pays card and chargeback-protection fees, make sure no
   Pay-in Fees are configured (Payments > Pay-in Fees), and check in the sandbox that the checkout
   shows exactly $20.00.

## The public record

`lexicons/space/dogpark/community.json`, built by `record.ts`. A listed community's home group
publishes it at `space.dogpark.community/self`; it lists only groups whose own `listed` is true.
Each listed group publishes the same type naming the home group (`groupMembershipRecord`); another
deployment trusts the link only when both agree (`groupAgrees`). Unlisted and suspended
communities publish nothing. Call `provisioner.publishRecord(id)` after details or groups change.
