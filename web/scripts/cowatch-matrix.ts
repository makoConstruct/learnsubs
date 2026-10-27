// The watch-together start-speed matrix (design note §6): named scenarios, each run in both modes one after another —
// mesh and tree (this checkout's swarms; with --baseline, the tree of the deployed c3c7794 instead, through
// scripts/cowatch-baseline.sh) — with the bench
// (cowatch-bench.ts), everything under nice -n 10. Writes per run <out>/<scenario>-<mode>.{log,json}, and all runs in
// <out>/results.json and <out>/results.md.
//
//   node --import tsx scripts/cowatch-matrix.ts --out <dir> [options]
//
//   --out <dir>             results directory (made if missing)
//   --baseline <dir>        tree mode on the c3c7794 worktree (BASELINE_DIR of cowatch-baseline.sh; made if missing)
//   --calibrate             first calibrate the proxy (bench --calibrate: --pairs 4 at rising rates, then 1–12 pairs at
//                           fixed rates for Chrome's CPU per page); writes <out>/calibration.{json,md}
//   --calibration <file>    a calibration.json to take the safe rate and page cost from (default: <out>/calibration.json)
//   --only n1,n2            scenarios to run (default all: n1 n2 share3 n5 uneven home bottleneck loss bdp far join-mid
//                           join-mid-vbr m30); --none: none
//   --modes mesh,tree       modes to run, in this order; `lane` is mesh with the bench's --lane-room (the baseline of
//                           the holder queue bound); a `-nolog` suffix (mesh-nolog, lane-nolog) runs it without the
//                           bench's start-block log (--no-queue-log); `fixed` is mesh with --fixed-timers (the baseline of
//                           the holder timeouts); an `-index` suffix (mesh-index, tree-index) tells the swarms the
//                           film's index (the bench's --index; without it, the baseline of the index); a `+name` suffix
//                           (mesh+pace, mesh-pace... repeatable) passes the bench `--flags name` (`+-name`: off), the
//                           mechanisms under comparison (src/lib/cowatch/pace.ts tuning)
//   --remote jmzbook        the second machine, for m30's remote peers
//   --m30-remote <n>        m30's peers on the remote; default: as many as its load allows, measured just before
//                           (none while its 1-minute load is over 0.8 × its cores less what the pages would add)
//   --mb 640 --seconds 180 --bitrate 6 --meta 2   per run, before scaling (--meta: MiB, scaled as the film is)
//   --port 5298  --cdp 9397 --tree-port 5299   the dev servers this starts (this checkout's; c3c7794's, with
//                           --baseline) and Chrome's CDP port
//   --check  --split  --lane-stats   passed to the bench in mesh mode (cowatch-bench.ts)
//   --hidden src,a          passed to the bench as --hidden for each (its pages run as hidden tabs' timers do)
//
// Scaling (design note §5): a scenario whose highest useful aggregate rate through the proxy (usefulRate) exceeds half
// the calibrated safe rate has all its rates (links, bitrate) and the film's size scaled by one factor, so the bounds'
// ratios and the film's length in seconds stay as they were; the factor is printed and in the table. The calibration's
// safe rate is for 4 flows; with more flows the proxy's thread falls behind at lower rates, so a scenario whose run is
// INVALID for the proxy's lateness is run again, both modes, at half the factor (up to MAX_RETRIES times). Every attempt
// is in the results; the mesh-against-tree table compares the last.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { JOIN_BUFFER } from '../convex/cowatchRules';
import { LIMITS, parseLoadavg, scaleFactor, seeded, usefulRate } from './cowatch-bench-lib';

const { values: opt } = parseArgs({ options: {
	out: { type: 'string' },
	baseline: { type: 'string' },
	calibrate: { type: 'boolean', default: false },
	calibration: { type: 'string' },
	only: { type: 'string' },
	none: { type: 'boolean', default: false },
	modes: { type: 'string', default: 'mesh,tree' },
	remote: { type: 'string' },
	'm30-remote': { type: 'string' },
	mb: { type: 'string', default: '640' },
	seconds: { type: 'string', default: '180' },
	bitrate: { type: 'string', default: '6' },
	meta: { type: 'string', default: '2' },
	port: { type: 'string', default: '5298' },
	'tree-port': { type: 'string', default: '5299' },
	cdp: { type: 'string', default: '9397' },
	check: { type: 'boolean', default: false },
	split: { type: 'boolean', default: false },
	'lane-stats': { type: 'boolean', default: false },
	hidden: { type: 'string' }
} });
if (!opt.out) throw new Error('--out <dir>');
const out = opt.out, web = fileURLToPath(new URL('..', import.meta.url));
mkdirSync(out, { recursive: true });
const NICE = ['nice', '-n', '10'];

type Link = { up?: number; down?: number; rtt?: number; loss?: number; queue?: number };
type Peer = { name: string; machine: 'local' | 'remote'; link: Link };
/** `join`: where the players join (share of the film) and the MiB before it they read from first (scaled with the film). */
type Scenario = { name: string; what: string; peers: Peer[]; join?: { at: number; lead: number }; vbr?: string };
const local = (name: string, link: Link = {}): Peer => ({ name, machine: 'local', link });
/** A home connection, drawn from the design note's mix: rtt 40–80 ms, down 50–200, up 2–30 Mbit/s. */
const home = (rand: () => number): Link => ({ rtt: 40 + Math.round(rand() * 8) * 5, down: 50 + Math.round(rand() * 15) * 10, up: 2 + Math.round(rand() * 28) });
function m30(remote: number, total: number): Scenario {
	const rand = seeded(30), peers = [local('src', { ...home(rand), up: 30 })];
	for (let k = 1; k < total; k++) peers.push({ name: `p${k}`, machine: k > total - 1 - remote ? 'remote' : 'local', link: home(rand) });
	return { name: 'm30', what: `${total} peers (${remote} on the remote), src up 30, the others home links`, peers };
}
function scenarios(m30peers: { remote: number; total: number }): Scenario[] {
	const rand = seeded(42);
	return [
		{ name: 'n1', what: 'src up 20, 1 viewer', peers: [local('src', { up: 20 }), local('a')] },
		{ name: 'n2', what: 'src up 20, 2 viewers up 20', peers: [local('src', { up: 20 }), local('a', { up: 20 }), local('b', { up: 20 })] },
		{ name: 'share3', what: 'src up 30, 3 viewers up 30', peers: [local('src', { up: 30 }), ...['a', 'b', 'c'].map((n) => local(n, { up: 30 }))] },
		{ name: 'n5', what: 'src up 30, 5 viewers up 10', peers: [local('src', { up: 30 }), ...['a', 'b', 'c', 'd', 'e'].map((n) => local(n, { up: 10 }))] },
		{ name: 'uneven', what: 'src up 10, big up 100, 4 viewers up 2', peers: [local('src', { up: 10 }), local('big', { up: 100 }), ...['a', 'b', 'c', 'd'].map((n) => local(n, { up: 2 }))] },
		{ name: 'home', what: '4 viewers, all home links (rtt 40–80, down 50–200, up 2–30)', peers: ['src', 'a', 'b', 'c', 'd'].map((n) => local(n, home(rand))) },
		{ name: 'bottleneck', what: 'src up 20, 1 viewer, rtt 60', peers: [local('src', { up: 20, rtt: 60 }), local('a', { rtt: 60 })] },
		{ name: 'loss', what: 'rtt 60, up 100, loss 0.2%, 1 viewer', peers: [local('src', { up: 100, rtt: 60, loss: 0.2 }), local('a', { up: 100, rtt: 60, loss: 0.2 })] },
		{ name: 'bdp', what: 'rtt 200, up 100, 1 viewer', peers: [local('src', { up: 100, rtt: 200 }), local('a', { rtt: 200 })] },
		// Home links on long paths (another continent): each end's rtt 150–250 ms (a pair's is the mean of its ends'),
		// up 10–30, and queues of 100–300 ms before tail drop.
		{ name: 'far', what: '3 viewers, long-path home links (rtt 150–250, up 10–30, queues 100–300 ms)', peers: [local('src', { up: 20, rtt: 200, queue: 150 }),
			local('a', { up: 10, down: 100, rtt: 250, queue: 300 }), local('b', { up: 30, down: 200, rtt: 150, queue: 100 }), local('c', { up: 15, down: 60, rtt: 200, queue: 200 })] },
		{ name: 'join-mid', what: 'src up 20, 2 viewers up 20, rtt 40, joining at 40% and reading from 3 MiB before', join: { at: 0.4, lead: 3 },
			peers: [local('src', { up: 20, rtt: 40 }), local('a', { up: 20, rtt: 40 }), local('b', { up: 20, rtt: 40 })] },
		// What each viewer gets lies between the film's average bitrate (6) and its heavy stretches' (12), in both modes
		// (the tree: the source's 14 split between its two children; the mesh: that and what the viewers pass on, up
		// 4), as a joiner that comes in early stalls only then; joining at 40%, 2 s before a heavy stretch.
		{ name: 'join-mid-vbr', what: 'src up 14, 2 viewers up 4, rtt 40, joining at 40% of a VBR film (20 s at 2× the average bitrate, 40 s at 0.5×, over and over) and reading from 3 MiB before; the players start when the swarm covers the start buffer (Session.buffered)',
			join: { at: 0.4, lead: 3 }, vbr: '20:2,40:0.5',
			peers: [local('src', { up: 14, rtt: 40 }), local('a', { up: 4, rtt: 40 }), local('b', { up: 4, rtt: 40 })] },
		m30(m30peers.remote, m30peers.total)
	];
}
const aggregate = (s: Scenario) => usefulRate({ U: s.peers[0].link.up ?? 0, viewers: s.peers.slice(1).map((p) => ({ up: p.link.up ?? 0, down: p.link.down ?? 0 })) });
const round = (x: number) => +x.toPrecision(3);
function peersArg(s: Scenario, f: number): string {
	return s.peers.map((p) => {
		const l = p.link, kv = [l.up && `up=${round(l.up * f)}`, l.down && `down=${round(l.down * f)}`, l.rtt && `rtt=${l.rtt}`, l.loss && `loss=${l.loss}`, l.queue && `queue=${l.queue}`].filter(Boolean);
		return `${p.name}@${p.machine}${kv.length ? `[${kv.join(',')}]` : ''}`;
	}).join(' ');
}

// ---- Processes ----

const started: ChildProcess[] = [];
function stopAll() { for (const c of started) if (c.exitCode === null) c.kill(); }
process.on('SIGINT', () => { stopAll(); process.exit(130); });
process.on('exit', stopAll);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Runs a command to its end, its output to `log` (and here, prefixed); resolves its exit code. */
function run(cmd: string[], log: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
	return new Promise((res) => {
		const c = spawn(cmd[0], cmd.slice(1), { cwd: web, env, stdio: ['ignore', 'pipe', 'pipe'] });
		started.push(c);
		let text = '';
		const take = (d: Buffer) => { text += d; };
		c.stdout!.on('data', take);
		c.stderr!.on('data', take);
		c.on('exit', (code) => { writeFileSync(log, text); res(code ?? 1); });
	});
}
async function serve(cmd: string[], port: number, env: NodeJS.ProcessEnv = process.env): Promise<ChildProcess> {
	const c = spawn(cmd[0], cmd.slice(1), { cwd: web, env, stdio: ['ignore', 'ignore', 'inherit'] });
	started.push(c);
	for (let k = 0; k < 240; k++) {
		if (c.exitCode !== null) throw new Error(`${cmd.join(' ')} exited`);
		try { if ((await fetch(`http://127.0.0.1:${port}/robots.txt`)).ok) return c; } catch { /* not yet */ }
		await sleep(500);
	}
	throw new Error(`nothing served on ${port}`);
}
const bench = (args: string[]) => [...NICE, process.execPath, '--import', 'tsx', 'scripts/cowatch-bench.ts', '--cdp', opt.cdp!, ...args];
function remoteLoad(host: string): Promise<{ cores: number; load1: number } | null> {
	return new Promise((res) => {
		const c = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, 'sysctl -n hw.ncpu vm.loadavg'], { stdio: ['ignore', 'pipe', 'ignore'] });
		let text = '';
		c.stdout!.on('data', (d) => { text += d; });
		c.on('exit', () => {
			const [cores, rest] = [Number(text.split('\n')[0]), parseLoadavg(text.split('\n').slice(1).join(' '))];
			res(cores && rest ? { cores, load1: rest[0] } : null);
		});
	});
}

// ---- Calibration ----

type Step = { perPair: number; asked: number; carried: number; lateness: { p50: number; p99: number; max: number }; pageLagP99: number; pageLagMax: number; chromeCores: number; benchCores: number };
type Calibration = { safe: number; curve: Step[]; cpu: (Step & { pairs: number; coresPerPage: number })[]; valid: boolean[] };
async function calibrate(): Promise<Calibration> {
	const curve: Step[] = [], cpu: Calibration['cpu'] = [], valid: boolean[] = [];
	const json = (k: string) => join(out, `calibration-${k}.json`);
	const once = async (k: string, args: string[]) => {
		console.log(`calibration ${k}: ${args.join(' ')}`);
		await run(bench(['--port', opt.port!, '--calibrate', '--json', json(k), ...args]), join(out, `calibration-${k}.log`));
		const r = JSON.parse(readFileSync(json(k), 'utf8')) as { calibrate: { steps: Step[] }; validity: { valid: boolean } };
		valid.push(r.validity.valid);
		return r.calibrate.steps;
	};
	curve.push(...await once('curve', ['--pairs', '4', '--rates', '5,10,20,40,80,160', '--step', '15']));
	for (const pairs of [1, 2, 4, 8, 12])
		for (const step of await once(`pairs${pairs}`, ['--pairs', String(pairs), '--rates', '5,20', '--step', '10']))
			cpu.push({ ...step, pairs, coresPerPage: +(step.chromeCores / (2 * pairs)).toFixed(3) });
	const ok = curve.filter((s) => s.lateness.p99 < 2);
	const c: Calibration = { safe: ok.length ? Math.max(...ok.map((s) => s.carried)) : 0, curve, cpu, valid };
	writeFileSync(join(out, 'calibration.json'), JSON.stringify(c, null, 1));
	const f = (x: number) => x.toFixed(x < 10 ? 2 : 1);
	writeFileSync(join(out, 'calibration.md'), [
		'# Proxy calibration', '', `rtt 40 ms; the safe rate (highest aggregate carried with lateness p99 < 2 ms): **${c.safe} Mbit/s**; scenarios stay under ${f(c.safe / 2)}.`, '',
		'| pairs | per pair cap | asked | carried | lateness p50 | p99 | max | page lag p99 | max | Chrome cores | per page | bench cores |', '|---|---|---|---|---|---|---|---|---|---|---|---|',
		...curve.map((s) => `| 4 | ${s.perPair} | ${s.asked} | ${f(s.carried)} | ${f(s.lateness.p50)} | ${f(s.lateness.p99)} | ${f(s.lateness.max)} | ${f(s.pageLagP99)} | ${f(s.pageLagMax)} | ${f(s.chromeCores)} | ${f(s.chromeCores / 8)} | ${f(s.benchCores)} |`),
		...cpu.map((s) => `| ${s.pairs} | ${s.perPair} | ${s.asked} | ${f(s.carried)} | ${f(s.lateness.p50)} | ${f(s.lateness.p99)} | ${f(s.lateness.max)} | ${f(s.pageLagP99)} | ${f(s.pageLagMax)} | ${f(s.chromeCores)} | ${f(s.coresPerPage)} | ${f(s.benchCores)} |`),
		'', `runs valid: ${valid.join(', ')}`, ''].join('\n'));
	console.log(readFileSync(join(out, 'calibration.md'), 'utf8'));
	return c;
}

// ---- The matrix ----

/** Times a scenario is run again at half the scale when the proxy's lateness made a run of it INVALID. */
const MAX_RETRIES = 2;

type Row = { peer: string; source: boolean; startup?: number | null; joinS?: number; stalled?: number; duplicated: number; tStar?: number | null; tOpt?: number | null;
	vsStar?: number | null; vsOpt?: number | null; upMbit: number; upShare: number | null; stallLanes?: number; stallDrops?: number;
	isolated?: { at: number; s: number | null }[] };
type BenchJson = { mode: string; summary: Row[]; validity: { valid: boolean; reasons: string[]; proxy: { p99: number } | null; pages: Record<string, { p99: number }>;
	load: Record<string, { host: string; cores: number; samples: { load1: number }[] }> };
	start: { sourceUse?: { until: number; mbit: number; share: number | null }; bounds: { star: number[]; opt: number } } };
type Result = { scenario: string; what: string; mode: string; attempt: number; factor: number; peers: string; bitrate: number; mb: number; exit: number; json?: BenchJson };

async function main() {
	const cal: Calibration | null = opt.calibrate ? await calibrate()
		: existsSync(opt.calibration ?? join(out, 'calibration.json')) ? JSON.parse(readFileSync(opt.calibration ?? join(out, 'calibration.json'), 'utf8')) : null;
	if (opt.none) return;
	if (!cal) throw new Error('no calibration: pass --calibrate or --calibration <file>');
	console.log(`safe proxy rate ${cal.safe} Mbit/s: scenarios scaled to stay under ${cal.safe / 2}`);
	const modes = opt.modes!.split(',');
	const want = opt.only?.split(',');
	// m30: its pages' cost from the calibration (Chrome cores per page at 20 Mbit/s per pair, the dearest measured).
	const perPage = Math.max(0.01, ...cal.cpu.filter((s) => s.perPair === 20).map((s) => s.coresPerPage));
	const room = (cores: number, load1: number) => Math.max(0, Math.floor((LIMITS.loadPerCore * cores - load1 - 1) / perPage));
	const localRoom = room(cpus().length, loadavg()[0]);
	let remote = 0;
	if ((!want || want.includes('m30')) && opt.remote) {
		const r = await remoteLoad(opt.remote);
		remote = opt['m30-remote'] !== undefined ? Number(opt['m30-remote']) : r ? Math.min(15, room(r.cores, r.load1)) : 0;
		console.log(`m30: ${opt.remote} ${r ? `${r.cores} cores, 1-min load ${r.load1}` : 'unreachable'}: ${remote} remote peers`);
	}
	const total = Math.max(2, Math.min(30, remote + localRoom));
	console.log(`m30: ${total} peers (${remote} remote; this machine has room for ${localRoom} pages at ${perPage} cores each)`);
	const list = scenarios({ remote, total }).filter((s) => !want || want.includes(s.name));
	const meshPort = Number(opt.port), treePort = Number(opt['tree-port']);
	const servers: Record<string, string> = {};
	const deployed = modes.includes('tree') && !!opt.baseline; // tree mode on c3c7794, not this checkout
	if (modes.some((m) => m !== 'tree') || (modes.includes('tree') && !deployed)) {
		await serve([...NICE, process.execPath, 'node_modules/vite/bin/vite.js', 'dev', '--host', '127.0.0.1', '--port', String(meshPort), '--strictPort'], meshPort);
		for (const m of [...modes, 'mesh', 'tree']) servers[m] = `http://127.0.0.1:${meshPort}`;
	}
	if (deployed) {
		await serve(['scripts/cowatch-baseline.sh', 'serve', String(treePort)], treePort, { ...process.env, BASELINE_DIR: opt.baseline });
		servers.tree = `http://127.0.0.1:${treePort}`;
	}
	const results: Result[] = [];
	for (const s of list) for (let attempt = 0, f = scaleFactor(aggregate(s), cal.safe); ; attempt++, f /= 2) {
		const bitrate = round(Number(opt.bitrate) * f), mb = Math.max(16, Math.round(Number(opt.mb) * f)), meta = round(Number(opt.meta) * f), peers = peersArg(s, f);
		console.log(`\n${s.name}${attempt ? ` (again, scaled down: attempt ${attempt + 1})` : ''}: ${s.what}; useful aggregate ${aggregate(s)} Mbit/s, ` +
			`factor ${f.toFixed(3)} → bitrate ${bitrate}, ${mb} MiB, meta ${meta} MiB\n  ${peers}`);
		let late = false;
		for (const mode of modes) {
			const name = `${s.name}${attempt ? `.${attempt + 1}` : ''}-${mode}`, json = join(out, `${name}.json`), log = join(out, `${name}.log`);
			const tree = mode.startsWith('tree'), port = mode === 'tree' && deployed ? treePort : meshPort; // as servers[mode]
			const args = ['--base', servers[mode], '--port', String(port), '--peers', peers, '--bitrate', String(bitrate), '--mb', String(mb), '--meta', String(meta),
				'--seconds', opt.seconds!, '--json', json, ...(s.vbr ? ['--vbr', s.vbr] : []), ...(mode.split('+')[0].endsWith('-index') ? ['--index'] : []), ...(tree ? ['--tree'] : [...(opt.check ? ['--check'] : []), ...(opt.split ? ['--split'] : []), ...(opt['lane-stats'] ? ['--lane-stats'] : []), ...(opt.hidden ? opt.hidden.split(',').flatMap((h) => ['--hidden', h]) : []), ...(mode.startsWith('lane') ? ['--lane-room'] : []), ...(mode.startsWith('fixed') ? ['--fixed-timers'] : []), ...(mode.endsWith('-nolog') ? ['--no-queue-log'] : []), ...(mode.includes('+') ? [`--flags=${mode.split('+').slice(1).join(',')}`] : [])]),
				...(s.join ? ['--join', String(s.join.at), '--lead', String(round(s.join.lead * f))] : []), ...(s.peers.some((p) => p.machine === 'remote') ? ['--remote', opt.remote!] : [])];
			const t = Date.now();
			const exit = await run(bench(args), log);
			const r: Result = { scenario: s.name, what: s.what, mode, attempt: attempt + 1, factor: +f.toFixed(3), peers, bitrate, mb, exit, json: existsSync(json) ? JSON.parse(readFileSync(json, 'utf8')) : undefined };
			if (r.json) delete (r.json as { samples?: unknown }).samples;
			results.push(r);
			const v = r.json?.validity;
			if (v?.reasons.some((x) => x.startsWith('proxy lateness'))) late = true;
			console.log(`  ${mode}: exit ${exit} in ${((Date.now() - t) / 1000).toFixed(0)}s, ${v ? (v.valid ? 'VALID' : `INVALID: ${v.reasons.join('; ')}`) : 'no result'}  ${row(r).slice(1).join(' | ')}`);
			writeFileSync(join(out, 'results.json'), JSON.stringify({ calibration: { safe: cal.safe }, results }, null, 1));
			writeFileSync(join(out, 'results.md'), table(results));
		}
		if (!late || attempt >= MAX_RETRIES) break;
	}
	console.log(`\n${table(results)}\nresults: ${join(out, 'results.md')}`);
}

const n1 = (x: number | null | undefined, d = 1) => (x == null || Number.isNaN(x) ? '–' : x.toFixed(d));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
/** One table row per run: per-viewer startups (or their range, for many), the bounds, ratios, stalls, duplicates, the
 * source's upload while the start buffers filled, and validity. */
function row(r: Result): string[] {
	const j = r.json;
	if (!j) return [r.scenario, r.mode, `exit ${r.exit}: no result`];
	const vs = j.summary.filter((x) => !x.source), many = vs.length > 6;
	const startups = vs.map((v) => v.startup ?? null);
	const list = many ? `${n1(Math.min(...startups.map((x) => x ?? Infinity)))}–${startups.includes(null) ? 'never' : n1(Math.max(...(startups as number[])))} (mean ${n1(mean(startups.filter((x): x is number => x !== null)))})`
		: vs.map((v) => `${v.peer} ${v.startup == null ? 'never' : n1(v.startup)}`).join(', ');
	const stars = [...new Set(vs.map((v) => n1(v.tStar)))];
	const ratios = (k: 'vsStar' | 'vsOpt') => { const xs = vs.map((v) => v[k]).filter((x): x is number => x != null); return xs.length ? `${mean(xs).toFixed(2)} / ${Math.max(...xs).toFixed(2)}` : '–'; };
	const stalled = vs.map((v) => v.stalled ?? 0), dup = mean(vs.map((v) => v.duplicated));
	const use = j.start.sourceUse;
	const v = j.validity;
	return [r.scenario, r.mode, r.factor === 1 ? '1' : r.factor.toFixed(3), list, stars.length === 1 ? stars[0] : stars.join('/'), n1(vs[0]?.tOpt), ratios('vsStar'), ratios('vsOpt'),
		`${n1(stalled.reduce((a, b) => a + b, 0))} (max ${n1(Math.max(...stalled))})`, n1(dup),
		`${j.summary.reduce((k, x) => k + (x.stallLanes ?? 0), 0)} / ${j.summary.reduce((k, x) => k + (x.stallDrops ?? 0), 0)}`,
		isolated(vs.flatMap((x) => x.isolated ?? [])),
		use ? `${n1(use.mbit)} Mbit/s${use.share != null ? ` (${(use.share * 100).toFixed(0)}%)` : ''} to ${n1(use.until, 0)}s` : '–',
		v.valid ? 'valid' : `**INVALID**: ${v.reasons.join('; ')}`];
}
/** Each time a viewer was left with no neighbour, and how long until it had one again (– : none; mesh only). */
function isolated(xs: { at: number; s: number | null }[]): string {
	return xs.length ? xs.map((x) => `${n1(x.at, 0)}: ${x.s === null ? 'never' : n1(x.s)}`).join(', ') : '–';
}
function table(results: Result[]): string {
	const head = ['scenario', 'mode', 'scale', 'startup s (per viewer)', 'T_star s', 'T* s', '×T_star mean / max', '×T* mean / max', 'stalled s', 'dup %', 'stall-closed lanes / neighbours dropped', 'isolated: at s, a neighbour again after s', 'source upload until all started', 'validity'];
	const lines = ['# Cowatch start-speed matrix', '', `Each scenario in both modes; startup is from when a viewer began joining to when its player started (${JOIN_BUFFER} s buffered).`, '',
		`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...results.map((r) => `| ${row(r).join(' | ')} |`)];
	// Per viewer, mesh against tree (acceptance: mesh ≤ tree for every viewer).
	const by = (s: string, m: string) => results.findLast((r) => r.scenario === s && r.mode === m)?.json;
	const pairs = [...new Set(results.map((r) => r.scenario))].map((s) => [s, by(s, 'mesh'), by(s, 'tree')] as const).filter(([, a, b]) => a && b);
	if (pairs.length) {
		lines.push('', '## Mesh against tree, per viewer', '', '| scenario | viewers with mesh ≤ tree | worst mesh / tree | mean mesh / tree | both valid |', '|---|---|---|---|---|');
		for (const [s, a, b] of pairs) {
			const ratios = a!.summary.filter((v) => !v.source).map((v) => {
				const t = b!.summary.find((x) => x.peer === v.peer)?.startup;
				if (v.startup == null) return t ? Infinity : NaN; // neither started: no comparison
				return t ? v.startup / t : 0;
			}).filter((x) => !Number.isNaN(x));
			const worst = Math.max(...ratios);
			lines.push(`| ${s} | ${ratios.filter((x) => x <= 1).length} of ${ratios.length} | ${!ratios.length ? '–' : Number.isFinite(worst) ? worst.toFixed(2) : 'mesh never started'} | ${n1(mean(ratios.filter(Number.isFinite)), 2)} | ${a!.validity.valid && b!.validity.valid ? 'yes' : 'no'} |`);
		}
	}
	return lines.join('\n') + '\n';
}

main().then(() => { stopAll(); process.exit(0); }, (e) => { console.error(e); stopAll(); process.exit(1); });
