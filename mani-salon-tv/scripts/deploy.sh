#!/usr/bin/env bash
# Deploy Mani Salon TV to Cloudflare (Workers free plan) and build the Samsung TV app.
#
#   CLOUDFLARE_API_TOKEN=... REMOTE_PASSWORD=... bash scripts/deploy.sh
#
# Steps: bundle pages -> deploy Worker + Durable Object -> set the remote password ->
# upload the prototype sample media through the app's own upload API -> build ManiSalonTV.wgt
# pointing at the live URL -> deploy again so /download/ManiSalonTV.wgt is served.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${REMOTE_PASSWORD:?Set REMOTE_PASSWORD (the phone remote password)}"

echo "== Bundling pages"
node scripts/bundle-static.mjs
npm run -s check:es5

echo "== Deploying Worker"
npx wrangler deploy 2>&1 | tee /tmp/mani-deploy.log | grep -v -i "proxy environment" || true
URL=$(grep -oE 'https://[a-zA-Z0-9.-]+\.workers\.dev' /tmp/mani-deploy.log | head -1)
[ -n "$URL" ] || { echo "Could not find the workers.dev URL in the deploy output"; exit 1; }
echo "Site: $URL"

echo "== Setting remote password"
printf '%s' "$REMOTE_PASSWORD" | npx wrangler secret put REMOTE_PASSWORD >/dev/null

echo "== Logging in"
for i in 1 2 3 4 5 6; do
  TOKEN=$(curl -s -X POST "$URL/api/login" -H 'content-type: application/json' \
    --data "$(python3 -c 'import json,os;print(json.dumps({"password":os.environ["REMOTE_PASSWORD"]}))')" \
    | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))') && [ -n "$TOKEN" ] && break
  echo "  waiting for the new secret to take effect..."; sleep 5
done
[ -n "$TOKEN" ] || { echo "Login failed after deploy"; exit 1; }

echo "== Uploading prototype media (samples)"
upload() { # kind file
  local kind=$1 f=$2 name
  name=$(basename "$f")
  curl -s -f -X PUT "$URL/api/upload?kind=$kind&sample=1&name=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$name")" \
    -H "authorization: Bearer $TOKEN" -H 'content-type: application/octet-stream' --data-binary "@$f" >/dev/null && echo "  $name"
}
upload music public/samples/track1.mp3
upload music public/samples/track2.mp3
upload video public/samples/promo.mp4
upload image public/samples/slide1.jpg

echo "== Building the Samsung TV app"
if [ -f tizen/logo.png ] && python3 -c 'import PIL' 2>/dev/null; then
  python3 scripts/make-icon.py tizen/logo.png tizen/icon.png
fi
mkdir -p public/download
node scripts/build-tizen.mjs --server "$URL" --out public/download/ManiSalonTV.wgt
node scripts/bundle-static.mjs --with-download >/dev/null
npx wrangler deploy 2>&1 | grep -E "Deployed|Current Version|workers.dev" || true

echo
echo "TV player preview : $URL/"
echo "Phone remote      : $URL/remote/"
echo "TV app package    : $URL/download/ManiSalonTV.wgt"
