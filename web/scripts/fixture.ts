// The kernel fixture's CLI (design note §3). It writes a run's scripts; guest root runs them (scripts/fixture/run.sh),
// which then has this judge the run.
//
//   node --import tsx scripts/fixture.ts plan --run 0 --cores 2-5 --ctl-core 1 --dir /work/out/fx/smoke \
//     --peers "src@local[up=20,rtt=40] a@local[rtt=40]" [--seed 1] -- --seconds 30 --mb 32 --bitrate 4
//   node --import tsx scripts/fixture.ts plan --selftest --run 0 --cores 2-5 --ctl-core 1 --dir /work/out/fx/selftest
//   node --import tsx scripts/fixture.ts judge [--selftest] /work/out/fx/smoke
//
// plan: renders the peers (fixture-net.ts) into `dir` (as the containers see it, under /work): topology.json, up.sh,
// down.sh, probe.sh, bench.sh (the bench in the run's controller with `--peers` and the arguments after `--`) and
// judge.sh. On the guest, scripts/fixture/plan.sh runs this in the bench image as uid 10000.
// plan --selftest (once per machine and kernel): the selftest's two peers, src@local[up=50,rtt=40,queue=100] a@local[rtt=40],
// whose bench.sh runs §7's A1 (delay) and R1 (the source's cap and queue at saturation) instead of the bench.
// judge: the run's validity (fixture-validity.ts) from the files the run left: prints the report and VALID / INVALID as
// the bench does, and writes `validity` into bench.json ({ valid, reasons, pages, kernel: { perPeer, report } }).
// judge --selftest: A1's p99, R1's rate and R1's p50 against §7; prints them and PASS / FAIL (exit 1), writes selftest.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePeers, type Quantiles } from './cowatch-bench-lib';
import { qdiscs, render, type Rendered, type Topology } from './fixture-net';
import { kernelValidity, probeResult, selftestVerdict, type HostRow, type Snapshot } from './fixture-validity';

/** Where the fixture lives on the guest (mounted at /work in its containers), and the image its containers run. */
export const WORKSPACE = '/var/lib/hermes-swarm/workspace/learnsubs-fixture', IMAGE = 'learnsubs-bench:local';
/** The selftest's peers (design note §7's A1 and R1): one way 20 ms, the source's uplink 50 Mbit/s with a 100 ms queue. */
const SELFTEST_PEERS = 'src@local[up=50,rtt=40,queue=100] a@local[rtt=40]';
const USAGE = 'usage: fixture.ts plan [--selftest] --run R --cores C --ctl-core K --dir /work/… --peers "…" [--seed 1] [-- <bench args>]\n'
	+ '       fixture.ts judge [--selftest] /work/…';

/** A run directory as the containers see it: under /work, no `..`; word characters and . + - / (a matrix mode such as
 * mesh+pace names its run's directory). */
export function workDir(d: string | undefined, what: string): string {
	const dir = (d ?? '').replace(/\/+$/, '');
	if (!/^\/work\/[\w.+/-]+$/.test(dir) || dir.split('/').includes('..')) throw new Error(`${what} ${d}: a path under /work, as the containers see it`);
	return dir;
}

function plan(args: string[]) {
	const { values: opt, positionals: benchArgs } = parseArgs({ args, allowPositionals: true, options: {
		run: { type: 'string' }, cores: { type: 'string' }, 'ctl-core': { type: 'string' }, dir: { type: 'string' }, peers: { type: 'string' },
		seed: { type: 'string', default: '1' }, selftest: { type: 'boolean', default: false }
	} });
	for (const k of ['run', 'cores', 'ctl-core', 'dir'] as const) if (!opt[k]) throw new Error(`plan needs --${k}`);
	if (opt.selftest && (opt.peers || benchArgs.length)) throw new Error('plan --selftest takes no --peers and no bench arguments: its peers are fixed');
	if (!opt.selftest && !opt.peers) throw new Error('plan needs --peers');
	const dir = workDir(opt.dir, '--dir');
	if (!/^\d+$/.test(opt.run!) || !/^\d+$/.test(opt.seed!)) throw new Error('--run and --seed are whole numbers');
	// The bench's peers are the plan's: the topology is rendered from them, and the bench checks the two agree.
	if (benchArgs.some((a) => /^--(peers|net|topology|backend|json)(=|$)/.test(a))) throw new Error('the bench arguments take no --peers, --net, --topology, --backend or --json: plan sets them');

	const peers = opt.selftest ? SELFTEST_PEERS : opt.peers!;
	const r = render(parsePeers(peers), { run: Number(opt.run), cores: opt.cores!, ctlCore: opt['ctl-core']!, image: IMAGE, workspace: WORKSPACE, dir, seed: Number(opt.seed) });
	writeRun(r, opt.selftest ? 'selftest' : ['--peers', peers, ...benchArgs]);
	console.log(`${dir}: ${opt.selftest ? 'selftest, ' : ''}${r.topology.peers.length} peers, run ${r.topology.run} (${r.topology.prefix}-*), ` +
		`cores ${r.topology.cores}, controller on ${r.topology.ctl.core}`);
}

/** A rendered run's files in its directory (r.topology.dir, as this process sees it): topology.json, up.sh, down.sh,
 * probe.sh, judge.sh and bench.sh, which runs the bench with `bench` (its --peers first: the topology's) or, for
 * 'selftest', the selftest. */
export function writeRun(r: Rendered, bench: string[] | 'selftest') {
	const dir = r.topology.dir, selftest = bench === 'selftest';
	mkdirSync(dir, { recursive: true });
	const write = (name: string, text: string) => writeFileSync(`${dir}/${name}`, text);
	write('topology.json', JSON.stringify(r.topology, null, 1) + '\n');
	write('up.sh', r.up);
	write('down.sh', r.down);
	write('probe.sh', r.probe);
	write('bench.sh', selftest ? r.selftest : `#!/bin/sh\n${r.bench(bench)}\n`);
	write('judge.sh', `#!/bin/sh\n${r.judge(selftest ? ['--selftest'] : [])}\n`);
}

function judge(args: string[]) {
	const { values: opt, positionals } = parseArgs({ args, allowPositionals: true, options: { selftest: { type: 'boolean', default: false } } });
	if (positionals.length !== 1) throw new Error(USAGE);
	const dir = workDir(positionals[0], 'judge');
	/** A file of the run: parsed JSON, its text if it isn't JSON, undefined if it isn't there. */
	const read = (name: string): unknown => {
		if (!existsSync(`${dir}/${name}`)) return undefined;
		const text = readFileSync(`${dir}/${name}`, 'utf8');
		try { return JSON.parse(text); } catch { return text; }
	};
	const t = read('topology.json') as Topology;
	if (opt.selftest) {
		const a1 = read('selftest-a1.json'), r1 = read('selftest-r1.json'), v = selftestVerdict(t, a1, r1);
		console.log(v.lines.join('\n'));
		writeFileSync(`${dir}/selftest.json`, JSON.stringify({ ...v, a1, r1 }, null, 1) + '\n');
		process.exitCode = v.pass ? 0 : 1;
		return;
	}
	const obj = (x: unknown) => (typeof x === 'object' && x !== null && !Array.isArray(x) ? x as Record<string, unknown> : undefined);
	const snapshot = (x: unknown): Snapshot => ({ udp: {}, tc: {}, ...obj(x) });
	const qdiscShown: Record<string, unknown> = {};
	for (const q of qdiscs(t)) {
		const shown = read(`qdisc-${q.netns.slice(t.prefix.length + 2)}-${q.dev}.json`);
		if (shown !== undefined) qdiscShown[`${q.netns}/${q.dev}`] = shown;
	}
	const hostText = read('host.jsonl');
	const host = (typeof hostText === 'string' ? hostText.split('\n') : hostText === undefined ? [] : [JSON.stringify(hostText)]).flatMap((l) => {
		try { return l.trim() ? [JSON.parse(l) as HostRow] : []; } catch { return []; }
	});
	const bench = obj(read('bench.json')), pages = (obj(obj(bench?.validity)?.pages) ?? {}) as Record<string, Quantiles>;
	const v = kernelValidity({ topology: t, pages, probe: probeResult(t, Object.fromEntries(t.peers.map((p) => [p.k, read(`probe-${p.k}.json`)]))),
		qdiscShown, host, before: snapshot(read('before.json')), after: snapshot(read('after.json')) });
	const reasons = bench ? v.reasons : [...v.reasons, 'no bench result (bench.json)'], valid = !reasons.length;
	if (bench) writeFileSync(`${dir}/bench.json`, JSON.stringify({ ...bench, validity: { valid, reasons, pages, kernel: { perPeer: v.perPeer, report: v.report } } }, null, 1));
	console.log([...v.report, valid ? '  VALID' : `  ${'!'.repeat(12)} INVALID: ${reasons.join('; ')} ${'!'.repeat(12)}`].join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [cmd, ...rest] = process.argv.slice(2);
	if (cmd === 'plan') plan(rest);
	else if (cmd === 'judge') judge(rest);
	else throw new Error(USAGE);
}
