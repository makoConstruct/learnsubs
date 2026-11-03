// A kernel-fixture run's validity (design note §3 "Validity in the new backend"), from what the run left in its directory:
// probe-{k}.json (probe.sh: every path's one-way delay), qdisc-{k}-{dev}.json (the shaping as tc shows it), host.jsonl,
// before.json and after.json (scripts/fixture/sample.py: CPU, softirq, cgroup pressure, socket counters) and the pages'
// lag from the bench's bench.json. Pure: `fixture.ts judge` reads the files and writes the verdict.
import { invalid, wireBytes, type Quantiles } from './cowatch-bench-lib';
import { cpus, cpuset, PROBE, qdiscMismatches, qdiscs, type Topology } from './fixture-net';

/** A run past any of these is INVALID. probeOverMs: a path's one-way p50 over what was set (the probe checks the shaper's
 * configuration; its p99 tail is the Node receivers' timing on the run's shared cores, 22–36 ms against 20 in Task 6's
 * batch, Ruling R11, so it is reported, not judged; lateness during the run is softirq's and ksoftirqd's to show; the
 * selftest, on an idle pair, still holds A1's p99 to it); probeMinShare: of the packets the probe sends, fewer arrived;
 * softirq on any of the run's cores in any second (%); ksoftirqd on the run's cores in any second
 * (cores). psiSomeShare, rcvbufShare: lines (%) for a peer's cpu pressure and socket overflows; null: reported, not judged
 * (set from the starving-association batch, plan Task 6). lagPressurePct: a page's lag past LIMITS.lagP99Ms counts only
 * above this cpu pressure (%): below it the lag is the page's own long tasks, part of what's measured (2026-11-01: starved,
 * 83–102 ms at 27–30 %; a 10-core mesh run, 52–78 ms at 5.7 %). */
export const KERNEL_LIMITS = { probeOverMs: 2, probeMinShare: 0.9, softirqCorePct: 50, ksoftirqdCores: 0.05, lagPressurePct: 15,
	psiSomeShare: null as number | null, rcvbufShare: null as number | null };
export type KernelLimits = typeof KERNEL_LIMITS;

/** One second of sample.py: `t` (unix s); `soft`, softirq per core (key: the core's number) in % of that core;
 * `ksoftirqd`, the run's cores' ksoftirqd threads in cores; per container of the run its cgroup's counters as they stand
 * (cumulative: cpu.stat usage_usec and nr_throttled, cpu.pressure some total in µs) and `busiest`, its busiest thread over
 * that second as [comm, cores]. */
export type HostRow = { t: number; soft: Record<string, number>; ksoftirqd: number;
	containers: Record<string, { usageUs: number; throttled: number; psiSomeUs: number }>; busiest: Record<string, [string, number]> };
/** sample.py's before.json / after.json: per peer container its netns's Udp InDatagrams and RcvbufErrors; per modem netns
 * `tc -s -j qdisc show` (as tc printed it). */
export type Snapshot = { udp: Record<string, { in: number; rcvbufErrors: number }>; tc: Record<string, unknown> };
/** By receiver name: each sender's one-way p50 and p99 and how many probe packets arrived. */
export type ProbeResult = Record<string, { from: string; p50Ms: number; p99Ms: number; n: number }[]>;
/** busiestThread: over the run's seconds, the median and max of the container's busiest thread (cores), named after the
 * thread at the median second (Ruling R12: the max alone is the page load's second, not the transfer). */
export type PeerUse = { psiShare: number; rcvbufShare: number; busiestThread: { name: string; median: number; max: number } };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const fix = (x: number, d: number) => x.toFixed(d);

/** probe-{k}.json files (`files[k]`, as parsed; anything else is no rows) as a ProbeResult. Senders are by k. */
export function probeResult(t: Topology, files: Record<number, unknown>): ProbeResult {
	const name = new Map(t.peers.map((p) => [String(p.k), p.name]));
	return Object.fromEntries(t.peers.map((p) => {
		const f = files[p.k];
		const rows = isObj(f) ? Object.entries(f).flatMap(([k, v]) => {
			const from = name.get(k), row = isObj(v) ? v : {}, owd = isObj(row.owdMs) ? row.owdMs : {};
			return from && finite(row.n) && finite(owd.p50) && finite(owd.p99) ? [{ from, p50Ms: owd.p50, p99Ms: owd.p99, n: row.n }] : [];
		}) : [];
		return [p.name, rows];
	}));
}

/** The verdict on a kernel run, the report's lines, and per peer its cpu pressure (Δ cpu.pressure some ÷ the wall time
 * of its own samples), socket overflows (Δ RcvbufErrors ÷ Δ InDatagrams) as shares of 1, and its busiest thread's median
 * and max second.
 * Missing data (a probe, a cgroup, a socket count) is a reason naming the peer, never a throw. */
export function kernelValidity(i: { topology: Topology; pages: Record<string, Quantiles>; probe: ProbeResult; qdiscShown: Record<string, unknown>;
	host: HostRow[]; before: Snapshot; after: Snapshot; limits?: KernelLimits }): { valid: boolean; reasons: string[]; report: string[]; perPeer: Record<string, PeerUse> } {
	const { topology: t, limits: L = KERNEL_LIMITS } = i, reasons: string[] = [], report: string[] = ['validity (kernel fixture)'];
	const host = (Array.isArray(i.host) ? i.host : []).filter((r) => isObj(r) && finite(r.t));

	// The paths: each one-way p50 within probeOverMs of what was set (p99 reported).
	const seen: string[] = [], sent = Math.round(PROBE.seconds * PROBE.mbit * 1e6 / 8 / PROBE.size); // as probe.mjs sends them
	for (const { from, to, owdMs } of t.paths) {
		const got = (Array.isArray(i.probe?.[to]) ? i.probe[to] : []).find((r) => r?.from === from && r.n > 0);
		if (!got) { reasons.push(`no probe from ${from} to ${to}`); seen.push(`${from}→${to} none`); continue; }
		seen.push(`${from}→${to} ${fix(got.p50Ms, 1)}/${fix(got.p99Ms, 1)} (${owdMs}, ${got.n})`);
		if (got.n < L.probeMinShare * sent) { reasons.push(`${from}→${to} probe short: ${got.n} of ${sent} packets`); continue; }
		if (got.p50Ms > owdMs + L.probeOverMs) reasons.push(`${from}→${to} one-way p50 ${fix(got.p50Ms, 1)} ms > ${fix(owdMs, 1)} + ${L.probeOverMs} ms`);
	}
	report.push(`  probe one-way p50/p99 ms (set, packets): ${seen.join('  ')}`);

	// The shaping, read back.
	const want = qdiscs(t), mismatch = qdiscMismatches(want, isObj(i.qdiscShown) ? i.qdiscShown : {});
	reasons.push(...mismatch);
	report.push(`  shaping read back (tc): ${mismatch.length ? mismatch.join(', ') : `as set (${want.length} qdiscs)`}`);
	report.push(`  qdiscs during the run (tc -s, after − before: packets sent/dropped): ${qdiscStats(i.before, i.after) || 'none shown'}`);

	// Softirq on the run's cores, ksoftirqd.
	if (!host.length) reasons.push('no host samples');
	const cores = [...new Set([...cpus(t.cores), ...cpus(t.ctl.core)])].sort((a, b) => a - b);
	const softMax = cores.map((c) => Math.max(0, ...host.map((r) => (isObj(r.soft) && finite(r.soft[c]) ? r.soft[c] : 0))));
	cores.forEach((c, n) => { if (softMax[n] > L.softirqCorePct) reasons.push(`core ${c} softirq ${fix(softMax[n], 0)} % > ${L.softirqCorePct} %`); });
	const ks = host.map((r) => (finite(r.ksoftirqd) ? r.ksoftirqd : 0)), ksMax = Math.max(0, ...ks);
	if (ksMax > L.ksoftirqdCores) reasons.push(`ksoftirqd ${fix(ksMax, 2)} cores > ${L.ksoftirqdCores}`);
	report.push(`  softirq max % per core (the run's, ${host.length} s): ${cores.map((c, n) => `${c}: ${fix(softMax[n], 0)}`).join(', ')}; ` +
		`ksoftirqd max ${fix(ksMax, 2)} cores, mean ${fix(ks.reduce((a, b) => a + b, 0) / (ks.length || 1), 3)}`);

	// Per container: throttling, pressure, the busiest thread; per peer, socket overflows.
	const cg = (c: string) => host.map((r) => (isObj(r.containers) && isObj(r.containers[c]) ? { ...r.containers[c], t: r.t } : null))
		.filter((x): x is HostRow['containers'][string] & { t: number } => x !== null);
	/** The container's busiest thread per second: the nearest-rank median second (its thread names it) and the max. */
	const busiest = (c: string): PeerUse['busiestThread'] => {
		const s = host.map((r) => (isObj(r.busiest) ? r.busiest[c] : undefined))
			.filter((b): b is [string, number] => Array.isArray(b) && typeof b[0] === 'string' && finite(b[1])).sort((x, y) => x[1] - y[1]);
		const mid = s[Math.max(0, Math.ceil(s.length / 2) - 1)];
		return { name: mid?.[0] ?? '', median: mid?.[1] ?? 0, max: s.length ? s[s.length - 1][1] : 0 };
	};
	const thread = (b: PeerUse['busiestThread']) => `${b.name || '?'} median ${fix(b.median, 2)} max ${fix(b.max, 2)} cores`;
	/** Δ PSI some over the container's own samples' span (it may be missing from the first or last rows). */
	const pressure = (c: string) => {
		const s = cg(c).filter((x) => finite(x.psiSomeUs)), spanUs = s.length > 1 ? (s[s.length - 1].t - s[0].t) * 1e6 : 0;
		return spanUs > 0 ? (s[s.length - 1].psiSomeUs - s[0].psiSomeUs) / spanUs : 0;
	};
	const pct = (x: number, d: number) => `${fix(x * 100, d)} %`, line = (v: number | null) => (v === null ? 'no line yet' : `line ${v} %`);
	const perPeer: Record<string, PeerUse> = {}, peerLines: string[] = [];
	const unseen: string[] = [], uncounted: string[] = [], pressureReasons: string[] = [], overflowReasons: string[] = [];
	for (const p of t.peers) {
		const c = p.container, a = isObj(i.after?.udp) ? i.after.udp[c] : undefined, b = isObj(i.before?.udp) ? i.before.udp[c] : undefined;
		if (host.length && !cg(c).length) unseen.push(`no cgroup samples from ${p.name} (${c})`);
		const counted = isObj(a) && isObj(b) && finite(a.in) && finite(b.in) && finite(a.rcvbufErrors) && finite(b.rcvbufErrors);
		if (!counted) uncounted.push(`no socket counters from ${p.name} (${c})`);
		const dIn = counted ? a.in - b.in : 0, dErr = counted ? a.rcvbufErrors - b.rcvbufErrors : 0;
		const use: PeerUse = { psiShare: pressure(c), rcvbufShare: dIn > 0 ? dErr / dIn : 0, busiestThread: busiest(c) };
		perPeer[p.name] = use;
		if (L.psiSomeShare !== null && use.psiShare * 100 > L.psiSomeShare) pressureReasons.push(`${p.name} cpu pressure ${pct(use.psiShare, 1)} > ${L.psiSomeShare} %`);
		if (L.rcvbufShare !== null && use.rcvbufShare * 100 > L.rcvbufShare) overflowReasons.push(`${p.name} socket overflows ${pct(use.rcvbufShare, 3)} > ${L.rcvbufShare} %`);
		peerLines.push(`    ${p.name} ${c}: cpu pressure ${pct(use.psiShare, 1)}, socket overflows ${pct(use.rcvbufShare, 3)} (${dErr} of ${dIn}), ` +
			`busiest thread ${thread(use.busiestThread)}`);
	}
	reasons.push(...unseen, ...uncounted);
	peerLines.push(`    controller ${t.ctl.container}: cpu pressure ${pct(pressure(t.ctl.container), 1)}, busiest thread ${thread(busiest(t.ctl.container))}`);
	for (const c of [t.ctl.container, ...t.peers.map((p) => p.container)]) {
		const th = Math.max(0, ...cg(c).map((x) => (finite(x.throttled) ? x.throttled : 0)));
		if (th > 0) reasons.push(`${c} throttled ${th} times (a CFS quota?)`);
	}
	report.push(`  per peer: cpu pressure (cgroup PSI some, share of the run; ${line(L.psiSomeShare)}), socket overflows (RcvbufErrors, share of ` +
		`datagrams in; ${line(L.rcvbufShare)}), busiest thread (per second: median, max):`, ...peerLines);

	// The pages, as the bench judges them.
	const pages = isObj(i.pages) ? i.pages : {};
	const starved = Object.fromEntries(Object.entries(pages).filter(([n]) => !perPeer[n] || perPeer[n].psiShare * 100 > L.lagPressurePct));
	reasons.push(...invalid({ proxy: null, pages: starved, load: {} }), ...pressureReasons, ...overflowReasons);
	const ms = (x: number) => fix(x, x < 10 ? 1 : 0);
	report.push(`  page event-loop lag p99/max ms: ${Object.entries(pages).map(([n, q]) => `${n} ${ms(q.p99)}/${ms(q.max)}`).join('  ') || 'none'}`);
	return { valid: !reasons.length, reasons, report, perPeer };
}

/** Each modem's qdiscs (tc -s -j, after − before): "lbfx0-m0 mr tbf 41000/12" (packets sent/dropped). */
function qdiscStats(before: Snapshot, after: Snapshot): string {
	type Q = { kind?: unknown; dev?: unknown; packets?: unknown; drops?: unknown };
	const list = (s: Snapshot, ns: string): Q[] => {
		const l = isObj(s?.tc) ? s.tc[ns] : undefined;
		return Array.isArray(l) ? l.filter(isObj) : [];
	};
	const n = (x: unknown) => (finite(x) ? x : 0);
	return Object.keys(isObj(after?.tc) ? after.tc : {}).map((ns) => {
		const was = list(before, ns);
		const qs = list(after, ns).filter((q) => q.kind === 'netem' || q.kind === 'tbf').map((q) => {
			const b = was.find((x) => x.dev === q.dev && x.kind === q.kind);
			return `${q.dev} ${q.kind} ${n(q.packets) - n(b?.packets)}/${n(q.drops) - n(b?.drops)}`;
		});
		return `${ns} ${qs.join(' ')}`;
	}).join(', ');
}

/** What the selftest expects of a topology (design note §7, rtt 40 both ends, the source up 50 with a 100 ms queue): A1's
 * one-way p99 within probeOverMs of the path's delay; R1 received at the cap's payload rate (1200 B of 1242 on the wire,
 * 48.31 Mbit/s at 50) ± 2 %, with its one-way p50 the delay plus the full queue (120 ms) ± 2 ms. */
export function selftestVerdict(t: Topology, a1: unknown, r1: unknown, limits: KernelLimits = KERNEL_LIMITS): { pass: boolean; failed: string[]; lines: string[] } {
	const [src] = t.peers, owd = t.paths[0].owdMs;
	const rate = src.net.up * 1200 / wireBytes(1200), queued = owd + src.net.queue;
	const from = (f: unknown) => {
		const v = isObj(f) ? f[String(src.k)] : undefined, o = isObj(v) && isObj(v.owdMs) ? v.owdMs : {};
		return { mbit: isObj(v) && finite(v.mbit) ? v.mbit : NaN, p50: finite(o.p50) ? o.p50 : NaN, p99: finite(o.p99) ? o.p99 : NaN, n: isObj(v) && finite(v.n) ? v.n : 0 };
	};
	const A = from(a1), R = from(r1), failed: string[] = [];
	const ok = { A1: A.p99 <= owd + limits.probeOverMs, 'R1 rate': Math.abs(R.mbit - rate) <= 0.02 * rate, 'R1 delay': Math.abs(R.p50 - queued) <= 2 };
	for (const [k, v] of Object.entries(ok)) if (!v) failed.push(k);
	const lines = ['selftest (design note §7)',
		`  A1 one-way p99 ${fix(A.p99, 2)} ms (≤ ${owd} + ${limits.probeOverMs}), ${A.n} packets: ${ok.A1 ? 'ok' : 'FAIL'}`,
		`  R1 received ${fix(R.mbit, 2)} Mbit/s (${fix(rate, 2)} ± 2 %), ${R.n} packets: ${ok['R1 rate'] ? 'ok' : 'FAIL'}`,
		`  R1 one-way p50 ${fix(R.p50, 2)} ms (${queued} ± 2): ${ok['R1 delay'] ? 'ok' : 'FAIL'}`,
		failed.length ? `  FAIL: ${failed.join(', ')}` : '  PASS'];
	return { pass: !failed.length, failed, lines };
}

/** What a kernel run costs in cores (design note §4 and §7; Ruling R14): a page with the simulated player and its swarm
 * (Task 7's VM run, 2026-10-27: 0.4–0.6 cores per page at 6 Mbit/s, under pressure; the first plan's 0.15 starved the
 * mesh runs); each Mbit/s a page sends or receives (3 cores per 100 Mbit/s across sender and receivers); the controller
 * (bench, Playwright, Vite) on a core of its own. A page's 1.2 is the 0.5 measured with room for the tap and to spare: a
 * 6-peer run at 6 Mbit/s, with 5 viewers, is 10 cores (2026-11-01: with 8 cores for its pages, a mesh page's lag p99 still
 * went over 50 ms). */
export const CORE_COST = { page: 1.2, perMbit: 0.015, ctl: 1 };

/** A run's cores (the controller's included): ctl + Σ peers (page + perMbit × (in + out)), rounded up. `s[0]` is the source,
 * caps in Mbit/s, 0 uncapped. The source sends min(up, bitrate × viewers) and receives nothing; a viewer receives
 * min(down, 2 × bitrate), as it fills its read-ahead (Task 7's VM run: ~13.5 Mbit/s at a bitrate of 6, ~2.25×), and,
 * with at least one other viewer to pass it to, sends min(up, bitrate). */
export function coreBudget(s: { up: number; down: number }[], bitrate: number): number {
	const cap = (x: number) => x || Infinity, viewers = s.length - 1, many = viewers >= 2;
	const traffic = s.map((p, k) => (k === 0 ? Math.min(cap(p.up), bitrate * viewers)
		: Math.min(cap(p.down), 2 * bitrate) + (many ? Math.min(cap(p.up), bitrate) : 0)));
	const total = CORE_COST.ctl + traffic.reduce((sum, mbit) => sum + CORE_COST.page + CORE_COST.perMbit * mbit, 0);
	return Math.ceil(+total.toFixed(9)); // 10.000000000000002 is 10
}

/** Runs into lanes that run at once, each on its own cores (design note §4). A run whose budget is over the usable cores
 * is refused: it would run starved, so it doesn't run (and with fewer than 2 usable cores, a lane's least, every run is). The lane size L is the largest accepted budget (at least 2): ⌊usable
 * ÷ L⌋ lanes of consecutive usable cores, the first of each the controller's and the rest the peers', no more lanes than
 * runs; the runs are dealt round-robin by descending budget, and a lane runs its own one after another. `usable`: the cores
 * the runs may use (default 1–9). Core 0 is the guest's, so a list with it gives it to a controller, the lowest core being
 * the first lane's controller's, never to pages: a run of 10 cores (a lane of all of them) has the guest's core for its
 * controller and pages on 1–9. */
export function assignLanes(runs: { id: string; cores: number }[], usable: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9]): {
	lanes: { cores: string; ctlCore: string; runs: string[] }[]; refused: { id: string; cores: number }[] } {
	usable = [...new Set(usable)].sort((a, b) => a - b);
	const room = usable.length >= 2 ? usable.length : 0;
	const placed = (r: { cores: number }) => Number.isFinite(r.cores) && r.cores <= room; // a NaN budget is refused, not lost
	const fit = runs.filter(placed), refused = runs.filter((r) => !placed(r));
	const L = Math.max(2, ...fit.map((r) => r.cores)), count = Math.min(Math.floor(usable.length / L), fit.length);
	const lanes = Array.from({ length: count }, (_, n) => {
		const cores = usable.slice(n * L, (n + 1) * L);
		return { cores: cpuset(cores), ctlCore: String(cores[0]), runs: [] as string[] };
	});
	[...fit].sort((a, b) => b.cores - a.cores).forEach((r, n) => lanes[n % count].runs.push(r.id));
	return { lanes, refused };
}
