#!/usr/bin/env bash
# Stop hook: if a prod target has changes that aren't on origin/main (so CI hasn't deployed them), stop Claude once and tell it.
input=$(cat)
[[ $(jq -r '.stop_hook_active // false' <<<"$input") == true ]] && exit 0
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
status=$(./deploy --status 2>/dev/null)
(($? == 1)) || exit 0  # 0: nothing unpushed (or no origin/main to tell); anything else: the check itself failed
jq -n --arg s "$status" '{decision: "block", reason: ("Prod is behind (" + $s + "). CI deploys on push to main; do not deploy or push yourself. End your reply with one line saying which targets have changes not on main and whether this turn'"'"'s changes are ready to commit and push.")}'
