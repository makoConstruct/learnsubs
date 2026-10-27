#!/usr/bin/env bash
# Runs a planned kernel-fixture run (guest root): run.sh <its directory on the host>, e.g.
# /var/lib/hermes-swarm/workspace/learnsubs-fixture/out/fx/smoke for plan.sh's --dir /work/out/fx/smoke.
# It clears whatever a run with the same number left (by name prefix: that run may have had more peers than this one),
# brings the run up (up.log), starts the host sampler (sample.py: host.jsonl, before.json, after.json; sample.log),
# probes every path and reads the shaping back (probe.sh: probe-{k}.json, qdisc-{k}-{dev}.json; probe.log), runs the
# bench (bench.log, and bench.json from the bench), saves each peer's interface counters (ifaces.txt), has the sampler
# finish (done), then judges the run (judge.sh: fixture.ts judge in the controller, which writes validity into
# bench.json; judge.log). On any exit it tears the run down (its down.sh, then the same clear by prefix).
# It exits with the bench's code, or else the judge's (non-zero: the judge failed, or a selftest's FAIL).
# INT or TERM: the bench (run in the background so the signal is handled at once, not after it) is stopped, then the
# run torn down as on any exit (130 / 143); further signals are ignored, so the teardown finishes.
set -euo pipefail
D=$(realpath "$1")
here=$(dirname "$(realpath "$0")")
r=$(jq -r .run "$D/topology.json")
[[ "$r" =~ ^[0-9]+$ ]] || { echo "run.sh: no run number in $D/topology.json" >&2; exit 2; }
x=lbfx$r
sampler= bench=

# One live run.sh per run number: clean below destroys every lbfx{r}- resource, which would wreck a live run with the
# same number (a selftest during a matrix lane, another session). /run/lbfx{r}.pid names the run.sh that holds it; a
# holder that is gone (kill -9) no longer counts, so the next run.sh takes over as before. The check and the claim are
# made under flock on /run/lbfx{r}.lock, held only for them (fd 9 is closed before anything starts, so no child holds it).
pidf=/run/$x.pid
exec 9> "/run/$x.lock"
flock -w 10 9 || { echo "run.sh: $x: /run/$x.lock still held after 10 s; not starting $D" >&2; exit 2; }
holder=$(cat "$pidf" 2>/dev/null || true) cmd=
if [[ "$holder" =~ ^[0-9]+$ ]] && [ "$holder" != $$ ]; then cmd=$(tr '\0' ' ' < "/proc/$holder/cmdline" 2>/dev/null || true); fi
if [[ "$cmd" == *run.sh* ]]; then
	echo "run.sh: $x is in use by run.sh pid $holder (${cmd:0:200}): not starting $D (use another --run)" >&2
	exit 2
fi
echo $$ > "$pidf"
exec 9>&-

# Every container, the control network, every netns and netns link named lbfx{r}-.
clean() {
	local c ns
	for c in $(docker ps -a --format '{{.Names}}' | grep -E "^$x-" || true); do docker rm -f "$c" >/dev/null 2>&1 || true; done
	docker network rm "$x-ctl" >/dev/null 2>&1 || true
	for ns in $(ip netns list | awk '{print $1}' | grep -E "^$x-" || true); do ip netns del "$ns" >/dev/null 2>&1 || true; done
	rm -f /run/netns/"$x"-* >/dev/null 2>&1 || true
}
teardown() {
	trap '' INT TERM
	# The bench: sh bench.sh and its docker exec here; the bench itself, in the controller, ends with the container below.
	if [ -n "$bench" ]; then pkill -TERM -P "$bench" >/dev/null 2>&1 || true; kill "$bench" >/dev/null 2>&1 || true; fi
	if [ -n "$sampler" ]; then kill "$sampler" >/dev/null 2>&1 || true; fi
	sh "$D/down.sh" >/dev/null 2>&1 || true
	clean
	chown -R 10000:10000 "$D" >/dev/null 2>&1 || true
	if [ "$(cat "$pidf" 2>/dev/null)" = $$ ]; then rm -f "$pidf"; fi
}

clean
rm -f "$D"/bench.json "$D"/done "$D"/before.json "$D"/after.json "$D"/host.jsonl "$D"/probe-*.json "$D"/qdisc-*.json "$D"/selftest*.json "$D"/*.log "$D"/ifaces.txt
trap teardown EXIT
# Once: a second signal (a queue's TERM and its process group's, together) arriving while the first's exit runs would
# exit again from inside the teardown and skip it.
signalled=0
on_signal() { [ "$signalled" -eq 0 ] || return 0; signalled=1; exit "$1"; }
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
if ! sh "$D/up.sh" > "$D/up.log" 2>&1; then
	echo "run.sh: up.sh failed ($D/up.log):" >&2
	tail -n 5 "$D/up.log" >&2
	exit 1
fi
python3 "$here/sample.py" "$D" 2> "$D/sample.log" &
sampler=$!
for _ in $(seq 300); do [ -e "$D/before.json" ] || ! kill -0 "$sampler" 2>/dev/null && break; sleep 0.1; done
[ -e "$D/before.json" ] || echo "run.sh: the sampler wrote no before.json ($D/sample.log)" >&2
sh "$D/probe.sh" > "$D/probe.log" 2>&1 || echo "run.sh: probe.sh exit $? ($D/probe.log)" >&2
rc=0
sh "$D/bench.sh" > "$D/bench.log" 2>&1 &
bench=$!
wait "$bench" || rc=$?
bench=
for c in $(jq -r '.peers[].container' "$D/topology.json"); do
	echo "== $c"
	docker exec "$c" cat /proc/net/dev || true
done > "$D/ifaces.txt" 2>&1
touch "$D/done"
wait "$sampler" || echo "run.sh: sample.py exit $? ($D/sample.log)" >&2
sampler=
chown -R 10000:10000 "$D"
jrc=0
sh "$D/judge.sh" 2>&1 | tee "$D/judge.log" || jrc=$?
echo "run.sh: $x bench exit $rc, judge exit $jrc ($D/bench.log, $D/judge.log)" >&2
if [ "$rc" -eq 0 ]; then rc=$jrc; fi
exit "$rc"
