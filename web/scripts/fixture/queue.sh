#!/usr/bin/env bash
# Runs a planned matrix (guest root): queue.sh <its out directory on the host>, e.g.
# /var/lib/hermes-swarm/workspace/learnsubs-fixture/out/m for `plan.sh matrix --plan --out /work/out/m`.
# <out>/queue.txt has a line `lane <run directory on the host>` per run (scripts/cowatch-matrix.ts --backend kernel
# --plan). Each lane runs in the background, its runs one after another through run.sh (they share the lane's
# lbfx{lane}- names and cores), and the lanes at once on their own cores; then it waits for them all. Per lane,
# <out>/lane{n}.log: each run's start and end (UTC) and run.sh's output; per run, <run>/run.exit: run.sh's exit code.
# It exits 0 when every run did. Then `plan.sh matrix --report --out /work/out/m` builds the table.
# INT or TERM: each lane stops its run (TERM to its run.sh, which stops the bench and tears the run down), starts no
# other, and this waits for every lane's teardown before it exits (143), so nothing of the queue outlives it.
set -euo pipefail
[ $# -eq 1 ] || { echo 'usage: queue.sh <out directory on the host> (it holds queue.txt from cowatch-matrix.ts --backend kernel --plan)' >&2; exit 2; }
O=$(realpath "$1")
here=$(dirname "$(realpath "$0")")
Q=$O/queue.txt
[ -f "$Q" ] || { echo "queue.sh: no $Q (plan it first)" >&2; exit 2; }
bad=$(awk 'NF && (NF != 2 || $1 !~ /^[0-9]+$/) { print NR": "$0 }' "$Q")
[ -z "$bad" ] || { echo "queue.sh: lines of $Q that aren't \`lane dir\` with a numeric lane:" >&2; echo "$bad" >&2; exit 2; }
lanes=$(awk 'NF { print $1 }' "$Q" | sort -nu)

# One lane: its runs in order. TERM (from stop below) stops the current run and the lane after it.
lane() {
	local l=$1 D r rc bad=0 stopping=0 run=
	trap 'if [ "$stopping" -eq 0 ]; then stopping=1; if [ -n "$run" ]; then kill -TERM "$run" 2>/dev/null || true; fi; fi' TERM
	while read -r D; do
		[ "$stopping" -eq 0 ] || break
		r=$(jq -r .run "$D/topology.json" 2>/dev/null || true)
		if [ "$r" != "$l" ]; then echo "$(date -u +%FT%TZ) skip $D: its run is '$r', not lane $l"; bad=1; continue; fi
		echo "$(date -u +%FT%TZ) start $D"
		bash "$here/run.sh" "$D" < /dev/null &
		run=$!
		[ "$stopping" -eq 0 ] || kill -TERM "$run" 2>/dev/null || true # stopped before $run was known
		# wait returns early when the trap runs; wait again until run.sh has finished its teardown.
		rc=0
		wait "$run" || rc=$?
		while kill -0 "$run" 2>/dev/null; do rc=0; wait "$run" || rc=$?; done
		run=
		echo "$rc" > "$D/run.exit"
		echo "$(date -u +%FT%TZ) end $D exit $rc"
		[ "$rc" -eq 0 ] || bad=1
	done < <(awk -v l="$l" '$1 == l { print $2 }' "$Q")
	[ "$stopping" -eq 0 ] || { echo "$(date -u +%FT%TZ) stopped"; return 143; }
	return "$bad"
}

pids=()
stop() {
	trap '' INT TERM
	echo "queue.sh: stopping: each lane's run, then waiting for their teardown" >&2
	local p
	for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null || true; done
	for p in "${pids[@]}"; do while kill -0 "$p" 2>/dev/null; do wait "$p" || true; done; done
	echo "queue.sh: stopped" >&2
	exit 143
}
trap stop INT TERM
for l in $lanes; do
	lane "$l" > "$O/lane$l.log" 2>&1 &
	pids+=("$!")
	echo "queue.sh: lane $l: $(awk -v l="$l" '$1 == l' "$Q" | wc -l) runs ($O/lane$l.log)"
done
rc=0
for p in "${pids[@]}"; do wait "$p" || rc=1; done
echo "queue.sh: done, exit $rc"
exit "$rc"
