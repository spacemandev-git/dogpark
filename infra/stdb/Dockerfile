# syntax=docker/dockerfile:1
#
# dogpark-stdb: SpacetimeDB standalone plus a Caddy front that exposes only what a client needs.
#
# A SpacetimeDB server lets anyone who can reach its HTTP API publish a database or run SQL, so the
# server itself listens on [::]:3000, which Fly reaches only over the private network (6PN, IPv6;
# Fly's proxy forwards nothing but the declared service port). The public service port, 8080, is
# Caddy, which passes exactly two routes through (see Caddyfile).
#
# The image tag matches the CLI and the `spacetimedb` package the module is built with (2.17.0).
# Change all three together: the module, the bindings in packages/stdb, and this tag.

FROM caddy:2.11.9 AS caddy

FROM clockworklabs/spacetime:v2.17.0@sha256:65cc75eabfbb342cdfca378673ecf5c6fbeb4bfeb90676aba0e4fa39cb51b6ef

USER root
# tini reaps and forwards signals; the base image's entrypoint is the bare CLI.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY Caddyfile /etc/dogpark/Caddyfile
COPY config.toml /etc/dogpark/stdb-config.toml
COPY entrypoint.sh /usr/local/bin/dogpark-stdb-entrypoint
COPY run.sh /usr/local/bin/dogpark-stdb-run
RUN chmod 0755 /usr/local/bin/dogpark-stdb-entrypoint /usr/local/bin/dogpark-stdb-run \
    && mkdir -p /stdb && chown spacetime:spacetime /stdb

# The volume. Data under data/, the server's token signing keys under keys/.
ENV STDB_ROOT=/stdb \
    STDB_DATABASE=dogpark

EXPOSE 8080
# The entrypoint starts as root only to take ownership of a fresh volume, then drops to `spacetime`.
ENTRYPOINT ["tini", "--", "/usr/local/bin/dogpark-stdb-entrypoint"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1
