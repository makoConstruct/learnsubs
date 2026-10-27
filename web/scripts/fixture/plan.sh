#!/usr/bin/env bash
# Plans a kernel-fixture run (guest root): scripts/fixture.ts plan in the bench image as uid 10000, which writes the
# run's topology.json, up.sh, down.sh, probe.sh and bench.sh into its --dir (as the containers see the workspace, under
# /work). Then scripts/fixture/run.sh runs them, given that directory on the host.
#   plan.sh --run 0 --cores 2-5 --ctl-core 1 --dir /work/out/fx/smoke --peers 'src@local[up=20,rtt=40] a@local[rtt=40]' \
#     -- --seconds 30 --mb 32 --bitrate 4
# `plan.sh matrix …` runs scripts/cowatch-matrix.ts --backend kernel in the same way instead (its --plan, which writes
# every run's directory and queue.txt for queue.sh, or its --report), e.g.
#   plan.sh matrix --plan --out /work/out/m --only n1,n2,share3 --modes mesh,tree --seconds 120
set -euo pipefail
F=/var/lib/hermes-swarm/workspace/learnsubs-fixture
# The container is lbfx-plan, outside every run's lbfx{r}- names, which run.sh clears.
cli=(scripts/fixture.ts plan)
if [ "${1:-}" = matrix ]; then shift; cli=(scripts/cowatch-matrix.ts --backend kernel); fi
exec timeout 120 docker run --rm --init --name lbfx-plan --network none --memory 1g --pids-limit 256 --security-opt no-new-privileges \
	--user 10000:10000 -e HOME=/work/home -v "$F:/work" -w /work/web learnsubs-bench:local node --import tsx "${cli[@]}" "$@"
