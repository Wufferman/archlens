# syntax=docker/dockerfile:1.7
# archlens API server. Build from the repository root:
#   docker build -f apps/server/Dockerfile -t archlens-server .
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS build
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
# deploy downloads packages too, so it gets the same optional CA bundle
RUN --mount=type=secret,id=ca,required=false \
    [ -f /run/secrets/ca ] || unset NODE_EXTRA_CA_CERTS; \
    pnpm --filter @archlens/server build \
 && pnpm --filter @archlens/server deploy --prod --legacy /out

FROM ${NODE_IMAGE} AS runtime
# Reported by /api/health; the publish workflow sets it to the release (or branch) name.
ARG ARCHLENS_VERSION=""
# Memory: a small young generation (2 MB semi-spaces instead of 16) and two malloc arenas keep a quiet server
# around 90-100 MB instead of peaking 30-40 MB higher; old-space (the real data) is not capped.
ENV NODE_OPTIONS="--max-semi-space-size=2" MALLOC_ARENA_MAX=2
ENV NODE_ENV=production \
    ARCHLENS_VERSION=${ARCHLENS_VERSION} \
    PORT=3000 \
    ARCHLENS_URL=http://127.0.0.1:3000 \
    DB_SQLITE_PATH=/data/archlens.db
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /repo/apps/server/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# No --enable-source-maps: it keeps every source map in memory (about 17 MB). Stack traces name the bundle.
CMD ["node", "dist/main.js"]
