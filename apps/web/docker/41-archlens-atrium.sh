#!/bin/sh
# With ATRIUM_URL set, lets Atrium (and nobody else) show archlens in a frame: writes an nginx include with
# Content-Security-Policy: frame-ancestors 'self' <Atrium's origin>. Without it, writes nothing.
set -eu
DIR=/tmp/archlens-nginx
mkdir -p "$DIR"
rm -f "$DIR/frame.conf"
[ -n "${ATRIUM_URL:-}" ] || exit 0
# The origin: scheme://host[:port], nothing else (no path, quotes or spaces reach the config).
origin=$(printf '%s' "$ATRIUM_URL" | sed -n 's#^\(https\{0,1\}://[A-Za-z0-9.-]*\(:[0-9]*\)\{0,1\}\).*#\1#p')
if [ -z "$origin" ]; then
  echo "archlens: ATRIUM_URL is not an http(s) URL: $ATRIUM_URL" >&2
  exit 1
fi
printf 'add_header Content-Security-Policy "frame-ancestors '"'"'self'"'"' %s" always;\n' "$origin" > "$DIR/frame.conf"
