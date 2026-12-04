#!/usr/bin/env bash
# Smoke-tests a built image: fresh DB migrates, health + SPA respond, runs as non-root,
# and SIGTERM shuts down cleanly with the WAL checkpointed.
# Usage: scripts/smoke-test-image.sh <image> [expected-version]
set -euo pipefail
image="$1"
expected="${2:-}"
name="smoke-$$"
data="$(mktemp -d)"
port=3999
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; sudo rm -rf "$data" 2>/dev/null || rm -rf "$data" || true; }
trap cleanup EXIT

sudo chown 1000:1000 "$data" 2>/dev/null || chmod 777 "$data"
docker run -d --name "$name" -p "127.0.0.1:${port}:3000" -v "$data:/data" \
  -e PUBLIC_ORIGIN="http://localhost:${port}" -e CREATION_KEY=smoke-creation-key-123 -e COOKIE_SECURE=false \
  "$image" >/dev/null

health=""
for _ in $(seq 1 60); do
  if health="$(curl -fs "localhost:${port}/api/health")"; then break; fi
  sleep 1
done
if [[ -z "$health" ]]; then
  echo "Container did not become healthy:"; docker logs "$name"; exit 1
fi
echo "health: $health"
if [[ -n "$expected" ]] && ! grep -q "\"version\":\"${expected}\"" <<<"$health"; then
  echo "Expected version $expected"; exit 1
fi
curl -fs "localhost:${port}/" | grep -q '<html' || { echo "SPA not served"; exit 1; }
curl -fs "localhost:${port}/s/doesnotexist" | grep -q '<html' || { echo "SPA fallback not served"; exit 1; }
user="$(docker inspect -f '{{.Config.User}}' "$name")"
[[ "$user" == "node" ]] || { echo "Image must run as 'node', got '$user'"; exit 1; }

docker stop -t 30 "$name" >/dev/null
docker logs "$name" 2>&1 | grep -q shutdown.done || { echo "No clean shutdown:"; docker logs "$name"; exit 1; }
if [[ -s "$data/app.db-wal" ]]; then echo "WAL not checkpointed on shutdown"; exit 1; fi
[[ -f "$data/app.db" ]] || { echo "Database not created"; exit 1; }
docker image ls "$image"
echo "smoke test: ok"
