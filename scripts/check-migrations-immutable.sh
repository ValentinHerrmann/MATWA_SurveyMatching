#!/usr/bin/env bash
# Fails if a released migration or migration fixture was modified, renamed or deleted.
# Usage: scripts/check-migrations-immutable.sh <base-ref>   (e.g. origin/main)
set -euo pipefail
base="${1:-origin/main}"
if ! git rev-parse --verify --quiet "$base" >/dev/null; then
  echo "Base ref $base not found; skipping immutability check."
  exit 0
fi
bad=0
# Files that may legitimately change: the append-only registry, the lock (guarded by tests) and the snapshot.
allowed='^server/src/migrations/(index\.ts|migrations\.lock\.json|schema\.snapshot\.json)$'
while IFS=$'\t' read -r status path rest; do
  [[ -z "${status:-}" ]] && continue
  file="${rest:-$path}"
  if [[ "$status" != "A" && ! "$path" =~ $allowed ]]; then
    echo "::error file=$path::Released migration/fixture must not change ($status $path${rest:+ -> $rest}). Add a new migration instead."
    bad=1
  fi
done < <(git diff --name-status "$base"...HEAD -- server/src/migrations server/test/fixtures/db)
# The registry may only grow: no removed lines.
if git diff "$base"...HEAD -- server/src/migrations/index.ts | grep -E '^-[^-]' | grep -vE '^-export const migrations' >/dev/null; then
  echo "::error file=server/src/migrations/index.ts::Migration registry is append-only."
  bad=1
fi
exit $bad
