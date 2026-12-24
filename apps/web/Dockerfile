# syntax=docker/dockerfile:1.7
# archlens web UI (static build served by nginx, /api proxied to the server).
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t archlens-web .
# The build output is static files, so it is built once on the builder's own platform, even
# when the image is published for several (only the nginx stage is per platform).
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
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

FROM nginx:1.27-alpine AS runtime
ENV API_UPSTREAM=http://server:3000
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
# White labeling: BRAND_NAME, BRAND_LOGO_URL, BRAND_FAVICON_URL, BRAND_PRIMARY_COLOR,
# BRAND_POWERED_BY. Custom logo files can be mounted at /usr/share/nginx/html/brand/.
COPY --chmod=755 apps/web/docker/40-archlens-branding.sh /docker-entrypoint.d/40-archlens-branding.sh
# Atrium (ATRIUM_URL): lets only Atrium frame the app.
COPY --chmod=755 apps/web/docker/41-archlens-atrium.sh /docker-entrypoint.d/41-archlens-atrium.sh
RUN mkdir -p /usr/share/nginx/html/brand && chown nginx /usr/share/nginx/html/branding.json /usr/share/nginx/html/manifest.webmanifest
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1/healthz || exit 1
