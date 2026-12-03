#!/bin/sh
# White labeling at container start: writes branding.json from BRAND_* env vars.
# Does nothing when no BRAND_* variable is set, so a branding.json mounted into
# the html root (or the default one) is left untouched.
set -eu
OUT=/usr/share/nginx/html/branding.json

if [ -z "${BRAND_NAME:-}${BRAND_LOGO_URL:-}${BRAND_FAVICON_URL:-}${BRAND_PRIMARY_COLOR:-}${BRAND_POWERED_BY:-}${BRAND_SUPPORT_URL:-}${BRAND_SUPPORT_QR_URL:-}" ]; then
  exit 0
fi

# JSON string escaping for backslashes and double quotes; control characters are dropped.
esc() { printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

{
  printf '{'
  sep=''
  for pair in "name:${BRAND_NAME:-}" "logoUrl:${BRAND_LOGO_URL:-}" \
      "faviconUrl:${BRAND_FAVICON_URL:-}" "primaryColor:${BRAND_PRIMARY_COLOR:-}" \
      "supportQrUrl:${BRAND_SUPPORT_QR_URL:-}"; do
    key=${pair%%:*}
    val=${pair#*:}
    [ -n "$val" ] || continue
    printf '%s"%s":"%s"' "$sep" "$key" "$(esc "$val")"
    sep=','
  done
  case "${BRAND_POWERED_BY:-}" in
    false|0|no) printf '%s"poweredBy":false' "$sep"; sep=',' ;;
    true|1|yes) printf '%s"poweredBy":true' "$sep"; sep=',' ;;
  esac
  case "${BRAND_SUPPORT_URL:-}" in
    '') ;;
    off|false|none) printf '%s"supportUrl":""' "$sep" ;;
    *) printf '%s"supportUrl":"%s"' "$sep" "$(esc "$BRAND_SUPPORT_URL")" ;;
  esac
  printf '}\n'
} > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
echo "archlens: wrote branding.json for \"${BRAND_NAME:-archlens}\""
