#!/usr/bin/env bash
# Stop hook: if a prod target's sources changed since its last ./deploy, stop Claude once and tell it.
input=$(cat)
[[ $(jq -r '.stop_hook_active // false' <<<"$input") == true ]] && exit 0
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
status=$(./deploy --status 2>/dev/null) && exit 0
jq -n --arg s "$status" '{decision: "block", reason: ("Prod is behind the working tree (" + $s + "). Do not deploy: the user runs ./deploy. End your reply with one line saying which targets are stale and whether this turn'"'"'s changes are ready to deploy.")}'
