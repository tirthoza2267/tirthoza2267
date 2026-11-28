#!/usr/bin/env bash
# Upload the prototype sample media into a running server (local dev or the live site).
#   bash scripts/seed-samples.sh http://127.0.0.1:8787 test-pass-123
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${1:?base url} PASSWORD=${2:?password}
TOKEN=$(curl -s -X POST "$URL/api/login" -H 'content-type: application/json' \
  --data "$(PASSWORD="$PASSWORD" python3 -c 'import json,os;print(json.dumps({"password":os.environ["PASSWORD"]}))')" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))')
[ -n "$TOKEN" ] || { echo "login failed"; exit 1; }
up() { curl -s -f -X PUT "$URL/api/upload?kind=$1&sample=1&name=$(basename "$2")" -H "authorization: Bearer $TOKEN" -H 'content-type: application/octet-stream' --data-binary "@$2" >/dev/null && echo "  uploaded $(basename "$2")"; }
up music public/samples/track1.mp3; up music public/samples/track2.mp3; up video public/samples/promo.mp4; up image public/samples/slide1.jpg
