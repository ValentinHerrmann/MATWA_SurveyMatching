#!/usr/bin/env bash
# VPS deploy entry point. Installed as /opt/matwa/deploy.sh and used as the SSH *forced command* of
# the GitHub deploy key, so that key can do nothing except the commands below:
#
#   deploy <version>   pull image ghcr.io/<repo>:<version>, restart, wait until healthy
#   status             print the running version and health
#
# Can also be run by hand on the VPS:  /opt/matwa/deploy.sh deploy 1.2.0
set -euo pipefail
umask 027

APP_DIR="${MATWA_DIR:-/opt/matwa}"
REPO="${MATWA_REPO:-ValentinHerrmann/MATWA_SurveyMatching}"
HEALTH_TIMEOUT="${MATWA_HEALTH_TIMEOUT:-180}"

# Forced command: arguments come from SSH_ORIGINAL_COMMAND; otherwise from the command line.
if [[ -n "${SSH_ORIGINAL_COMMAND:-}" ]]; then
  read -r -a args <<<"$SSH_ORIGINAL_COMMAND"
else
  args=("$@")
fi
cmd="${args[0]:-}"
version="${args[1]:-}"
if (( ${#args[@]} > 2 )); then echo "error: too many arguments" >&2; exit 2; fi

cd "$APP_DIR"
[[ -f .env ]] || { echo "error: $APP_DIR/.env missing (copy .env.example)" >&2; exit 1; }

env_get() { grep -E "^$1=" .env | tail -n1 | cut -d= -f2- || true; }
port="$(env_get HOST_PORT)"; port="${port:-3000}"

health() { curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/health" 2>/dev/null; }

case "$cmd" in
  status)
    echo "configured: $(env_get APP_VERSION)"
    echo "previous:   $(cat .previous-version 2>/dev/null || echo -)"
    echo "health:     $(health || echo 'unreachable')"
    ;;

  deploy)
    if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
      echo "error: invalid version '$version' (expected e.g. 1.2.0)" >&2; exit 2
    fi
    exec 9>"$APP_DIR/.deploy.lock"
    flock -n 9 || { echo "error: another deploy is running" >&2; exit 1; }

    echo "==> Fetching docker-compose.yml for v$version"
    curl -fsSL --max-time 30 "https://raw.githubusercontent.com/${REPO}/v${version}/docker-compose.yml" -o docker-compose.yml.new
    APP_VERSION="$version" docker compose -f docker-compose.yml.new --env-file .env config -q
    mv docker-compose.yml.new docker-compose.yml

    current="$(env_get APP_VERSION)"
    [[ -n "$current" && "$current" != "$version" ]] && echo "$current" > .previous-version
    if grep -qE '^APP_VERSION=' .env; then
      sed -i -E "s/^APP_VERSION=.*/APP_VERSION=${version}/" .env
    else
      echo "APP_VERSION=${version}" >> .env
    fi

    echo "==> Pulling image $version"
    docker compose pull --quiet
    echo "==> Starting (database migrations run automatically, with a backup first)"
    docker compose up -d --remove-orphans

    echo "==> Waiting for health (up to ${HEALTH_TIMEOUT}s)"
    deadline=$(( SECONDS + HEALTH_TIMEOUT ))
    while (( SECONDS < deadline )); do
      if h="$(health)" && grep -q "\"version\":\"${version}\"" <<<"$h"; then
        echo "==> Deployed $version: $h"
        docker image prune -f --filter "until=720h" >/dev/null 2>&1 || true
        exit 0
      fi
      sleep 3
    done
    echo "error: $version did not become healthy. Recent logs:" >&2
    docker compose logs --no-color --tail 100 app >&2 || true
    echo "Rollback: see docs/MIGRATIONS.md (\"Restoring a backup\"). Previous version: $(cat .previous-version 2>/dev/null || echo -)" >&2
    exit 1
    ;;

  *)
    echo "usage: deploy <version> | status" >&2
    exit 2
    ;;
esac
