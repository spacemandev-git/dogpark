Copies of the Atmosphere Groups lexicons the local PDS must resolve so it can grant
`include:org.atgrp.authParticipate` and the `org.atgrp.*` space scopes, taken unchanged from
bluesky-social/group-host (`lexicons/org/atgrp`, MIT or Apache-2.0, © Atmosphere Groups
contributors). They are identical in 0.14.0 and 0.15.0, the version `infra/groups` pins.
Production PDSes resolve the originals through `_lexicon.atgrp.org`; these are for the local
network in `scripts/atproto-dev` only, where every lexicon is read from one local account.
