# Cowatch kernel fixture (Phase A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the watch-together bench and matrix on the swarm VM with kernel link shaping (netns + netem/tbf), one
Chromium per peer namespace, the simulated player, per-run validity, and parallel lanes, with no rate scaling.

**Architecture:** A pure TypeScript renderer (`fixture-net.ts`) turns a run's peers into straight-line shell scripts
(`up.sh`, `down.sh`, `probe.sh`, `bench.sh`) and a `topology.json`. Guest root runs them through a thin `run.sh`; a
python sampler records host-side CPU, PSI and socket counters; the bench (`--backend kernel`) drives each peer's
Chromium over CDP from a controller container; `fixture.ts judge` merges everything into the run's validity. The
matrix plans runs into core-budgeted lanes that a host `queue.sh` executes, then reports.

**Tech Stack:** TypeScript (tsx, vitest, Playwright `connectOverCDP`), POSIX sh + bash, python3 (guest has no node),
iproute2 (`ip`, `tc`), nftables, Docker on the NixOS guest.

**Spec:** `docs/local-debugging/cowatch-fixture-design.md` (gitignored; §3, §4, §7, §9 Phase A). The proof of concept
it reports is in `/private/tmp/claude-501/-Users-jmz-git-learnsubs/d4542552-b1e3-4ae3-b8e7-e66c59608003/scratchpad/fixture/`
(`net.sh`, `fx.sh`, `fwd.mjs`, `probe.mjs`, `cpu.py`, `patch-bench.py`): read them before Tasks 3–5; this plan ports
them, it doesn't reinvent them.

## Global Constraints

- Work in a worktree on branch `feat/cowatch-kernel-fixture` (`.claude/worktrees/cowatch-fixture`). Commit per task.
  Never push and never touch `main`: the user pushes (pushing `web/scripts/**` deploys the web target, CLAUDE.md).
- No product code changes: nothing under `web/src/`, `web/convex/`. Only `web/scripts/` and gitignored docs.
- Link rates are wire rates on both backends: each UDP datagram counts its payload + 42 B (Ethernet 14 + IPv4 20 + UDP 8).
- Benches import app constants (`JOIN_BUFFER`, `PIECE`) and never copy them.
- Containers: image `learnsubs-bench:local`, uid `10000:10000`, `--security-opt no-new-privileges`, no added
  capabilities, no `--cpus`/CFS quotas (cpusets only), no privileged mode, no Docker socket mounts. Only guest root runs
  `ip`/`tc`/`nft`.
- VM: follow `/Users/jmz/hermes-work/2026-10/swarm-testing-handoff/CLAUDE-SWARM-TESTING.md` (the `swarm_ssh` transport,
  workspace `/var/lib/hermes-swarm/workspace/learnsubs-fixture/`, `git archive` exports only, no `.git`/env/keys). Name
  everything this creates `lbfx<run>-*`. Never touch `learnsubs-bench/` or other sessions' `lb-*` containers. Core 0
  stays for the guest; runs use cores 1–9.
- Test budget (memory: testing-cost): unit tests + `npm run check` per task; each VM verification below runs **once**;
  no reruns to chase differences inside noise. Task 6 has its own fixed budget.
- Naming per run `r` (0-based): netns `lbfx{r}-r` (router), `lbfx{r}-m{k}` (modems), `lbfx{r}-p{k}` (symlink to peer
  container's netns); containers `lbfx{r}-ctl`, `lbfx{r}-p{k}`; docker network `lbfx{r}-ctl`, subnet
  `172.31.{77+r}.0/24`, controller `.2`, peer k `.{10+k}`; data `10.77.{k}.2/24` (peer `data0`), `10.77.{k}.1` (modem
  `mp`), `10.78.{k}.2/24` (modem `mr`), `10.78.{k}.1` (router `r{k}`). At most 200 peers per run, 20 runs.

## Review Focus

1. **A run that dies half way** (bench crash, bad argument, Ctrl-C) must leave no `lbfx{r}-*` container, netns or
   network, and the next run with the same `r` must start cleanly even after a `kill -9`. → Task 4 test.
2. **Two runs at once** must share no name, subnet, core or RPS mask. → Task 3 test.
3. **A peer whose probe produced nothing** (container died, node error) must make the run INVALID with a reason naming
   the peer, never crash the judge. → Task 5 test.
4. **Two `nat=symmetric` peers** must be blocked both ways and nobody else blocked. → Task 3 test.
5. **A scenario too big for the VM** must be refused with its core budget printed, not run starved. → Task 7 test.

---

### Task 1: Wire rates in the proxy

**Files:**
- Modify: `web/scripts/cowatch-bench-lib.ts` (add constant + helper near `LIMITS`)
- Modify: `web/scripts/cowatch-bench.ts` (`shape()`, header doc of `--net`)
- Test: `web/scripts/cowatch-bench-lib.spec.ts`

**Interfaces:**
- Produces: `WIRE_OVERHEAD = 42`, `wireBytes(payload: number): number` (payload + 42).

- [ ] **Step 1: Write the failing test** in `cowatch-bench-lib.spec.ts`, `describe('wire rates')`:
  - `expect(wireBytes(1200)).toBe(1242)`
  - `expect(50 * 1200 / wireBytes(1200)).toBeCloseTo(48.31, 2)` (§7 R1: tbf at 50 delivered 48.31 Mbit/s of payload)
- [ ] **Step 2:** `cd web && npx vitest run scripts/cowatch-bench-lib.spec.ts` → FAIL (`wireBytes` not exported).
- [ ] **Step 3:** Implement in the lib, with a one-line doc comment saying links are wire rates on both backends. In
  `shape()`, both cap terms use `wireBytes(size) * 8` instead of `size * 8`. In the header's `--net` line add
  "(wire rates: each datagram counts 42 B of headers, as the kernel backend's tbf counts the frame)".
- [ ] **Step 4:** Run the spec → PASS; `npm run check` → 0 errors.
- [ ] **Step 5:** Commit `Cowatch bench: link caps are wire rates (42 B per datagram), as the kernel shaper counts them`.

### Task 2: Per-association rates in `--raw`

**Files:**
- Modify: `web/scripts/cowatch-bench.ts` (`Raw` type, `w.raw` in `peer()`, the per-second loop in `main()`, summary, JSON)
- Modify: `web/scripts/cowatch-bench-lib.ts`
- Test: `web/scripts/cowatch-bench-lib.spec.ts`

**Interfaces:**
- Produces (lib): `RAW_WINDOW = [10, 30] as const` (s of the run averaged, §7);
  `starving(mbit: Record<string, number>, share = 0.2): string[]` — ids whose rate is under `share` × the fastest
  other's; a lone association never starves.
- Produces (bench JSON): `raw: { associations: Record<string, { to: string; mbit: number; perSecond: number[]; pair: string | null }>; starving: string[] }`, id = the pc id (`${viewer}-${k}`).

- [ ] **Step 1: Failing tests:** `starving({ 'a-0': 3.1, 'b-0': 69.8 })` → `['a-0']` (C1); `starving({ 'a-0': 44.9, 'b-0': 39.3 })` → `[]` (C1b);
  `starving({ 'a-0': 0 })` → `[]`; `starving({ x: 10, y: 1.9, z: 50 })` → `['y']`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `starving`. In the page, `w.raw.perPc: Record<string, { got: number; sent: number }>`,
  counted where `got`/`sent` are now (receiver keys by `s.id`, sender by `id`). The bench reads every page's `perPc`
  each second in the existing sample loop and keeps per-id per-second received Mbit/s; at the end each receiving page
  reports its pc's selected candidate pair from `getStats` (`candidate-pair` with `nominated && state==='succeeded'`,
  as `local ip:port→remote ip:port`, null if none). `mbit` = mean of `perSecond` over `RAW_WINDOW` clipped to the run.
  Summary line: `raw associations (Mbit/s, 10–30 s): src→a-0 3.1, src→b-0 69.8; starving: a-0` (or `none`).
- [ ] **Step 4:** Spec → PASS; `npm run check`. One local run on the Mac:
  `node --import tsx scripts/cowatch-bench.ts --raw --seconds 15 --peers 'src@local[up=40,rtt=40] a@local b@local'`
  → the summary has two associations with rates and pairs. Don't rerun.
- [ ] **Step 5:** Commit `Cowatch bench --raw: each association's rate per second, its ICE pair, and which starve`.

### Task 3: The channel model as code (`fixture-net.ts`)

**Files:**
- Modify: `web/scripts/cowatch-bench-lib.ts` (move the bench's `Net`, `Spec`, `NET`, `net()` and peer parsing here)
- Modify: `web/scripts/cowatch-bench.ts` (import them; behaviour unchanged)
- Create: `web/scripts/fixture-net.ts`
- Test: `web/scripts/fixture-net.spec.ts`, `web/scripts/cowatch-bench-lib.spec.ts`

**Interfaces:**
- Produces (lib): `type Net = { rtt; loss; up; down; queue }` (numbers), `type Spec = { name; machine: 'local'|'remote'; source: boolean; nat: string | null; net: Net }`,
  `NET`, `parsePeers(peers: string, net?: string): Spec[]` (throws as the bench does today).
- Produces (`fixture-net.ts`):
  ```ts
  export type Layout = { run: number; cores: string; ctlCore: string; image: string; workspace: string; dir: string; seed: number };
  // dir: the run directory as the containers see it (under /work); the host path is workspace + dir.slice(5)
  export type Topology = { run: number; prefix: string; dir: string; cores: string; ctl: { container: string; ip: string; core: string };
    peers: { name: string; k: number; container: string; ctlIp: string; dataIp: string; cdp: string; net: Net; nat: string | null }[];
    paths: { from: string; to: string; owdMs: number }[] };   // src↔each viewer, both ways: (rtt_from + rtt_to) / 4
  export type Rendered = { topology: Topology; up: string; down: string; probe: string; bench: (args: string[]) => string };
  export function render(peers: Spec[], layout: Layout): Rendered;
  export function rpsMask(cores: string): string;            // '2-5' → '3c', '2-3,6' → '4c', '1-9' → '3fe'
  export type Qdisc = { netns: string; dev: 'mr' | 'mp'; delayMs: number; lossPct: number; rateMbit: number; limitB: number; burstB: number };
  export function qdiscs(t: Topology): Qdisc[];              // what up.sh sets, per modem and direction
  export function qdiscMismatches(want: Qdisc[], shown: Record<string, unknown>): string[];  // shown: `${netns}/${dev}` → `tc -j qdisc show dev` output
  ```
  Shaping values, from the PoC's `net.sh` (§3): per modem, `mr` egress = up, `mp` egress = down; root
  `netem delay {rtt/4}ms [loss {loss/2}%] limit 1000000 seed {seed*1000+k*2+(0 up|1 down)}`; when the rate is non-zero,
  child `tbf rate {R}mbit burst {max(R*125, 16000)} limit {max(R*125*queue, burst+3000)}` (bytes). RPS mask from the
  run's `cores` on every veth (`fxd{k}` before it moves into the peer, `mp`, `mr`, router `r{k}`). Router: ip_forward,
  routes per peer subnet; for each pair of `nat=symmetric` peers an nft `drop` both ways in `table inet lbfx`, chain
  `forward`. Docker and Chromium lines exactly as the PoC's `fx.sh` (`--force-webrtc-ip-handling-policy=default_public_and_private_interfaces`
  and the rest), peer containers on `--cpuset-cpus {cores}`, controller on `{ctlCore}`, peers mounting
  `{workspace}/web/scripts/fixture:/fx:ro`, controller mounting `{workspace}:/work`. Peer netns symlink:
  `ln -sfT /proc/$(docker inspect -f '{{.State.Pid}}' C)/ns/net /run/netns/lbfx{r}-p{k}`. The scripts are straight-line:
  no loops, no conditionals, `set -e` at the top (down.sh: no `-e`, each line `|| true`). `bench(args)` renders
  `docker exec {ctl} node --import tsx scripts/cowatch-bench.ts --backend kernel --topology {dir}/topology.json {args quoted} --json {dir}/bench.json`.
  `probe` renders the delay probe (Task 5 fills its lines; here it is `true`).

- [ ] **Step 1: Failing tests** (`fixture-net.spec.ts`), with `layout = { run: 0, cores: '2-5', ctlCore: '1', image: 'learnsubs-bench:local', workspace: '/w', dir: '/work/out/x', seed: 1 }`:
  - `parsePeers('src@local[up=100,rtt=40] a@local[rtt=40]')` → names, `source` true for the first, `net.up` 100, `queue` 100 (default).
  - `qdiscs(render(parsePeers('src@local[up=50,rtt=40,queue=100] a@local[down=30,rtt=40,queue=50,loss=2]'), layout).topology)`:
    src `mr` = `{ delayMs: 10, lossPct: 0, rateMbit: 50, burstB: 16000, limitB: 625000 }`; a `mp` = `{ delayMs: 10, lossPct: 1, rateMbit: 30, limitB: 187500 }`; src `mp` rate 0.
  - At 400 Mbit/s the burst is 50000 B (1 ms at the rate).
  - `paths`: src→a and a→src, `owdMs` 20 for rtt 40 both; 60 for src rtt 200, a rtt 40.
  - `rpsMask('2-5') === '3c'`, `rpsMask('2-3,6') === '4c'`, `rpsMask('1-9') === '3fe'`; every `rps_cpus` line in `up` uses `3c`.
  - Review Focus 2: runs 0 and 1 (`cores '2-5'` / `'6-9'`): the sets of `lbfx…` names and `172.31.` subnets in their `up` scripts don't intersect.
  - Review Focus 4: peers `src a[nat=symmetric] b[nat=symmetric] c`: `up` has exactly two `drop` rules, `10.77.1.0/24`→`10.77.2.0/24` and back; with only `a` symmetric, none.
  - `up` contains no `for `, `if `, `while ` (straight-line); `down` removes every container, the network, every netns and symlink of the run.
  - `qdiscMismatches(qdiscs(t), shownFromTcJson)` is `[]` for a `tc -j` sample matching it, and names `lbfx0-m0/mr rate 40 ≠ 50` when the rate differs. Take one real `tc -j qdisc show dev mr` output from the VM (Task 4) as the fixture; until then, the shape iproute2 documents (`[{kind:'netem',options:{delay:{delay:0.01},...}},{kind:'tbf',options:{rate:6250000,burst:16000,limit:625000}}]`), and fix the parser to the real one in Task 4.
- [ ] **Step 2:** `npx vitest run scripts/fixture-net.spec.ts scripts/cowatch-bench-lib.spec.ts` → FAIL.
- [ ] **Step 3:** Move the parsing into the lib (the bench imports it; its tests stay green), implement `fixture-net.ts`.
- [ ] **Step 4:** Specs → PASS; `npm run check` → 0 errors.
- [ ] **Step 5:** Commit `Cowatch fixture: a run's links rendered as straight-line ip/tc/nft scripts (kernel backend)`.

### Task 4: The kernel backend in the bench, and running one scenario on the VM

**Files:**
- Modify: `web/scripts/cowatch-bench.ts` (options, `start()`, `peer()` call site, `watchLoad()`, `validity()`, JSON)
- Create: `web/scripts/fixture.ts` (CLI: `plan`), `web/scripts/fixture/run.sh`, `web/scripts/fixture/plan.sh`, `web/scripts/fixture/fwd.mjs` (the PoC's)

**Interfaces:**
- Consumes: `render`, `Layout`, `Topology` (Task 3); `parsePeers` (lib).
- Produces: bench options `--backend proxy|kernel` (default `proxy`), `--topology <file>`; bench JSON gains `backend`.
  CLI `node --import tsx scripts/fixture.ts plan --run R --cores C --ctl-core K --dir /work/… --peers "…" [--seed 1] -- <bench args>`
  writes `topology.json`, `up.sh`, `down.sh`, `probe.sh`, `bench.sh` into `dir`. Host: `scripts/fixture/plan.sh <same args>`
  (one `docker run --rm` of the image doing the above as uid 10000) and `scripts/fixture/run.sh <host run dir>`.

- [ ] **Step 1: Bench.** `--backend kernel` requires `--topology`, rejects `--remote`, `--calibrate` and peers not on
  `local`, and requires the topology's peer names to equal `--peers`'. With it: `impaired` is false (no proxy, no
  `IMPAIR`), Vite listens on `0.0.0.0`, each peer's browser is `chromium.connectOverCDP('http://' + p.cdp)` (30 s
  `until`, error names the peer), `watchLoad()` and `cpu()` are skipped (the load average stays for the proxy backend
  only, §3), and `validity()` judges pages' lag alone (the judge adds the rest). Header doc: two lines for the options,
  pointing at `scripts/fixture/run.sh`. `npm run check` → 0 errors; one proxy-backend run on the Mac
  (`--peers 'src@local[up=20,rtt=40] a@local' --seconds 30 --mb 32 --bitrate 4`) still VALID.
- [ ] **Step 2: `fixture.ts plan`** with `parseArgs`; layout `image` `learnsubs-bench:local`, `workspace`
  `/var/lib/hermes-swarm/workspace/learnsubs-fixture`. `plan.sh` and `run.sh` are bash with `set -euo pipefail`.
  `run.sh D`: `sh D/down.sh` first (Review Focus 1: a stale run is cleared), `trap 'sh D/down.sh >/dev/null 2>&1' EXIT INT TERM`,
  `sh D/up.sh > D/up.log 2>&1`, `sh D/probe.sh`, `sh D/bench.sh > D/bench.log 2>&1` (its exit code kept and returned).
- [ ] **Step 3: Sync to the VM** (once per code change, from the worktree, committed state):
  `git archive --format=tar HEAD web learnsubs/langs themes | swarm_ssh 'tar -x -C /var/lib/hermes-swarm/workspace/learnsubs-fixture && chown -R 10000:10000 /var/lib/hermes-swarm/workspace/learnsubs-fixture/web/scripts'`.
  The PoC copy there already has Linux `node_modules`; if `package-lock.json` changed since, run `npm ci` in the image as
  the handoff says.
- [ ] **Step 4: Smoke run, once.** `plan.sh --run 0 --cores 2-5 --ctl-core 1 --dir /work/out/fx/smoke --peers 'src@local[up=20,rtt=40] a@local[rtt=40]' -- --seconds 30 --mb 32 --bitrate 4`,
  then `run.sh …/out/fx/smoke`. Pass if: bench exit 0, `a` started, page lag VALID; `docker exec lbfx0-p1 cat /proc/net/dev`
  (taken by `run.sh` before down) shows ≥ 32 MiB received on `data0` and < 5 MiB on `eth0`; after it, `ip netns list`
  and `docker ps -a` show no `lbfx0-`. If `tc` rejects netem `seed`, drop it from the renderer and its test, and say so
  in the docs task. Save one `tc -j qdisc show dev mr` output into the Task 3 spec as its fixture and fix
  `qdiscMismatches` to it.
- [ ] **Step 5: Review Focus 1.** `run.sh` with a bench argument the bench rejects (`-- --bitrate x`) exits non-zero and
  leaves no `lbfx0-` netns/container; then start `run.sh` on the smoke dir, `kill -9` it during the bench, run `run.sh`
  on it again: it completes. Once each.
- [ ] **Step 6:** Commit `Cowatch bench: a kernel backend (one Chromium per network namespace, driven over CDP) and the VM runner`.

### Task 5: Probe, sampler, judge and selftest

**Files:**
- Create: `web/scripts/fixture/probe.mjs` (the PoC's, plus a sender id), `web/scripts/fixture/sample.py` (from the PoC's `cpu.py`),
  `web/scripts/fixture-validity.ts`
- Modify: `web/scripts/fixture-net.ts` (`probe` lines, a `judge` line), `web/scripts/fixture.ts` (`judge`, `selftest`), `web/scripts/fixture/run.sh`
- Test: `web/scripts/fixture-validity.spec.ts`, `web/scripts/fixture-net.spec.ts`

**Interfaces:**
- Consumes: `Topology`, `qdiscs`, `qdiscMismatches` (Task 3).
- Produces (`fixture-validity.ts`):
  ```ts
  export const KERNEL_LIMITS = { probeOverMs: 2, softirqCorePct: 50, ksoftirqdCores: 0.05,
    psiSomeShare: null as number | null, rcvbufShare: null as number | null };   // null: reported, not judged (set in Task 6)
  export type HostRow = { t: number; soft: Record<string, number>; ksoftirqd: number;            // soft: per core '%'
    containers: Record<string, { usageUs: number; throttled: number; psiSomeUs: number }>; busiest: Record<string, [string, number]> };
  export type Snapshot = { udp: Record<string, { in: number; rcvbufErrors: number }>; tc: Record<string, unknown> };
  export type ProbeResult = Record<string, { from: string; p99Ms: number; n: number }[]>;   // by receiver
  export function kernelValidity(i: { topology: Topology; pages: Record<string, Quantiles>; probe: ProbeResult;
    qdiscShown: Record<string, unknown>; host: HostRow[]; before: Snapshot; after: Snapshot }): { valid: boolean; reasons: string[]; report: string[];
    perPeer: Record<string, { psiShare: number; rcvbufShare: number; busiestThread: [string, number] }> };
  ```
  Reasons (exact forms): `a→src one-way p99 22.9 ms > 20.0 + 2 ms`; `no probe from a to src`;
  `lbfx0-m0/mr rate 40 ≠ 50` (from `qdiscMismatches`); `core 3 softirq 61 % > 50 %`; `ksoftirqd 0.08 cores > 0.05`;
  `lbfx0-p1 throttled 12 times (a CFS quota?)`; `a event-loop lag p99 63 ms > 50 ms`; when set,
  `a cpu pressure 14.0 % > {line} %` and `a socket overflows 0.020 % > {line} %`. Softirq counts the run's cores
  (`cores` + `ctl.core`) only. `psiShare` = Δ`psiSomeUs` ÷ run wall time; `rcvbufShare` = ΔRcvbufErrors ÷ ΔInDatagrams.
- `probe.mjs`: packets `[seq u32][t u64 ns][from u8]`; `recv <port> <seconds>` prints per-`from` owd quantiles;
  `send <host> <port> <mbit> <seconds> <size> <from>`. Probe at 0.16 Mbit/s, 200 B, 1 s (100 packets/s: under any
  cap the matrix uses, so no queueing; tbf's 16 kB burst covers it). `probe.sh`: src receives from every viewer and every
  viewer from src, all in parallel; writes `probe-{k}.json` and `qdisc-{k}-{dev}.json` (`tc -j qdisc show`).
- `sample.py <host run dir>`: every second appends a `HostRow` to `host.jsonl` (paths as the PoC's `cpu.py`: `/proc/stat`,
  `/sys/fs/cgroup/system.slice/docker-{id}.scope/{cpu.stat,cpu.pressure}`, ksoftirqd threads; `busiest` per container =
  its busiest thread over that second from `cgroup.procs` → `/proc/{pid}/task/*/stat`, as `[comm, cores]`); writes
  `before.json` at start and `after.json` when `D/done` exists (per peer `ip netns exec lbfx{r}-p{k} cat /proc/net/snmp`
  Udp row; per modem `tc -s -j qdisc show`), then exits. `run.sh`: sampler in the background before the probe, `touch D/done`
  after the bench, wait for it, then `docker exec {ctl} node --import tsx scripts/fixture.ts judge {dir}`, which
  writes `validity` into `bench.json` (`{ valid, reasons, pages, kernel: { perPeer, report } }`) and prints the report and
  `VALID` / `INVALID: …` as the bench does.
- `fixture.ts selftest`: `plan` with `--selftest` renders a 2-peer run `src@local[up=50,rtt=40,queue=100] a@local[rtt=40]`
  whose `bench.sh` instead runs: A1 (0.16 Mbit/s, 200 B, 5 s) and R1 (80 Mbit/s offered, 1200 B, 5 s) src→a. `judge --selftest`
  passes if A1 p99 ≤ 20 + 2 ms, R1 received 48.31 Mbit/s ± 2 %, R1 owd p50 120 ± 2 ms (§7). Once per machine and kernel.

- [ ] **Step 1: Failing tests** (`fixture-validity.spec.ts`) built from one hand-written healthy input (2 peers, rtt 40):
  healthy → `valid` true, `reasons` []; then one test per reason above, each mutating one field and expecting exactly that
  string; Review Focus 3: `probe` missing src's row for `a` → `no probe from a to src`, no throw; with
  `psiSomeShare`/`rcvbufShare` null, a peer at 30 % pressure is reported in `perPeer` but gives no reason; with them set
  to 10/0.01 it does. `fixture-net.spec.ts`: `probe` has one receiver per peer and one sender per path, rate `0.16`, size `200`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `fixture-validity.ts`, the scripts, `judge` and `selftest`.
- [ ] **Step 4:** Specs → PASS; `npm run check`; `python3 -m py_compile web/scripts/fixture/sample.py`.
- [ ] **Step 5: On the VM, once each:** sync (Task 4 step 3); selftest → PASS with its three numbers printed; the smoke
  run of Task 4 again → `VALID`, with every peer's pressure, socket overflows and busiest thread in the report.
- [ ] **Step 6:** Commit `Cowatch fixture: per-run validity for the kernel backend (probes, softirq, cgroup pressure, socket overflows) and a selftest`.

### Task 6: The starving association (design note §7, §9 step 1)

**Files:** none in the repo, except `KERNEL_LIMITS` in `web/scripts/fixture-validity.ts` and its spec. The batch script
lives in the VM run directory; results go in the design note (Task 8).

**Budget, fixed:** one batch of 15 runs, at most two follow-up batches of 5. No other runs.

- [ ] **Step 1: Batch.** `--raw --seconds 30`, 2 viewers, rtt 40, `src` capped `up=100` or uncapped; peers
  `src@local[up=100,rtt=40] a@local[rtt=40] b@local[rtt=40]` (and without `up=100`). Kernel: run 0, peers on cores
  `2-7`, controller `1`. Proxy: one container on cores `1-7` (the PoC's P1 command, `cowatch-bench.ts --raw` with the same
  peers). Order interleaved: kernel-cap, kernel-uncap, proxy, ×5. Collect per run: `raw.associations`/`starving`, the
  source container's busiest thread per second, every peer's socket overflows, every qdisc's drops.
- [ ] **Step 2: Decide by the rule fixed in §9** (a run starves if one association averages < 20 % of the other over 10–30 s):
  - similar starving rate on both backends and a source thread at ≥ 95 % of a core → Chromium's sender behaviour; no
    fixture change;
  - kernel only, with loss on the path (overflows or drops) → follow-up batch A: receivers' share of cores doubled
    (peers on `2-9`, controller `1`); if still starving, batch B: tbf burst 10 ms (`FX` renderer option, not kept unless
    it fixes it);
  - kernel only, no loss anywhere → one batch with RPS off on the veths, then stop;
  - unresolved → stop; the `starving` line in the `--raw` summary is the warning.
- [ ] **Step 3: Set the lines.** For PSI and socket overflows separately: if every starving or otherwise suspect run is
  above every healthy run, set the `KERNEL_LIMITS` line halfway between the worst healthy and the best starving run, and
  add a spec case at that line; otherwise leave it `null` (reported only) and say why.
- [ ] **Step 4:** `npm run check`, specs → PASS. Commit `Cowatch fixture: validity lines from the starving-association batch`.

### Task 7: The matrix on the kernel backend

**Files:**
- Modify: `web/scripts/cowatch-matrix.ts` (options, `main()`, `table()`), `web/scripts/fixture-validity.ts`
- Create: `web/scripts/fixture/queue.sh`
- Test: `web/scripts/fixture-validity.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export const CORE_COST = { page: 0.15, perMbit: 0.015, ctl: 1 };  // §7: a page with the simulated player ≈ 0.45 − 0.30 decode;
                                                                   // 3 cores per 100 Mbit/s across sender and receivers
  export function coreBudget(s: { up: number; down: number }[], bitrate: number): number;  // s[0] the source; 0 = uncapped
  export function assignLanes(runs: { id: string; cores: number }[], usable?: number[]): {
    lanes: { cores: string; ctlCore: string; runs: string[] }[]; refused: { id: string; cores: number }[] };
  ```
  `coreBudget` = `ctl` + Σ peers (`page` + `perMbit` × (in + out)): source out = min(up, bitrate × viewers), in 0; a
  viewer in = min(down, bitrate), out = min(up, bitrate) when there are ≥ 2 viewers, else 0 (uncapped = ∞); rounded up.
  `assignLanes`: `usable` defaults to cores 1–9; runs over `usable.length` cores are refused; lane size L = the largest
  accepted budget (at least 2); floor(9 / L) lanes of consecutive cores, the first core of each the controller's, the
  rest the peers'; runs dealt round-robin by descending budget.
  Matrix options: `--backend kernel --plan` (renders every scenario × mode into `<out>/<scenario>-<mode>/` with
  `render` and the lane's cores, run index = lane index, factor 1, no calibration; writes `<out>/queue.txt`, one
  `lane rundir` per line, and prints each scenario's budget, refusing as above) and `--backend kernel --report`
  (reads each run's `bench.json`, writes `results.json`/`results.md` with a `backend` column). It rejects `--remote`,
  `--baseline` and `--calibrate` with the kernel backend.
  `queue.sh <host out dir>`: per lane in the background, its runs in order through `run.sh`; `wait`.

- [ ] **Step 1: Failing tests:** n1 (`[{up:20,down:0},{up:0,down:0}]`, bitrate 6) → 2; n5 (src up 30, 5 viewers up 10,
  bitrate 6) → 4 (0.6 + 5 × 0.33 + 1 = 3.25); `assignLanes([{id:'a',cores:2},{id:'b',cores:2},{id:'c',cores:4}])` →
  2 lanes `1-4` (ctl `1`) running `['c', 'b']` and `5-8` (ctl `5`) running `['a']`; Review Focus 5: a run of 12 cores is in
  `refused`, not in a lane.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Specs → PASS; `npm run check`.
- [ ] **Step 5: On the VM, once:** sync; plan `--only n1,n2,share3 --modes mesh,tree --seconds 120` in a throwaway
  container; `queue.sh`; report. Pass if every run has `backend kernel`, factor 1, and a validity verdict; lanes ran
  in parallel (timestamps overlap). Print m30's budget: if it fits, run m30 mesh once; if refused, report the number
  and don't run it.
- [ ] **Step 6:** Commit `Cowatch matrix: the kernel backend (no scaling; runs in core-budgeted lanes on the VM)`.

### Task 8: Docs

**Files:** `docs/local-debugging/cowatch-bench.md`, `docs/local-debugging/cowatch-fixture-design.md` (both gitignored: no commit).

- [ ] **Step 1:** `cowatch-bench.md`: a "Kernel backend (swarm VM)" section: sync, `plan.sh`/`run.sh`, `selftest`,
  matrix `--plan`/`queue.sh`/`--report`, what validity checks and its lines, cleanup (`down.sh`), and the test budget.
- [ ] **Step 2:** Design note: Task 6's table and decision in §7; §3 "batch files" → straight-line scripts; §4: a run's
  peers share its cpuset (controller on its own core) instead of per-peer cpusets; the `CORE_COST` budget and m30's
  number; `seed` support; anything the VM runs contradicted.
- [ ] **Step 3:** Tell the user the branch is ready to review, merge and push (web target; CI runs the tests).
