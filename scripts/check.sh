#!/usr/bin/env bash
# The checks that must pass before a PR. Works from a fresh clone.
#   bash scripts/check.sh
# Runs every step, prints output only for failures, ends with a list of what
# failed, and exits nonzero if anything did.
# Left to CI: npm audit, because it needs the registry and can fail with no change here.
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
ROOT=$PWD
log=$(mktemp)
trap 'rm -f "$log"' EXIT
failed=()

# step <label> <dir> <command...>
step() {
  local label=$1 dir=$2
  shift 2
  if (cd "$ROOT/$dir" && "$@") >"$log" 2>&1; then
    echo "ok    $label"
  else
    echo "FAIL  $label"
    tail -n 60 "$log"
    failed+=("$label")
  fi
}

# Reinstall only when node_modules is missing or older than the lockfile.
install() {
  if [ ! -f "$ROOT/$1/node_modules/.package-lock.json" ] ||
    [ "$ROOT/$1/package-lock.json" -nt "$ROOT/$1/node_modules/.package-lock.json" ]; then
    step "install $1" "$1" npm ci --no-audit --no-fund
  fi
}

BE=RestaurantIQ/restaurantiq-backend
FE=RestaurantIQ/restaurantiq-frontend

step "docs" . node scripts/check-docs.mjs
install "$BE"
install "$FE"
step "backend typecheck" "$BE" npm run typecheck
step "backend lint" "$BE" npm run lint
step "backend tests" "$BE" npm test
step "frontend lint" "$FE" npm run lint
# The frontend build script runs tsc first, so this covers its typecheck too.
step "frontend build" "$FE" npm run build

if [ ${#failed[@]} -gt 0 ]; then
  echo
  echo "Failed:"
  printf '  - %s\n' "${failed[@]}"
  exit 1
fi
echo "All checks passed."
