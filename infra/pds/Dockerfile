# syntax=docker/dockerfile:1
#
# dogpark-pds: the reference atproto PDS (github.com/bluesky-social/pds), unchanged. Its whole
# configuration is environment (fly.toml [env] plus Fly secrets). Build context is this directory:
#   docker build -t dogpark-pds infra/pds
#   fly deploy infra/pds --config fly.toml --ha=false
#
# 0.4.600 bundles @atproto/pds 0.6.0 (atproto Spaces and the spaces migration). Pinned by digest
# too (the multi-arch index), since upstream's own compose file follows the moving `0.4` tag; we
# upgrade on purpose (README.md, "Upgrades"). The same image and digest run ../oniondao-webapp's PDS.
FROM ghcr.io/bluesky-social/pds:0.4.600@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93

# A consistent copy of /pds while the PDS runs (README.md, "Backups").
COPY backup.mjs /usr/local/lib/dogpark/backup.mjs
# Deleting accounts properly and retiring their DIDs (README.md, "Retiring accounts").
COPY retire.mjs /usr/local/lib/dogpark/retire.mjs
# Firehose numbers above the old PDS's, for relays (README.md, "Replacing a PDS at the same name").
COPY seq-floor.mjs /usr/local/lib/dogpark/seq-floor.mjs

# The image runs as root and listens on PDS_PORT (3000). Its dumb-init entrypoint is kept; the CMD
# is upstream's own (`node --enable-source-maps index.ts`, in /app) behind a maintenance switch.
COPY start.sh /usr/local/bin/dogpark-pds-start
RUN chmod 0755 /usr/local/bin/dogpark-pds-start
CMD ["/usr/local/bin/dogpark-pds-start"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD node -e "fetch('http://127.0.0.1:3000/xrpc/_health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
