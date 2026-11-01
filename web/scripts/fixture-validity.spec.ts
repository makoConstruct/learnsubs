import { describe, expect, it } from 'vitest';
import { parsePeers, type Quantiles } from './cowatch-bench-lib';
import { render, type Layout } from './fixture-net';
import { assignLanes, coreBudget, KERNEL_LIMITS, kernelValidity, probeResult, selftestVerdict, type HostRow, type ProbeResult, type Snapshot } from './fixture-validity';

const layout: Layout = { run: 0, cores: '2-5', ctlCore: '1', image: 'learnsubs-bench:local', workspace: '/w', dir: '/work/out/x', seed: 1 };
/** Two peers, rtt 40 each (one way 20 ms both ways), the source's uplink capped at 50 with a 100 ms queue. */
const topology = render(parsePeers('src@local[up=50,rtt=40,queue=100] a@local[rtt=40]'), layout).topology;

// What the VM's tc prints (`tc -raw -j qdisc show dev …`, iproute2 7.0.0) for what up.sh sets on these peers.
const netem = { kind: 'netem', handle: '1:', root: true, options: { limit: 1000000, delay: { delay: 0.01, jitter: 0, correlation: 0 }, seed: 1000, ecn: false, gap: 0 } };
const tbf50 = { kind: 'tbf', handle: '10:', parent: '1:1', options: { rate: 6250000, burst: 16000, burst_raw: '9c40', lat: 97440, limit: 625000 } };

type Input = Parameters<typeof kernelValidity>[0];
/** A healthy 30 s run: every probe at 20.4–20.6 ms, the shaping as set, softirq a few % on every core, no ksoftirqd,
 * no throttling, pressure 0.1 % (src) and 0.5 % (a), no socket overflows, the pages' lag a few ms. */
function healthy(): Input {
	const rows: HostRow[] = Array.from({ length: 31 }, (_, i) => ({
		t: 1000 + i,
		soft: Object.fromEntries(Array.from({ length: 10 }, (_, c) => [String(c), 3])),
		ksoftirqd: 0.01,
		containers: {
			'lbfx0-ctl': { usageUs: i * 400_000, throttled: 0, psiSomeUs: i * 2_000 },
			'lbfx0-p0': { usageUs: i * 900_000, throttled: 0, psiSomeUs: i * 1_000 },
			'lbfx0-p1': { usageUs: i * 700_000, throttled: 0, psiSomeUs: i * 5_000 }
		},
		busiest: { 'lbfx0-ctl': ['node', 0.3], 'lbfx0-p0': ['chromium', i === 12 ? 0.82 : 0.5], 'lbfx0-p1': ['Chrome_ChildIOT', 0.4] }
	}));
	const tc = {};
	const before: Snapshot = { udp: { 'lbfx0-p0': { in: 100, rcvbufErrors: 0 }, 'lbfx0-p1': { in: 100, rcvbufErrors: 3 } }, tc };
	const after: Snapshot = { udp: { 'lbfx0-p0': { in: 10_100, rcvbufErrors: 0 }, 'lbfx0-p1': { in: 40_100, rcvbufErrors: 3 } }, tc };
	const lag = (p99: number): Quantiles => ({ n: 300, p50: 1.2, p99, max: p99 + 10 });
	return {
		topology,
		pages: { src: lag(3.6), a: lag(3.0) },
		probe: { src: [{ from: 'a', p50Ms: 20.4, p99Ms: 20.6, n: 100 }], a: [{ from: 'src', p50Ms: 20.4, p99Ms: 20.5, n: 100 }] },
		qdiscShown: { 'lbfx0-m0/mr': [netem, tbf50], 'lbfx0-m0/mp': [netem], 'lbfx0-m1/mr': [netem], 'lbfx0-m1/mp': [netem] },
		host: rows, before, after
	};
}
const reasons = (i: Input) => kernelValidity(i).reasons;

describe('kernel validity: a healthy run', () => {
	it('is VALID, with nothing to say', () => {
		const v = kernelValidity(healthy());
		expect(v.reasons).toEqual([]);
		expect(v.valid).toBe(true);
	});
	it('reports every peer: its cpu pressure and socket overflows as shares, its busiest thread\'s median and max second', () => {
		const { perPeer } = kernelValidity(healthy());
		expect(Object.keys(perPeer)).toEqual(['src', 'a']);
		expect(perPeer.src.psiShare).toBeCloseTo(0.001, 6);    // 30 ms stalled in 30 s
		expect(perPeer.a.psiShare).toBeCloseTo(0.005, 6);
		expect(perPeer.src.rcvbufShare).toBe(0);
		expect(perPeer.src.busiestThread).toEqual({ name: 'chromium', median: 0.5, max: 0.82 });
		expect(perPeer.a.busiestThread).toEqual({ name: 'Chrome_ChildIOT', median: 0.4, max: 0.4 });
	});
	it('the busiest thread is named after the median second, not the page load\'s peak', () => {
		const i = healthy();
		i.host.forEach((r, n) => { r.busiest['lbfx0-p0'] = n < 3 ? ['chromium', 1.0] : ['ThreadPoolForeg', [0.3, 0.35, 0.4][n % 3]]; });
		expect(kernelValidity(i).perPeer.src.busiestThread).toEqual({ name: 'ThreadPoolForeg', median: 0.35, max: 1.0 });
	});
	it('the report names each measure, each peer and its container', () => {
		const report = kernelValidity(healthy()).report.join('\n');
		for (const s of ['src→a 20.4/20.5', 'a→src 20.4/20.6', 'src lbfx0-p0', 'a lbfx0-p1', 'chromium median 0.50 max 0.82', 'ksoftirqd', 'lbfx0-ctl']) expect(report).toContain(s);
	});
});

describe('kernel validity: each reason, alone', () => {
	it('a path whose one-way p50 is over what was set by more than 2 ms', () => {
		const i = healthy();
		i.probe.src[0] = { from: 'a', p50Ms: 22.9, p99Ms: 23.5, n: 100 };
		expect(reasons(i)).toEqual(['a→src one-way p50 22.9 ms > 20.0 + 2 ms']);
		i.probe.src[0].p50Ms = 22;
		expect(reasons(i)).toEqual([]);
	});
	it('a long p99 tail alone (the receivers\' timing on shared cores, Ruling R11) is reported, not a reason', () => {
		const i = healthy();
		i.probe.src[0].p99Ms = 35.7;
		const v = kernelValidity(i);
		expect(v.reasons).toEqual([]);
		expect(v.report.join('\n')).toContain('a→src 20.4/35.7');
	});
	it('a peer whose probe produced nothing (Review Focus 3): named, INVALID, no throw', () => {
		const i = healthy();
		i.probe.src = [];
		const v = kernelValidity(i);
		expect(v.reasons).toEqual(['no probe from a to src']);
		expect(v.valid).toBe(false);
	});
	it('a short probe (under 90 % of the packets it sends): named as short, not judged on its p50', () => {
		const i = healthy();
		i.probe.src[0] = { from: 'a', p50Ms: 25, p99Ms: 25, n: 12 };
		expect(reasons(i)).toEqual(['a→src probe short: 12 of 100 packets']);
		i.probe.src[0] = { from: 'a', p50Ms: 20.4, p99Ms: 20.6, n: 90 };
		expect(reasons(i)).toEqual([]);
		i.probe.src[0].n = 89;
		expect(reasons(i)).toEqual(['a→src probe short: 89 of 100 packets']);
	});
	it('a receiver with no probe file at all, or no packets: every path into it', () => {
		const i = healthy();
		delete (i.probe as Partial<ProbeResult>).a;
		expect(reasons(i)).toEqual(['no probe from src to a']);
		const j = healthy();
		j.probe.a[0].n = 0;
		expect(reasons(j)).toEqual(['no probe from src to a']);
	});
	it('the shaping not as set (qdiscMismatches)', () => {
		const i = healthy();
		i.qdiscShown['lbfx0-m0/mr'] = [netem, { ...tbf50, options: { ...tbf50.options, rate: 5000000, limit: 625000 } }];
		expect(reasons(i)).toEqual(['lbfx0-m0/mr rate 40 ≠ 50']);
	});
	it('softirq over 50 % on one of the run\'s cores, in any second', () => {
		const i = healthy();
		i.host[7].soft['3'] = 61;
		expect(reasons(i)).toEqual(['core 3 softirq 61 % > 50 %']);
	});
	it('softirq counts the run\'s cores only: its peers\' and its controller\'s', () => {
		const i = healthy();
		i.host[7].soft['7'] = 90;
		i.host[8].soft['0'] = 90;
		expect(reasons(i)).toEqual([]);
		i.host[9].soft['1'] = 55;
		expect(reasons(i)).toEqual(['core 1 softirq 55 % > 50 %']);
	});
	it('ksoftirqd over 0.05 cores in any second', () => {
		const i = healthy();
		i.host[20].ksoftirqd = 0.08;
		expect(reasons(i)).toEqual(['ksoftirqd 0.08 cores > 0.05']);
	});
	it('a throttled container', () => {
		const i = healthy();
		for (const r of i.host.slice(10)) r.containers['lbfx0-p1'].throttled = 12;
		expect(reasons(i)).toEqual(['lbfx0-p1 throttled 12 times (a CFS quota?)']);
	});
	it('a page\'s event-loop lag, under cpu pressure; without it the lag is the page\'s own', () => {
		const i = healthy();
		i.pages.a = { n: 300, p50: 2, p99: 63, max: 80 };
		expect(reasons(i)).toEqual([]);
		i.host.forEach((r, n) => { r.containers['lbfx0-p1'].psiSomeUs = n * 300_000; });
		expect(reasons(i)).toEqual(['a event-loop lag p99 63 ms > 50 ms']);
	});
});

describe('kernel validity: cpu pressure and socket overflows', () => {
	/** a at 30 % pressure (9 s stalled in 30 s) and 0.020 % socket overflows (8 of 40 000 datagrams). */
	function pressed(): Input {
		const i = healthy();
		i.host.forEach((r, n) => { r.containers['lbfx0-p1'].psiSomeUs = n * 300_000; });
		i.after.udp['lbfx0-p1'] = { in: 40_100, rcvbufErrors: 11 };
		return i;
	}
	it('with no line (null), reported in perPeer, no reason', () => {
		expect(KERNEL_LIMITS.psiSomeShare).toBeNull();
		expect(KERNEL_LIMITS.rcvbufShare).toBeNull();
		const v = kernelValidity(pressed());
		expect(v.reasons).toEqual([]);
		expect(v.perPeer.a.psiShare).toBeCloseTo(0.3, 6);
		expect(v.perPeer.a.rcvbufShare).toBeCloseTo(0.0002, 9);
		expect(v.report.join('\n')).toContain('30.0 %');
	});
	it('with lines (in %), each over its line is a reason', () => {
		const limits = { ...KERNEL_LIMITS, psiSomeShare: 10, rcvbufShare: 0.01 };
		expect(kernelValidity({ ...pressed(), limits }).reasons).toEqual(['a cpu pressure 30.0 % > 10 %', 'a socket overflows 0.020 % > 0.01 %']);
		expect(kernelValidity({ ...healthy(), limits }).reasons).toEqual([]);
	});
	it('a container missing from the first or last rows: its pressure over its own samples\' span', () => {
		const i = healthy();
		// a stalled 5 ms per second, but sampled only from the 11th second: 100 ms in its own 20 s, 0.5 %.
		for (const r of i.host.slice(0, 10)) delete (r.containers as Partial<HostRow['containers']>)['lbfx0-p1'];
		expect(kernelValidity(i).perPeer.a.psiShare).toBeCloseTo(0.005, 6);
		for (const r of i.host.slice(25)) delete (r.containers as Partial<HostRow['containers']>)['lbfx0-p1'];
		expect(kernelValidity(i).perPeer.a.psiShare).toBeCloseTo(0.005, 6);
	});
	it('no datagrams in: no overflow share (0), not a division by zero', () => {
		const i = healthy();
		i.after.udp['lbfx0-p1'] = { ...i.before.udp['lbfx0-p1'] };
		expect(kernelValidity(i).perPeer.a.rcvbufShare).toBe(0);
	});
});

describe('kernel validity: missing host data is named, never thrown', () => {
	it('no host samples', () => {
		expect(reasons({ ...healthy(), host: [] })).toEqual(['no host samples']);
	});
	it('a peer the sampler never saw, or whose sockets it never read', () => {
		const i = healthy();
		for (const r of i.host) delete (r.containers as Partial<HostRow['containers']>)['lbfx0-p1'];
		delete (i.after.udp as Partial<Snapshot['udp']>)['lbfx0-p0'];
		const v = kernelValidity(i);
		expect(v.reasons).toEqual(['no cgroup samples from a (lbfx0-p1)', 'no socket counters from src (lbfx0-p0)']);
		expect(v.perPeer.a.psiShare).toBe(0);
		expect(v.perPeer.src.rcvbufShare).toBe(0);
	});
	it('garbage where rows should be', () => {
		const i = healthy();
		i.host = [{} as HostRow, ...i.host.slice(0, 3), { t: 'x' } as unknown as HostRow];
		expect(() => kernelValidity(i)).not.toThrow();
	});
});

describe('probe files to ProbeResult', () => {
	// probe-{k}.json: the receiver's per-sender (by k) one-way delay, as probe.mjs prints it.
	const file = (p99: number, n = 100) => ({ n, lost: 0, reorder: 0, mbit: 0.16, owdMs: { min: 20.1, p50: 20.3, p99, max: p99 + 0.2 } });
	it('by receiver name, each sender by name', () => {
		expect(probeResult(topology, { 0: { 1: file(20.6) }, 1: { 0: file(20.5) } })).toEqual({
			src: [{ from: 'a', p50Ms: 20.3, p99Ms: 20.6, n: 100 }], a: [{ from: 'src', p50Ms: 20.3, p99Ms: 20.5, n: 100 }]
		});
	});
	it('a missing or broken file is no rows, never a throw', () => {
		expect(probeResult(topology, { 0: 'garbage', 1: undefined })).toEqual({ src: [], a: [] });
		expect(probeResult(topology, { 0: { 9: file(20), 1: { n: 'x' } } })).toEqual({ src: [], a: [] });
	});
});

describe('the selftest (§7: A1, R1 from src to a)', () => {
	const st = render(parsePeers('src@local[up=50,rtt=40,queue=100] a@local[rtt=40]'), layout).topology;
	const recv = (mbit: number, p50: number, p99: number) => ({ 0: { n: 1000, lost: 0, reorder: 0, mbit, owdMs: { min: p50 - 0.3, p50, p99, max: p99 + 1 } } });
	it('passes on the PoC\'s numbers', () => {
		const v = selftestVerdict(st, recv(0.16, 20.42, 20.84), recv(48.31, 119.97, 120.14));
		expect(v.pass).toBe(true);
		expect(v.lines.join('\n')).toContain('A1 one-way p99 20.84 ms (≤ 20 + 2)');
		expect(v.lines.join('\n')).toContain('R1 received 48.31 Mbit/s (48.31 ± 2 %)');
		expect(v.lines.join('\n')).toContain('R1 one-way p50 119.97 ms (120 ± 2)');
	});
	it('fails on each, by name', () => {
		expect(selftestVerdict(st, recv(0.16, 20.4, 22.5), recv(48.31, 120, 120.2)).failed).toEqual(['A1']);
		expect(selftestVerdict(st, recv(0.16, 20.4, 20.8), recv(50, 120, 120.2)).failed).toEqual(['R1 rate']);
		expect(selftestVerdict(st, recv(0.16, 20.4, 20.8), recv(48.31, 117.5, 120.2)).failed).toEqual(['R1 delay']);
		expect(selftestVerdict(st, undefined, 'x').failed).toEqual(['A1', 'R1 rate', 'R1 delay']);
	});
});

describe('a run\'s core budget (a page 1.2 cores, a viewer fills at up to 2 × the bitrate)', () => {
	const viewers = (n: number, up: number) => Array.from({ length: n }, () => ({ up, down: 0 }));
	it('n1: src sends 6 (1.2 + 0.09), the viewer fills at 12 (1.2 + 0.18); 1 + 1.29 + 1.38 = 3.67 → 4', () => {
		expect(coreBudget([{ up: 20, down: 0 }, { up: 0, down: 0 }], 6)).toBe(4);
	});
	it('n5, 6 peers: src up 30 sends 30 (1.65), each viewer gets 12 and passes on 6 (1.47); 1 + 1.65 + 5 × 1.47 = 10', () => {
		expect(coreBudget([{ up: 30, down: 0 }, ...viewers(5, 10)], 6)).toBe(10);
	});
	it('n2 (1 + 1.38 + 2 × 1.47 = 5.32 → 6) and share3 (1 + 1.47 + 3 × 1.47 = 6.88 → 7), as the matrix plans them', () => {
		expect(coreBudget([{ up: 20, down: 0 }, ...viewers(2, 20)], 6)).toBe(6);
		expect(coreBudget([{ up: 30, down: 0 }, ...viewers(3, 30)], 6)).toBe(7);
	});
	it('a viewer\'s own caps bound what it gets and passes on; a lone viewer passes nothing on', () => {
		// src out min(4, 12) = 4; each viewer in min(3, 12) = 3, out min(2, 6) = 2: 1 + 1.26 + 2 × 1.275 = 4.81
		expect(coreBudget([{ up: 4, down: 0 }, { up: 2, down: 3 }, { up: 2, down: 3 }], 6)).toBe(5);
		// uncapped: src out 6, the viewer in 12 and out 0, whatever its up: 3.67
		expect(coreBudget([{ up: 0, down: 0 }, { up: 100, down: 0 }], 6)).toBe(4);
	});
	it('a sum that is a whole number in decimal stays that number (float noise isn\'t a core)', () => {
		// n5 again: in floats, 1 + 1.65 + 5 × 1.47 can come to a little over 10
		expect(coreBudget([{ up: 30, down: 0 }, ...viewers(5, 10)], 6)).toBe(10);
	});
});

describe('lanes (runs at once on disjoint cores, the first of each the controller\'s)', () => {
	it('lane size is the largest budget: two lanes of 4, runs dealt by descending budget', () => {
		expect(assignLanes([{ id: 'a', cores: 2 }, { id: 'b', cores: 2 }, { id: 'c', cores: 4 }])).toEqual({
			lanes: [{ cores: '1-4', ctlCore: '1', runs: ['c', 'b'] }, { cores: '5-8', ctlCore: '5', runs: ['a'] }], refused: []
		});
	});
	it('three lanes of 3 for runs of 2 and 3 cores', () => {
		const runs = ['n1', 'n2', 'share3'].flatMap((s) => ['mesh', 'tree'].map((m) => ({ id: `${s}-${m}`, cores: s === 'share3' ? 3 : 2 })));
		expect(assignLanes(runs).lanes).toEqual([
			{ cores: '1-3', ctlCore: '1', runs: ['share3-mesh', 'n1-tree'] },
			{ cores: '4-6', ctlCore: '4', runs: ['share3-tree', 'n2-mesh'] },
			{ cores: '7-9', ctlCore: '7', runs: ['n1-mesh', 'n2-tree'] }
		]);
	});
	it('the matrix\'s n1, n2, share3 at their budgets (3, 4, 5): one lane of 5, largest first', () => {
		const budget = { n1: 3, n2: 4, share3: 5 };
		const runs = (['n1', 'n2', 'share3'] as const).flatMap((s) => ['mesh', 'tree'].map((m) => ({ id: `${s}-${m}`, cores: budget[s] })));
		expect(assignLanes(runs)).toEqual({ lanes: [{ cores: '1-5', ctlCore: '1',
			runs: ['share3-mesh', 'share3-tree', 'n2-mesh', 'n2-tree', 'n1-mesh', 'n1-tree'] }], refused: [] });
	});
	it('Review Focus 5: a run over the usable cores is refused, not run starved in a lane, and doesn\'t set the lane size', () => {
		const { lanes, refused } = assignLanes([{ id: 'm30', cores: 12 }, { id: 'n1', cores: 2 }]);
		expect(refused).toEqual([{ id: 'm30', cores: 12 }]);
		expect(lanes).toEqual([{ cores: '1-2', ctlCore: '1', runs: ['n1'] }]);
		expect(lanes.flatMap((l) => l.runs)).not.toContain('m30');
		expect(assignLanes([{ id: 'big', cores: 10 }])).toEqual({ lanes: [], refused: [{ id: 'big', cores: 10 }] });
	});
	it('at least 2 cores a lane; no more lanes than runs; 9 cores is the most a run may have', () => {
		expect(assignLanes([{ id: 'a', cores: 1 }]).lanes).toEqual([{ cores: '1-2', ctlCore: '1', runs: ['a'] }]);
		expect(assignLanes([{ id: 'a', cores: 9 }, { id: 'b', cores: 9 }])).toEqual({ lanes: [{ cores: '1-9', ctlCore: '1', runs: ['a', 'b'] }], refused: [] });
	});
	it('other usable cores (R4: those another session doesn\'t hold); core 0 only ever a controller\'s', () => {
		expect(assignLanes([{ id: 'a', cores: 2 }, { id: 'b', cores: 2 }], [4, 5, 6, 8, 9]).lanes).toEqual([
			{ cores: '4-5', ctlCore: '4', runs: ['a'] }, { cores: '6,8', ctlCore: '6', runs: ['b'] }
		]);
		expect(assignLanes([{ id: 'a', cores: 3 }], [4, 5]).refused).toEqual([{ id: 'a', cores: 3 }]);
		expect(assignLanes([{ id: 'a', cores: 10 }], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]).lanes).toEqual([{ cores: '0-9', ctlCore: '0', runs: ['a'] }]);
	});
	it('runs it can\'t place (fewer usable cores than a lane\'s 2, or none) are refused, never a throw', () => {
		expect(assignLanes([{ id: 'a', cores: 1 }], [5])).toEqual({ lanes: [], refused: [{ id: 'a', cores: 1 }] });
		expect(assignLanes([{ id: 'a', cores: 1 }, { id: 'b', cores: 3 }], [])).toEqual({ lanes: [], refused: [{ id: 'a', cores: 1 }, { id: 'b', cores: 3 }] });
		expect(assignLanes([])).toEqual({ lanes: [], refused: [] });
	});
	it('a budget that isn\'t a number (NaN, ∞) is refused, not dropped from both lanes and refused', () => {
		expect(assignLanes([{ id: 'nan', cores: NaN }, { id: 'inf', cores: Infinity }, { id: 'a', cores: 2 }])).toEqual({
			lanes: [{ cores: '1-2', ctlCore: '1', runs: ['a'] }], refused: [{ id: 'nan', cores: NaN }, { id: 'inf', cores: Infinity }] });
	});
});
