#!/usr/bin/env bash
# Curl end-to-end checks against a running server (docs/api.md):
#   BASE_URL=http://localhost:31280 ./e2e/smoke.sh
set -euo pipefail
BASE_URL="${BASE_URL:-http://localhost:31280}"
fail=0
check() { # name, condition result
  if [ "$2" = "0" ]; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi
}
hdr() { curl -sS -o /dev/null -D - "$@" | tr -d '\r'; }

# GET /api/healthz
body="$(curl -sS "$BASE_URL/api/healthz")"
code="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/api/healthz")"
check "healthz 200" "$([ "$code" = 200 ]; echo $?)"
check "healthz body ok:true" "$(grep -q '"ok":true' <<<"$body"; echo $?)"
check "healthz no-store" "$(hdr "$BASE_URL/api/healthz" | grep -qi '^cache-control: no-store'; echo $?)"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE_URL/api/healthz")"
check "healthz POST 405" "$([ "$code" = 405 ]; echo $?)"

# Unknown API path: JSON 404, never the SPA
code="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/api/does-not-exist")"
check "unknown api 404" "$([ "$code" = 404 ]; echo $?)"

# GET / : index.html, revalidated
h="$(hdr "$BASE_URL/")"
check "/ 200" "$(grep -q '^HTTP/[0-9.]* 200' <<<"$h"; echo $?)"
check "/ text/html" "$(grep -qi '^content-type: text/html' <<<"$h"; echo $?)"
check "/ no-cache" "$(grep -qi '^cache-control: no-cache' <<<"$h"; echo $?)"
index="$(curl -sS "$BASE_URL/")"

# Unknown client route: SPA fallback to the same index.html
spa="$(curl -sS "$BASE_URL/some/client/route")"
check "spa fallback serves index.html" "$([ "$spa" = "$index" ]; echo $?)"

# Missing file with an extension: 404, not HTML
code="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/assets/missing-file-0000.js")"
check "missing asset 404" "$([ "$code" = 404 ]; echo $?)"

# A hashed asset referenced by index.html: immutable
asset="$(grep -oE '/assets/[^"]+\.(js|css)' <<<"$index" | head -1 || true)"
if [ -n "$asset" ]; then
  h="$(hdr "$BASE_URL$asset")"
  check "asset $asset 200" "$(grep -q '^HTTP/[0-9.]* 200' <<<"$h"; echo $?)"
  check "asset immutable" "$(grep -qi '^cache-control: public, max-age=31536000, immutable' <<<"$h"; echo $?)"
fi

exit $fail
