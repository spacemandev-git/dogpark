# syntax=docker/dockerfile:1
#
# dogpark-groups: the group host and its console from the published image, with a Caddy front
# doing the path split docs/deploying.md asks for. Fly terminates TLS; Caddy listens on :8080.
#
#   :2600  group-host   /xrpc/*, /oauth/*, /.well-known/*, /img/*, and every request for a group's
#                       own address (<name>.groups.dogpark.space)
#   :2601  console      everything else on groups.dogpark.space
#
# The firehose (com.atproto.sync.subscribeRepos) is a WebSocket, which the console cannot carry,
# so it must go to the host directly; Caddy does that.
#
# Pinned by version and digest: the host holds keys that can't be replaced, so upgrades are made
# on purpose (infra/README.md, "Upgrades").

FROM caddy:2.11.9 AS caddy

FROM ghcr.io/bluesky-social/group-host:0.14.0@sha256:9f0b2173845281bdea853941f025bedfe73fb978fdad5894353dc643f99ef608

USER root
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY Caddyfile /etc/dogpark/Caddyfile
COPY entrypoint.sh /usr/local/bin/dogpark-groups-entrypoint
COPY run.sh /usr/local/bin/dogpark-groups-run
COPY single-machine.mjs /usr/local/lib/dogpark/single-machine.mjs
COPY backup.mjs /usr/local/lib/dogpark/backup.mjs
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
