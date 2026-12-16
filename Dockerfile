# syntax=docker/dockerfile:1
#
# dogpark-web: this SvelteKit app (the platform site and every community's app, with the API
# mounted in it) as a standalone Bun server (@sveltejs/adapter-bun). The same image runs on Fly.io
# and in a self-hosted single community (infra/selfhost/compose.yaml).
#   docker build -t dogpark-web .
#   fly deploy --config fly.toml --ha=false      (docs/deploy.md; scripts/deploy.ts prints it)
#
# Three stages: `build` installs the whole Bun workspace and runs `vite build` under Bun (the
# adapter calls Bun's build API, so the build must run in Bun 1.4+, not Node); `deps` installs
# production dependencies only; `runtime` is the slim image with the server, those dependencies,
# the media tools, and what the release command needs to migrate.
#
# adapter-bun bundles `devDependencies` into the server and leaves `dependencies` external
# (postgres, sharp, @atproto/oauth-client, @atproto/jwk-jose, jose, valibot). The workspace
# packages (packages/*) are devDependencies, so they and everything they import
# (hono, web-push, @atproto/lex…) are inside build/server; the runtime image does not carry
# packages/ at all. Their package.json files are still copied into both install stages, because
# `bun install --frozen-lockfile` refuses a workspace that does not match bun.lock.
#
# Debian, not Alpine: sharp's prebuilt libvips is for glibc. Fly builds linux/amd64; each stage
# installs inside the image, so the native packages match the platform being built.
#
# Bun is pinned by version and digest (the multi-arch index). To upgrade: pick the tag, then
#   docker buildx imagetools inspect oven/bun:<version>        (and <version>-slim)
# and replace both lines. Keep it the same Bun as .tools/ and CI, 1.4 or newer.
ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
ARG BUN_SLIM_IMAGE=oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643

# --- Build the app -----------------------------------------------------------------------------
FROM ${BUN_IMAGE} AS build
WORKDIR /src
# Manifests first, so a source change does not reinstall.
COPY package.json bun.lock .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/
COPY packages/index/package.json packages/index/
COPY packages/client/package.json packages/client/
COPY packages/api/package.json packages/api/
COPY packages/communities/package.json packages/communities/
RUN bun install --frozen-lockfile
COPY tsconfig.json vite.config.ts ./
COPY packages packages
COPY src src
COPY static static
RUN bun run --bun build && test -f build/index.js

# --- Production dependencies only ----------------------------------------------------------------
FROM ${BUN_IMAGE} AS deps
WORKDIR /src
COPY package.json bun.lock .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/
COPY packages/index/package.json packages/index/
COPY packages/client/package.json packages/client/
COPY packages/api/package.json packages/api/
COPY packages/communities/package.json packages/communities/
# --ignore-scripts: the root `prepare` script (svelte-kit sync) needs devDependencies; sharp ships
# its native code as prebuilt optional packages and needs no install script.
RUN bun install --frozen-lockfile --production --ignore-scripts

# --- Runtime -------------------------------------------------------------------------------------
FROM ${BUN_SLIM_IMAGE} AS runtime
# Media work (packages/api/src/media): ffmpeg and ffprobe compress video
# and audio uploads; sharp's bundled libvips cannot decode an iPhone's HEVC-coded HEIC, so libheif's
# `heif-dec` (with the libde265 plugin) turns one into something sharp reads. ca-certificates for
# the bucket, the group host and the PDSes the server calls.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates ffmpeg libheif-examples libheif-plugin-libde265 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

COPY --from=deps /src/node_modules node_modules
COPY package.json ./
COPY --from=build /src/build build
# The release command (fly.toml [deploy]) runs `bun scripts/migrate.ts`. It imports these two
# modules by relative path and finds /migrations from where db/migrate.ts sits, so they keep
# their places in the tree. Bun runs the TypeScript as is.
COPY migrations migrations
# Which country an address is in, for /signup: read from here as the app starts.
COPY data data
COPY scripts/migrate.ts scripts/migrate.ts
COPY src/lib/server/db/client.ts src/lib/server/db/migrate.ts src/lib/server/db/
# Self-hosting keeps uploads on disk (MEDIA_DRIVER=fs, MEDIA_FS_DIR=/data/media) in a volume
# mounted at /data; a new Docker volume takes this directory's owner, so `bun` can write to it.
# On Fly media goes to the bucket and /data is unused.
RUN mkdir -p /data/media && chown -R bun:bun /data

# `bun` (uid 1000) comes with the base image. The one place anything is written is the system
# temporary directory (/tmp): an upload is spooled there as it arrives and while it is compressed,
# then moved to the bucket and deleted. The API bounds that at six of the largest uploads across
# everyone (SPOOL_BUDGET_BYTES, 3 GB) plus what ffmpeg writes beside them (under 25 MB each).
USER bun
EXPOSE 3000
# Bun is PID 1 and handles SIGTERM itself: adapter-bun stops taking connections, waits up to
# SHUTDOWN_TIMEOUT (25 s, within fly.toml's kill_timeout) for requests in flight, closes what is
# still open (event streams) and then stops the social space's background work.
CMD ["bun", "./build"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
