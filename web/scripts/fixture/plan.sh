#!/usr/bin/env bash
# Plans a kernel-fixture run (guest root): scripts/fixture.ts plan in the bench image as uid 10000, which writes the
# run's topology.json, up.sh, down.sh, probe.sh and bench.sh into its --dir (as the containers see the workspace, under
# /work). Then scripts/fixture/run.sh runs them, given that directory on the host.
#   plan.sh --run 0 --cores 2-5 --ctl-core 1 --dir /work/out/fx/smoke --peers 'src@local[up=20,rtt=40] a@local[rtt=40]' \
#     -- --seconds 30 --mb 32 --bitrate 4
set -euo pipefail
F=/var/lib/hermes-swarm/workspace/learnsubs-fixture
run= prev=
for a in "$@"; do
	if [ "$a" = -- ]; then break; fi
	if [ "$prev" = --run ]; then run=$a; fi
	prev=$a
done
[[ "$run" =~ ^[0-9]+$ ]] || { echo 'plan.sh: needs --run R' >&2; exit 2; }
exec timeout 120 docker run --rm --name "lbfx$run-plan" --network none --memory 1g --pids-limit 256 --security-opt no-new-privileges \
	--user 10000:10000 -e HOME=/work/home -v "$F:/work" -w /work/web learnsubs-bench:local node --import tsx scripts/fixture.ts plan "$@"
