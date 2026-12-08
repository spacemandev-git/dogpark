# syntax=docker/dockerfile:1
#
# dogpark-app: apps/api (Bun + Hono) serving the API, OAuth, OIDC, media and the built web app.
# Build context is the repository root (see /.dockerignore):
#   docker build -f infra/app/Dockerfile -t dogpark-app:verify .
#   fly deploy . --config infra/app/fly.toml --dockerfile infra/app/Dockerfile --ha=false
#
# The API runs from its TypeScript sources (Bun needs no compile step); the web app is built here
# with SvelteKit's adapter-static into apps/web/build and served from WEB_DIR.

ARG BUN_VERSION=1.3.14
ARG NODE_VERSION=26.9.0

# --- Node, for the web build only ----------------------------------------------------------------
FROM node:${NODE_VERSION}-slim AS node

# --- Install the whole workspace and build the web app -----------------------------------------
FROM oven/bun:${BUN_VERSION} AS build
# Vite runs under Node here, as it does on a laptop. With no `node` in the image Bun stands in
# for it, and Bun 1.3.14 then crashes in `vite build` on Fly's builder (a segmentation fault,
# the same one each time) though not in Docker on a Mac. Nothing of Node reaches the runtime image.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# The one library Node links against that Bun's image does not carry.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
# Manifests first, so a source change does not reinstall.
COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/
COPY packages/stdb/package.json packages/stdb/
COPY packages/client-core/package.json packages/client-core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY lexicons lexicons
COPY apps/api apps/api
COPY apps/web apps/web
RUN node --version && bun run build:web && test -f apps/web/build/index.html

# --- Production dependencies only, with the API's sources ---------------------------------------
FROM oven/bun:${BUN_VERSION} AS prod
WORKDIR /src
COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/
COPY packages/stdb/package.json packages/stdb/
COPY packages/client-core/package.json packages/client-core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile --production
COPY tsconfig.base.json ./
COPY packages packages
COPY lexicons lexicons
COPY apps/api apps/api

# --- Runtime --------------------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS runtime
# ffmpeg and ffprobe compress video and audio (packages/shared/src/media.ts, planUpload).
# sharp ships its own libvips, which reads AVIF but not HEVC-coded HEIC (iPhone photos), so the
# image also carries libheif's decoder with the libde265 plugin: `heif-dec in.heic out.png` turns
# one into something sharp reads.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates tini ffmpeg libheif-examples libheif-plugin-libde265 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=prod /src /app
COPY --from=build /src/apps/web/build /app/web

ENV NODE_ENV=production \
    PORT=8080 \
    WEB_DIR=/app/web \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe

# `bun` (uid 1000) comes with the base image. Nothing here writes outside /tmp.
USER bun
EXPOSE 8080
# tini forwards SIGTERM to Bun so the API can finish requests and close its SpacetimeDB connection.
ENTRYPOINT ["tini", "--"]
CMD ["bun", "apps/api/src/index.ts"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
