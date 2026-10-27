#!/usr/bin/env bash
# Runs a planned kernel-fixture run (guest root): run.sh <its directory on the host>, e.g.
# /var/lib/hermes-swarm/workspace/learnsubs-fixture/out/fx/smoke for plan.sh's --dir /work/out/fx/smoke.
# It clears whatever a run with the same number left (by name prefix: that run may have had more peers than this one),
# brings the run up (up.log), probes it, runs the bench (bench.log, and bench.json from the bench), saves each peer's
# interface counters (ifaces.txt), and on any exit tears the run down (its down.sh, then the same clear by prefix).
# It exits with the bench's code.
set -euo pipefail
D=$(realpath "$1")
r=$(jq -r .run "$D/topology.json")
[[ "$r" =~ ^[0-9]+$ ]] || { echo "run.sh: no run number in $D/topology.json" >&2; exit 2; }
x=lbfx$r

# Every container, the control network, every netns and netns link named lbfx{r}-.
clean() {
	local c ns
	for c in $(docker ps -a --format '{{.Names}}' | grep -E "^$x-" || true); do docker rm -f "$c" >/dev/null 2>&1 || true; done
	docker network rm "$x-ctl" >/dev/null 2>&1 || true
	for ns in $(ip netns list | awk '{print $1}' | grep -E "^$x-" || true); do ip netns del "$ns" >/dev/null 2>&1 || true; done
	rm -f /run/netns/"$x"-* >/dev/null 2>&1 || true
}
teardown() {
	sh "$D/down.sh" >/dev/null 2>&1 || true
	clean
}

clean
trap teardown EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! sh "$D/up.sh" > "$D/up.log" 2>&1; then
	echo "run.sh: up.sh failed ($D/up.log):" >&2
	tail -n 5 "$D/up.log" >&2
	exit 1
fi
sh "$D/probe.sh"
rc=0
sh "$D/bench.sh" > "$D/bench.log" 2>&1 || rc=$?
for c in $(jq -r '.peers[].container' "$D/topology.json"); do
	echo "== $c"
	docker exec "$c" cat /proc/net/dev || true
done > "$D/ifaces.txt" 2>&1
echo "run.sh: $x bench exit $rc ($D/bench.log)" >&2
exit "$rc"
