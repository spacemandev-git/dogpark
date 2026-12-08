# syntax=docker/dockerfile:1
#
# dogpark-pds: the reference atproto PDS (github.com/bluesky-social/pds), unchanged. Its whole
# configuration is environment (fly.toml [env] plus Fly secrets).
#
# 0.4.600 is the image built from the pds repo's main at the "pds v0.4.6000" release, which bundles
# @atproto/pds 0.6.0: atproto Spaces (com.atproto.space.*) and the spaces migration. Pinned by
# digest too, since the repo's own compose file follows the moving `0.4` tag with watchtower and we
# upgrade on purpose instead (infra/README.md, "Upgrades").
FROM ghcr.io/bluesky-social/pds:0.4.600@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93

# A consistent copy of /pds while the PDS runs (infra/README.md, "Backups").
COPY backup.mjs /usr/local/lib/dogpark/backup.mjs

# The image runs as root and listens on PDS_PORT (3000). Its dumb-init entrypoint is kept; the CMD
# is upstream's own (`node --enable-source-maps index.ts`, in /app) behind a maintenance switch.
COPY start.sh /usr/local/bin/dogpark-pds-start
RUN chmod 0755 /usr/local/bin/dogpark-pds-start
CMD ["/usr/local/bin/dogpark-pds-start"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD node -e "fetch('http://127.0.0.1:3000/xrpc/_health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
