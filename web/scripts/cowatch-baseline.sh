#!/usr/bin/env bash
# The star baseline for the watch-together bench: the deployed tree swarm (c3c7794) served from a scratch worktree, and
# this checkout's bench (scripts/cowatch-bench.ts) run against it with --tree. Everything runs under nice -n 10.
#
#   scripts/cowatch-baseline.sh [bench options]   prepare, serve on a free port, run the bench with --base, --port, --tree
#   scripts/cowatch-baseline.sh prepare           only make the worktree (once; it is kept) and link its node_modules
#                                                 and .env.local to the main checkout's web/
#   scripts/cowatch-baseline.sh serve <port>      only serve it on <port>, in the foreground (cowatch-matrix.ts does)
#
# BASELINE_DIR: where the worktree goes (default $TMPDIR/cowatch-baseline); BASELINE_REV: what it checks out (c3c7794).
# Remote pages (--remote) reach the baseline through the bench's reverse tunnel on the same port, which this passes.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
main_web=$(cd "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)/../web" && pwd)
dir=${BASELINE_DIR:-${TMPDIR:-/tmp}/cowatch-baseline}
dir=${dir%/}
rev=${BASELINE_REV:-c3c7794}

prepare() {
	if [ ! -e "$dir/web/package.json" ]; then
		mkdir -p "$(dirname "$dir")"
		git -C "$here" worktree add --detach "$dir" "$rev" >&2
	fi
	local at
	at=$(git -C "$dir" rev-parse HEAD)
	[ "$at" = "$(git -C "$here" rev-parse "$rev^{commit}")" ] || { echo "$dir is at $at, not $rev" >&2; exit 1; }
	ln -sfn "$main_web/node_modules" "$dir/web/node_modules"
	ln -sfn "$main_web/.env.local" "$dir/web/.env.local"
}
serve() {
	cd "$dir/web"
	exec nice -n 10 node node_modules/vite/bin/vite.js dev --host 127.0.0.1 --port "$1" --strictPort
}
free_port() {
	node -e "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })"
}

case "${1:-}" in
	prepare) prepare; echo "$dir/web"; exit ;;
	serve) prepare; serve "$2" ;;
esac

prepare
port=$(free_port)
(serve "$port") >/dev/null 2>&1 &
vite=$!
trap 'kill $vite 2>/dev/null || true' EXIT
for _ in $(seq 120); do
	curl -sf "http://127.0.0.1:$port/robots.txt" >/dev/null && break
	kill -0 $vite 2>/dev/null || { echo "the baseline's dev server exited" >&2; exit 1; }
	sleep 0.5
done
echo "baseline $rev served from $dir/web on port $port" >&2
cd "$here"
nice -n 10 node --import tsx scripts/cowatch-bench.ts --base "http://127.0.0.1:$port" --port "$port" --tree "$@"
