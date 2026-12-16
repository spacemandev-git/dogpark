# Dog Park

Dog Park hosts communities. Each community gets an installable web app at
`<slug>.dogpark.space`, or at its own domain, free. It has groups, posts, polls, channels,
events with tickets, and end-to-end encrypted chat. Accounts and groups are atproto: people sign
in with any atproto account, or make one on Dog Park's PDS (`name.pack.dogpark.space`).

dogpark.space is provided by [Onion DAO](https://oniondao.dev), a 501(c)(3) nonprofit. For help
with it, write to support@oniondao.dev.

**Run your own.** The software is [MIT licensed](LICENSE) and runs one community, or many, on one
server of your own with Docker: [docs/self-hosting.md](docs/self-hosting.md). Deployments connect to
one another: your members can add the groups and communities of any other deployment, dogpark.space
included, to your app, and theirs can add yours. There is nothing to register:
[docs/federation.md](docs/federation.md). Keep sign-up on your server by invite code, as it comes:
spammers look for [account servers anyone can join](docs/self-hosting.md#keep-sign-up-closed).

This file is for whoever runs or deploys Dog Park. [CLAUDE.md](CLAUDE.md) is the working agreement
for whoever changes the code: decisions, layout, rules.

## How it runs

```
                   ┌───────────────────────────── Fly.io, iad ─────────────────────────────┐
 browsers ── TLS ──┤ dogpark-web    dogpark.space, *.dogpark.space, communities' own domains │
                   │   SvelteKit on Bun: the platform site, every community's app, the API  │
                   │   ├── dogpark-db       Postgres (private)                              │
                   │   └── dogpark-web-media  Tigris bucket (private)                       │
                   │ dogpark-pds     pds.dogpark.space, *.pack.dogpark.space (accounts)     │
                   │ dogpark-groups  groups.dogpark.space, *.groups.dogpark.space (groups)  │
                   └──────────────────────────────────────────────────────────────────────────┘
```

One machine per app. Each app's README and [docs/deploy.md](docs/deploy.md) say why.

| Read | For |
| --- | --- |
| [docs/deploy.md](docs/deploy.md) | Fly: secrets, the changeover from the old Dog Park, deploys, backups, restore, costs |
| [docs/custom-domains.md](docs/custom-domains.md) | How a community's own domain gets its certificate |
| [docs/self-hosting.md](docs/self-hosting.md) | One community on one server with Docker (`infra/selfhost/`) |
| [docs/federation.md](docs/federation.md) | Groups across deployments: connecting yours to others, and the protocol |
| [docs/communities.md](docs/communities.md) | Communities, limits and domains |
| `infra/pds/`, `infra/groups/`, `infra/postgres/` | Each server's settings, upgrades, restore and failure modes |

## Running it locally

You need [Bun](https://bun.sh) 1.4 or later, Docker, and `ffmpeg` on your PATH.

```sh
bun install
cp .env.example .env
bun run db:up                # Postgres in Docker on port 54339 (docker-compose.yml)
bun run db:setup             # create, migrate and seed the dev database (--reset to start over)
bun run dev                  # http://localhost:5173 is the platform; communities at <slug>.localhost:5173
```

Checks, the same ones CI runs (`.github/workflows/ci.yml`, on every push and pull request; CI
never deploys):

```sh
bun run check                # svelte-check + TypeScript
bun run typecheck:packages   # tsc in each package
bun run test                 # unit and database tests, a worker per core (Postgres from db:up, ffmpeg)
bun run test:social-pg       # the API's route suite on the Postgres index
bun run --bun build          # production build
```

## Deploying

The owner deploys, by hand, with `bun scripts/deploy.ts`. It is a dry run unless given
`--execute <step>`. Steps that destroy something also need `--wipe` and a typed confirmation.
`bun scripts/secrets.ts` makes the secrets file it reads. Off-Fly backups are
`bun scripts/backup.ts`. All of this is in [docs/deploy.md](docs/deploy.md).

## License

[MIT](LICENSE), copyright Onion DAO. The license covers the code, not the Dog Park and Onion DAO
names and logos. If you run your own server, use your own name, terms and support address:
`SELF_HOSTED=1` takes Onion DAO's off its pages. The list of countries in `data/` is DB-IP's, under
[its own license](data/README.md).
