#!/usr/bin/env bash
# VPS deploy entry point, one copy per stack:
#   /opt/matwa/deploy.sh          production (DEPLOY_MODE unset or "production" in /opt/matwa/.env)
#   /opt/matwa-preview/deploy.sh  preview    (DEPLOY_MODE=preview in /opt/matwa-preview/.env)
# The stack directory is the directory this script lives in (override with MATWA_DIR). Each copy is the
# SSH *forced command* of its own GitHub deploy key, so a key can do nothing except the commands below,
# and only on its own stack:
#
#   deploy <version>   pull the image for <version>, restart, wait until healthy
#   status             print the running version and health
#   reset              preview only: stop the stack and delete its data (fresh database)
#
# Where docker-compose.yml comes from:
#   production: https://raw.githubusercontent.com/<repo>/v<version>/docker-compose.yml (the release tag);
#   preview:    standard input (the workflow pipes the PR's docker-compose.yml), since PR builds have no tag.
#
# Preview only: the preview database is shared by all PRs, so a PR without another PR's migration would
# refuse to start on it (DB_TOO_NEW / HASH_MISMATCH). In that case its data is wiped and the deploy retried.
#
# Can also be run by hand on the VPS:  /opt/matwa/deploy.sh deploy 1.2.0
set -euo pipefail
umask 027

APP_DIR="${MATWA_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)}"
REPO="${MATWA_REPO:-ValentinHerrmann/MATWA_UI}"
HEALTH_TIMEOUT="${MATWA_HEALTH_TIMEOUT:-180}"

# Forced command: arguments come from SSH_ORIGINAL_COMMAND; otherwise from the command line.
if [[ -n "${SSH_ORIGINAL_COMMAND:-}" ]]; then
  read -r -a args <<<"$SSH_ORIGINAL_COMMAND"
else
  args=("$@")
fi
cmd="${args[0]:-}"
version="${args[1]:-}"
if (( ${#args[@]} > 2 )); then
  printf 'error: too many arguments (%d):' "${#args[@]}" >&2; printf ' [%s]' "${args[@]}" >&2; echo >&2
  exit 2
fi

cd "$APP_DIR"
[[ -f .env ]] || { echo "error: $APP_DIR/.env missing (copy .env.example)" >&2; exit 1; }

env_get() { grep -E "^$1=" .env | tail -n1 | cut -d= -f2- || true; }
port="$(env_get HOST_PORT)"; port="${port:-3000}"
mode="$(env_get DEPLOY_MODE)"; mode="${mode:-production}"
[[ "$mode" == production || "$mode" == preview ]] || { echo "error: DEPLOY_MODE must be production or preview" >&2; exit 1; }

health() { curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/health" 2>/dev/null; }

lock() {
  exec 9>"$APP_DIR/.deploy.lock"
  flock -w 600 9 || { echo "error: another deploy is still running" >&2; exit 1; }
}

# Deletes everything in ./data from inside a container (the files belong to the container user, uid 1000).
wipe_data() {
  docker compose down --timeout 30 >/dev/null 2>&1 || true
  docker compose run --rm --no-deps --entrypoint sh app -c 'find /data -mindepth 1 -delete'
}

wait_healthy() {
  local deadline=$(( SECONDS + HEALTH_TIMEOUT )) h
  while (( SECONDS < deadline )); do
    if h="$(health)" && grep -q "\"version\":\"${version}\"" <<<"$h"; then
      echo "==> Deployed $version: $h"; return 0
    fi
    # A schema conflict never heals by waiting.
    if [[ "$mode" == preview ]] && docker compose logs --no-color --tail 50 app 2>/dev/null | grep -qE 'DB_TOO_NEW|HASH_MISMATCH'; then
      return 2
    fi
    sleep 3
  done
  return 1
}

case "$cmd" in
  status)
    echo "mode:       $mode"
    echo "configured: $(env_get APP_VERSION)"
    echo "previous:   $(cat .previous-version 2>/dev/null || echo -)"
    echo "health:     $(health || echo 'unreachable')"
    ;;

  reset)
    [[ "$mode" == preview ]] || { echo "error: reset is only allowed on the preview stack" >&2; exit 2; }
    lock
    echo "==> Deleting preview data"
    wipe_data
    echo "==> Done. The next deploy starts with an empty database."
    ;;

  deploy)
    if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
      echo "error: invalid version '$version' (expected e.g. 1.2.0)" >&2; exit 2
    fi
    # A PR build that reaches the production script (e.g. one deploy key shared by both stacks) is
    # handed to the preview stack, never deployed here. stdin (the compose file) passes through.
    if [[ "$mode" == production && "$version" == *-pr.* ]]; then
      preview_dir="${MATWA_PREVIEW_DIR:-${APP_DIR}-preview}"
      if [[ -x "$preview_dir/deploy.sh" ]] && grep -qE '^DEPLOY_MODE=preview$' "$preview_dir/.env" 2>/dev/null; then
        echo "==> $version is a preview build: handing over to $preview_dir"
        MATWA_DIR="$preview_dir" exec "$preview_dir/deploy.sh" deploy "$version"
      fi
      echo "error: $version is a preview (PR) build, but this is the production stack ($APP_DIR)" >&2
      echo "       and no preview stack with DEPLOY_MODE=preview was found at $preview_dir." >&2
      exit 2
    fi
    if [[ "$mode" == preview && "$version" != *-pr.* ]]; then
      echo "error: $version is not a preview (PR) build; this is the preview stack ($APP_DIR)." >&2
      exit 2
    fi
    if [[ "$mode" == preview ]]; then
      # Read the compose file before waiting for the lock, so the client is never left hanging on stdin.
      [[ ! -t 0 ]] || { echo "error: preview deploys read docker-compose.yml from standard input" >&2; exit 2; }
      head -c 1048576 > docker-compose.yml.new
      [[ -s docker-compose.yml.new ]] || { echo "error: no docker-compose.yml on standard input" >&2; exit 2; }
    fi
    lock

    if [[ "$mode" == production ]]; then
      echo "==> Fetching docker-compose.yml for v$version"
      curl -fsSL --max-time 30 "https://raw.githubusercontent.com/${REPO}/v${version}/docker-compose.yml" -o docker-compose.yml.new
    fi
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
    rc=0; wait_healthy || rc=$?
    if (( rc == 2 )); then
      echo "==> Preview database belongs to another PR's schema; wiping preview data and retrying"
      wipe_data
      docker compose up -d --remove-orphans
      rc=0; wait_healthy || rc=$?
    fi
    if (( rc == 0 )); then
      docker image prune -f --filter "until=720h" >/dev/null 2>&1 || true
      exit 0
    fi
    echo "error: $version did not become healthy. Recent logs:" >&2
    docker compose logs --no-color --tail 100 app >&2 || true
    if [[ "$mode" == production ]]; then
      echo "Rollback: see docs/MIGRATIONS.md (\"Restoring a backup\"). Previous version: $(cat .previous-version 2>/dev/null || echo -)" >&2
    fi
    exit 1
    ;;

  *)
    echo "usage: deploy <version> | status | reset (preview only)" >&2
    exit 2
    ;;
esac
