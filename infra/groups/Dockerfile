# syntax=docker/dockerfile:1
#
# dogpark-groups: the group host (github.com/bluesky-social/group-host) and its console from the
# published image, with a Caddy front doing the path split the host's docs/deploying.md asks for.
# Fly terminates TLS; Caddy listens on :8080. Build context is this directory:
#   docker build --platform linux/amd64 -t dogpark-groups infra/groups
#   fly deploy infra/groups --config fly.toml --ha=false
#
#   :2600  group-host   /xrpc/*, /oauth/*, /.well-known/*, /img/*, and every request for a group's
#                       own address (<name>.groups.dogpark.space)
#   :2601  console      everything else on groups.dogpark.space
#
# The firehose (com.atproto.sync.subscribeRepos) is a WebSocket, which the console cannot carry,
# so it must go to the host directly; Caddy does that.
#
# Pinned by version and digest (the image is linux/amd64 only): the host holds keys that can't be
# replaced, so upgrades are made on purpose, one version at a time (infra/groups/README.md,
# "Upgrades"). The old Dog Park ran 0.14.0; the new one starts on 0.15.0 with an empty volume
# (docs/deploy.md, "Changeover"), so no upgrade of old data is involved. What 0.15.0 (2026-12-08)
# changes against 0.14.0:
#   - Security: serde_json 1.0.157 (RUSTSEC-2026-0649, -0650). Under 0.14.0 a crafted JSON body
#     could overflow the stack of the host, which parses every request's body: anyone on the
#     internet could crash it. This alone is the reason not to start on 0.14.0.
#   - RESERVED_ADDRESSES (new): labels under HANDLE_DOMAIN no new group may take. Set in fly.toml.
#   - Records the host keeps (roles, memberships, about, config, space policies) are now checked as
#     the reference PDS checks a write: a cid must be a real CID, a blob ref the full
#     {$type, ref, mimeType, size}. The gateway (packages/api) passed all 47 steps of the old
#     Dog Park's end-to-end script against 0.15.0, twice, so nothing it writes is refused.
#   - Archives naming a space with a #fragment are refused (moving accounts and spaces only).
# Nothing in 0.15.0 asks for a data migration. 0.15.0 is the newest tag on GitHub on 2026-12-15.

FROM caddy:2.11.9@sha256:ba5419d52b77fc3e52d78418342ed27f009d9d36dbae790d12a5dfbbde1b4ab7 AS caddy

FROM ghcr.io/bluesky-social/group-host:0.15.0@sha256:1478298fcb0614a7a98805a3eb3b9a4e3aa1c42bf127dcef65b2d0c11c24cd11

USER root
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY Caddyfile /etc/dogpark/Caddyfile
COPY entrypoint.sh /usr/local/bin/dogpark-groups-entrypoint
COPY run.sh /usr/local/bin/dogpark-groups-run
COPY single-machine.mjs /usr/local/lib/dogpark/single-machine.mjs
COPY backup.mjs /usr/local/lib/dogpark/backup.mjs
# Firehose numbers above the old host's, for relays (README.md, "Replacing the host at the same name").
COPY seq-floor.mjs /usr/local/lib/dogpark/seq-floor.mjs
RUN chmod 0755 /usr/local/bin/dogpark-groups-entrypoint /usr/local/bin/dogpark-groups-run

ENV DATA_DIR=/data \
    HOST_PORT=2600 \
    CONSOLE_PORT=2601

EXPOSE 8080
# tini comes from the base image. The entrypoint starts as root only to take ownership of a fresh
# volume (uid 1000, `node`), then drops to `node` for all three programs.
ENTRYPOINT ["tini", "--", "/usr/local/bin/dogpark-groups-entrypoint"]
CMD []
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD node -e "fetch('http://127.0.0.1:8080/xrpc/_health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
