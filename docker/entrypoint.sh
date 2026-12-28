#!/bin/bash
# All-in-one archlens: the API server and nginx (web UI + proxy) in one container.
# Stops the container when either process exits, and passes SIGTERM/SIGINT on to both.
set -euo pipefail

WEB_PORT=${WEB_PORT:-8080}
export PORT=${PORT:-3000}

# White labeling from BRAND_* variables (same script as the archlens-web image).
/usr/local/bin/archlens-branding.sh
# Atrium (ATRIUM_URL): lets only Atrium frame the app.
/usr/local/bin/archlens-atrium.sh

mkdir -p /tmp/nginx/conf.d
API_UPSTREAM="http://127.0.0.1:${PORT}" envsubst '${API_UPSTREAM}' \
  < /etc/archlens/nginx.conf.template \
  | sed "s/listen 80;/listen ${WEB_PORT};/" > /tmp/nginx/conf.d/default.conf

# No --enable-source-maps: it keeps every source map in memory (about 17 MB).
node /app/dist/main.js &
server=$!
nginx -e stderr -c /etc/archlens/nginx.conf -g 'daemon off;' &
web=$!

stop() {
  kill -TERM "$server" "$web" 2>/dev/null || true
}
trap stop TERM INT

# Whichever exits first takes the other down with it.
set +e
wait -n "$server" "$web"
status=$?
stop
wait "$server" "$web" 2>/dev/null
exit "$status"
