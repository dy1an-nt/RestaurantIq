#!/usr/bin/env bash
# Stop hook: in a cloud session, Claude may not finish while scripts/check.sh
# fails. Exit 2 sends it back with the output. Any other nonzero exit counts as
# a broken hook and lets it finish, so failures are always turned into 2.
#
# Local sessions skip this because hooks run outside the sandbox. After three
# failures in a row it lets Claude stop and says so. CI is the real gate.

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
input=$(cat)
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 2

# Nothing to check when the session changed nothing.
base=$(git rev-parse --verify -q origin/HEAD || git rev-parse --verify -q origin/main)
if [ -z "$(git status --porcelain)" ] && [ "$(git rev-parse HEAD)" = "$base" ]; then
  exit 0
fi

session=$(printf '%s' "$input" | jq -r '.session_id // "none"' 2>/dev/null | tr -cd 'A-Za-z0-9_-')
tries_file="/tmp/check-tries-${session:-none}"

if bash scripts/check.sh >&2; then
  rm -f "$tries_file"
  exit 0
fi

tries=$(( $(cat "$tries_file" 2>/dev/null || echo 0) + 1 ))
if [ "$tries" -ge 3 ]; then
  rm -f "$tries_file"
  echo '{"systemMessage": "scripts/check.sh still fails after three tries. This work is NOT passing."}'
  exit 0
fi
echo "$tries" > "$tries_file"
echo "Checks failed (try $tries of 3)."
exit 2
