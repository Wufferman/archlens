# syntax=docker/dockerfile:1.7
# archlens all-in-one: the API server and the web UI in ONE image, for a single `docker run`.
#
#   docker run -d -p 8080:8080 -v archlens-data:/data ghcr.io/wufferman/archlens
#
# Open http://localhost:8080. Data (SQLite by default) lives in /data. Every server setting
# (DATABASE_URL, sign-in, MCP_TOKEN, …) and every BRAND_* variable works as in the separate
# archlens-server and archlens-web images. Build from the repository root:
#   docker build -t archlens .
ARG NODE_IMAGE=node:24-bookworm-slim

# --- API server ---------------------------------------------------------------
FROM ${NODE_IMAGE} AS server
WORKDIR /repo
# Optional: a corporate/proxy CA bundle can be passed as a build secret
#   docker build --secret id=ca,src=/path/to/ca.crt ...
ENV NODE_EXTRA_CA_CERTS=/run/secrets/ca
RUN --mount=type=secret,id=ca,required=false \
    [ -f /run/secrets/ca ] || unset NODE_EXTRA_CA_CERTS; \
    npm install -g pnpm@10.28.0 --no-fund --no-audit
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
# The packed @atrium/sdk and @atrium/contract (docs/atrium.md).
COPY vendor vendor
COPY apps/server/package.json apps/server/
COPY packages/model/package.json packages/model/
COPY packages/core/package.json packages/core/
COPY packages/storage/package.json packages/storage/
COPY packages/mcp/package.json packages/mcp/
RUN --mount=type=secret,id=ca,required=false \
    [ -f /run/secrets/ca ] || unset NODE_EXTRA_CA_CERTS; \
    pnpm install --frozen-lockfile --filter @archlens/server...
COPY apps/server apps/server
COPY packages packages
RUN --mount=type=secret,id=ca,required=false \
    [ -f /run/secrets/ca ] || unset NODE_EXTRA_CA_CERTS; \
    pnpm --filter @archlens/server build \
 && pnpm --filter @archlens/server deploy --prod --legacy /out

# --- Web UI (static files: built once, on the builder's own platform) ----------
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /repo
ENV NODE_EXTRA_CA_CERTS=/run/secrets/ca
RUN --mount=type=secret,id=ca,required=false \
    [ -f /run/secrets/ca ] || unset NODE_EXTRA_CA_CERTS; \
    npm install -g pnpm@10.28.0 --no-fund --no-audit
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
# The packed @atrium/sdk and @atrium/contract (docs/atrium.md).
COPY vendor vendor
COPY apps/web/package.json apps/web/
COPY packages/model/package.json packages/model/
COPY packages/core/package.json packages/core/
COPY packages/storage/package.json packages/storage/
RUN --mount=type=secret,id=ca,required=false \
    [ -f /run/secrets/ca ] || unset NODE_EXTRA_CA_CERTS; \
    pnpm install --frozen-lockfile --filter @archlens/web... --ignore-scripts
COPY tsconfig.base.json ./
COPY apps/web apps/web
COPY packages packages
RUN pnpm --filter @archlens/web build

# --- Runtime: node + nginx ------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends nginx gettext-base \
 && rm -rf /var/lib/apt/lists/* /etc/nginx/sites-enabled/*
# Reported by /api/health; the publish workflow sets it to the release (or branch) name.
ARG ARCHLENS_VERSION=""
# Memory: a small young generation (2 MB semi-spaces instead of 16) and two malloc arenas keep a quiet server
# around 90-100 MB instead of peaking 30-40 MB higher; old-space (the real data) is not capped.
ENV NODE_OPTIONS="--max-semi-space-size=2" MALLOC_ARENA_MAX=2
ENV NODE_ENV=production \
    ARCHLENS_VERSION=${ARCHLENS_VERSION} \
    PORT=3000 \
    WEB_PORT=8080 \
    ARCHLENS_URL=http://127.0.0.1:3000 \
    DB_SQLITE_PATH=/data/archlens.db
WORKDIR /app
COPY --from=server --chown=node:node /out/node_modules ./node_modules
COPY --from=server --chown=node:node /out/package.json ./package.json
COPY --from=server --chown=node:node /repo/apps/server/dist ./dist
COPY --from=web --chown=node:node /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf.template /etc/archlens/nginx.conf.template
COPY docker/nginx.conf /etc/archlens/nginx.conf
COPY --chmod=755 apps/web/docker/40-archlens-branding.sh /usr/local/bin/archlens-branding.sh
COPY --chmod=755 apps/web/docker/41-archlens-atrium.sh /usr/local/bin/archlens-atrium.sh
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/archlens-entrypoint
RUN mkdir -p /data /usr/share/nginx/html/brand \
 && chown node:node /data /usr/share/nginx/html /usr/share/nginx/html/brand
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD node -e "Promise.all(['http://127.0.0.1:'+(process.env.WEB_PORT||8080)+'/healthz','http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health'].map(u=>fetch(u).then(r=>{if(!r.ok)throw 0}))).then(()=>process.exit(0),()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/archlens-entrypoint"]
