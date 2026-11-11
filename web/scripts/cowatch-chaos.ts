// Seeded chaos for the watch-together bench (scripts/cowatch-bench.ts), and what to make of its runs. In web/, each as
// node --import tsx scripts/cowatch-chaos.ts <command>. What has been learnt with it: docs/cowatch-robustness.md.
//
//   args <scenario> [seed]              the bench's arguments, one per line
//   run <dir> <label> <seed> <scenario>... [--frames] [-- <bench options>]
//                                       each scenario in turn, once the machine has settled, on this checkout: to
//                                       <dir>/<label>.<scenario>.<seed>.json and .log (--frames: every frame and ask too,
//                                       for `waits`; after --, more of the bench's options, as --chat g:300). BENCH_OPT
//                                       reaches the pages as window.benchOpt, for a temporary switch
//   card <run.json>...                  one line per run: start, sync times, interrupted seconds and the share in step
//                                       (stalled and catching up; cowatch-bench-lib.ts interruptions), film skipped, lag, least buffer,
//                                       isolations, drops, the worst peer's control p95 over room links with its n (! a
//                                       FAIL: over the limit, or missing data), and with --chat the newcomer's chat sync
//   pool <dir> <label>                  control over room links per scenario, every seed's samples pooled per peer: each
//                                       p95 (nearest rank) with its n, and the verdict. A run's p95 of 40-90 samples is
//                                       near its max; this is the one to judge by. A run missing data fails the pool
//   compare <dir> <label>...            each case, run by run, label under label, of what `run` wrote
//   waits <run.json> <frames.json> <at s> [window s]
//                                       where the wait for each block goes after a seek at this time on the bench's clock
//
// Every scenario stays solvable: the room's upload is above the film's demand and someone reachable holds each piece.
// Compare builds by running them in turn on the same bench (`git worktree`, with that checkout's scripts/cowatch-bench.ts
// replaced by this one's), several times: one run of the same code varies by a third. Start and end buffers only compare
// between runs of one length, and "least buffer" only over the same playing time.
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { START_DELAY } from '../convex/cowatchRules';
import { BASE, CONTROL_MARGIN_MS, controlStats, controlVerdict, controlWaits, interruptions, PLAIN, PROFILES, type ControlPublish, type ControlStats, type Watch } from './cowatch-bench-lib';

/** A run passes on control if its worst peer's p95 over room links is at most this, ms. */
const CONTROL_LIMIT = START_DELAY + CONTROL_MARGIN_MS;
const NAMES = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
type Plan = { peers: Record<string, string>; arrive: string[]; swing: string[]; leave: string[]; rejoin: string[]; seek: string[]; stick: string[]; seconds: number };

function plan(name: string, seed: number): Plan {
	let x = (seed * 2654435761) >>> 0;
	const random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32; };
	const pick = <T>(a: T[]) => a[Math.floor(random() * a.length)];
	const between = (a: number, b: number) => a + random() * (b - a);
	const p: Plan = { peers: {}, arrive: [], swing: [], leave: [], rejoin: [], seek: [], stick: [], seconds: 150 };
	const all = (link: string) => { p.peers.src = link; for (const n of NAMES) p.peers[n] = link; };
	const at = (t: number) => t.toFixed(0);
	const scenarios: Record<string, () => void> = {
		/** Clean links: viewers come in at intervals while the room plays. */
		arrive() { all(BASE); p.arrive.push('e@40s', 'f@60s', 'g@80s'); },
		/** The same with thin uploads: no spare but what they bring. */
		arrivethin() { all('up=12,down=50,rtt=40'); p.peers.src = 'up=20,down=50,rtt=40'; p.arrive.push('e@40s', 'f@60s', 'g@80s'); },
		/** Everyone's links swing widely, each on its own clock, with short blackouts. */
		swing() {
			all(BASE);
			for (const n of ['src', ...NAMES]) {
				let t = between(20, 35);
				while (t < 130) {
					const v = pick(['up=5,down=10', 'up=10,down=20,rtt=120', 'up=100,down=100,rtt=20', 'up=30,down=30,loss=2', 'out', 'up=50,down=50,rtt=40,loss=0']);
					p.swing.push(`${n}@${at(t)}s:${v}`);
					t += v === 'out' ? between(2, 6) : between(6, 20);
					p.swing.push(`${n}@${at(t)}s:back`);
					t += between(5, 20);
				}
			}
		},
		/** People come and go: one leaves for good, some reload, new ones arrive. */
		churn() { all(BASE); p.arrive.push('f@50s', 'g@70s'); p.leave.push('a@15%'); for (const n of ['b', 'c']) p.rejoin.push(`${n}@${at(between(40, 110))}s`); },
		/** Unlike links, two of them behind symmetric NATs that can't reach each other. */
		mixed() {
			p.peers.src = PROFILES.cable;
			const m = [PROFILES.fibre, PROFILES.cable, PROFILES.dsl, PROFILES.wifi, PROFILES.lte, PROFILES.far, PROFILES.cable];
			NAMES.forEach((n, i) => { p.peers[n] = m[i]; });
			p.peers.d += ',nat=symmetric';
			p.peers.e += ',nat=symmetric';
		},
		/** The source's uplink collapses mid film, and comes back. */
		thinsource() { all(BASE); p.swing.push('src@40s:up=7', 'src@90s:back'); },
		/** The room seeks while playing, twice: everyone aims afresh. */
		seek() { all(BASE); p.seek.push('50:300', '90:600'); },
		/** The same seeks with little to spare: everyone, the source too, on 10 Mbit/s up and 20 down. The room's upload is
		 * 80 Mbit/s for 42 of demand, and after a seek only the source has what is played: 10 Mbit/s of a 6 Mbit/s film. */
		tightseek() { all('up=10,down=20,rtt=40'); p.seek.push('50:300', '90:600'); p.seconds = 120; },
		/** The same seeks over links that lose packets: the source and four viewers on wifi (0.5 %), three on LTE (1 %,
		 * 10 Mbit/s up, 90 ms). */
		lossyseek() { all(PROFILES.wifi); for (const n of ['b', 'd', 'f']) p.peers[n] = PROFILES.lte; p.seek.push('50:300', '90:600'); p.seconds = 120; },
		/** The same seeks with one viewer on a link that is enough but not much more: 10 Mbit/s down for a 6 Mbit/s film. */
		slowseek() { all(BASE); p.peers.a = 'up=50,down=10,rtt=40'; p.seek.push('50:300', '90:600'); p.seconds = 120; },
		/** Lossy, far links with far more upload than the film needs: only the transport stands in the way. */
		lossyfar() { all('up=50,down=50,rtt=120,loss=1'); p.seconds = 120; },
		/** Swings while the room still buffers to start, on thin margins. */
		startswing() {
			all('up=15,down=30,rtt=50');
			p.peers.src = 'up=25,down=50,rtt=40';
			for (const n of ['src', ...NAMES]) {
				let t = between(3, 10);
				while (t < 130) {
					const v = pick(['up=4,down=8', 'up=8,down=15,rtt=150', 'up=15,down=30,loss=3', 'out']);
					p.swing.push(`${n}@${at(t)}s:${v}`);
					t += v === 'out' ? between(3, 8) : between(5, 15);
					p.swing.push(`${n}@${at(t)}s:back`);
					t += between(5, 15);
				}
			}
		},
		/** A viewer's path dies for longer than the transports wait, while the others play on. */
		blackout() { all(BASE); p.swing.push('a@30s:out', 'a@70s:back', 'b@50s:out', 'b@62s:back', 'c@90s:out', 'c@125s:back'); },
		/** A viewer on a link enough for the film but not much more (10 Mbit/s down for 6: at 7 it received 5.5 to 5.8
		 * with what came twice, less than the film, and no run could bring it back), so it holds little more than its start
		 * buffer, loses its path for longer than that lasts: it stalls, falls behind and catches up (film skipped).
		 * Another, on a fast link, loses its path as long and rides it out on what it holds. */
		longout() { all(BASE); p.peers.a = 'up=50,down=10,rtt=40'; p.swing.push('a@60s:out', 'a@125s:back', 'b@60s:out', 'b@125s:back'); p.seconds = 190; },
		/** The same viewer, and the room seeks while it is still catching up: from there its wait is the room's seek. */
		outseek() { all(BASE); p.peers.a = 'up=50,down=10,rtt=40'; p.swing.push('a@60s:out', 'a@140s:back'); p.seek.push('115:400'); p.seconds = 210; },
		/** A viewer on a fast link, just after a seek so it holds little ahead, loses its path for a minute and a half: when
		 * it is back it should come in within seconds, not when the room reaches where it aimed in the dark. */
		fastout() { all(BASE); p.seek.push('50:400'); p.swing.push('a@55s:out', 'a@140s:back'); p.seconds = 180; },
		/** A viewer's video sticks with its data there, twice, and another's once: restarts, with nothing wrong on the links. */
		stick() { all(BASE); p.stick.push('a@40s', 'a@90s', 'c@60s'); p.seconds = 120; },
		/** The source goes dark while the room plays, then reloads. */
		srcblip() { all(BASE); p.swing.push('src@35s:out', 'src@55s:back'); p.rejoin.push('src@95s'); },
		/** Two leave early on, and three arrive together. */
		mass() { all(BASE); p.arrive.push('e@60s', 'f@60s', 'g@60s'); for (const n of ['a', 'b']) p.leave.push(`${n}@6%`); },
		/** A seek over thin links, another before the first has settled, and a third. */
		seekthin() { all('up=15,down=30,rtt=60,loss=0.5'); p.peers.src = 'up=25,down=50,rtt=40'; p.seek.push('60:300', '66:800', '110:100'); },
		/** All of it at once, from the seed. */
		storm() {
			p.peers.src = PROFILES.cable;
			const m = NAMES.map(() => pick(Object.values(PROFILES)));
			NAMES.forEach((n, i) => { p.peers[n] = m[i]; });
			p.arrive.push(`g@${at(between(40, 80))}s`);
			p.leave.push(`${pick(['a', 'b'])}@15%`);
			p.rejoin.push(`${pick(['c', 'd'])}@${at(between(50, 110))}s`);
			p.seek.push(`${at(between(60, 100))}:${at(between(100, 900))}`);
			for (const n of ['c', 'd', 'e', 'f']) {
				let t = between(25, 50);
				while (t < 130) {
					p.swing.push(`${n}@${at(t)}s:${pick(['up=5,down=10', 'up=10,down=20,rtt=150', 'out', 'loss=3'])}`);
					t += between(3, 12);
					p.swing.push(`${n}@${at(t)}s:back`);
					t += between(10, 30);
				}
			}
		}
	};
	if (PLAIN[name]) {
		p.seconds = 90;
		for (const n of ['src', ...NAMES.slice(0, PLAIN[name].peers - 1)]) p.peers[n] = PLAIN[name].link;
		return p;
	}
	if (!scenarios[name]) throw new Error(`scenarios: ${[...Object.keys(PLAIN), ...Object.keys(scenarios)].join(' ')}`);
	scenarios[name]();
	return p;
}

function args(name: string, seed: number): string[] {
	const p = plan(name, seed);
	const out = ['--peers', Object.entries(p.peers).map(([n, l]) => `${n}@local[${l}]`).join(' '), '--mb', '640', '--bitrate', '6', '--meta', '2', '--seconds', String(p.seconds)];
	for (const k of ['arrive', 'swing', 'leave', 'rejoin', 'seek', 'stick'] as const) for (const v of p[k]) out.push(`--${k}`, v);
	return out;
}

type Run = {
	groupStart: number | null;
	validity?: { valid: boolean };
	proxy?: { queued: number; forwarded: number };
	summary: (Partial<Watch> & { peer: string; source: boolean; syncs?: number[]; lag?: number; left: number | null; isolated?: unknown[]; control?: { n: number; delivered?: number; missed: number; p95: number | null } | null })[];
	published?: ControlPublish[];
	applied?: Record<string, Record<string, number>>;
	chatSync?: { peer: string; messages: number; ms: number | null; bytes: number | null };
	samples: { t: number; peers: Record<string, { player?: { started: boolean; joining: boolean; stalling: boolean; gone: boolean; lag?: number }; state?: { buf?: number } }> }[];
};
const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[(b.length - 1) >> 1] : null; };

/** What a run comes to. `watch`: what interrupted its viewers (cowatch-bench-lib.ts interruptions). `lagging`: seconds
 * behind the room on average, while playing. */
function digest(j: Run) {
	const viewers = j.summary.filter((x) => !x.source), syncs = viewers.flatMap((x) => x.syncs ?? []);
	const lags = viewers.filter((x) => x.left === null).map((x) => x.lag ?? 0);
	const least: number[] = [];
	for (const { peer } of viewers) {
		let m = Infinity;
		for (const s of j.samples) {
			const p = s.peers[peer];
			if (p?.player?.started && !p.player.joining && !p.player.gone && p.state?.buf != null && s.t >= (j.groupStart ?? 0) + 2) m = Math.min(m, p.state.buf);
		}
		if (m < Infinity) least.push(m);
	}
	let lag = 0, playing = 0;
	for (const s of j.samples) {
		if (s.t < (j.groupStart ?? Infinity)) continue;
		for (const { peer } of viewers) {
			const p = s.peers[peer]?.player;
			if (!p || p.gone) continue;
			if (!p.joining) { lag += p.lag ?? 0; playing++; }
		}
	}
	const watch = interruptions(Object.fromEntries(viewers.map((x) => [x.peer, x])));
	// The worst peer's p95 over room links: one that never applied what was at its p95 is worst of all (Infinity).
	const control = controlVerdict(latencyOf(j), present(j), CONTROL_LIMIT);
	return {
		control, chatSync: j.chatSync ?? null,
		start: j.groupStart, valid: !!j.validity?.valid, syncs, syncMedian: median(syncs), syncMost: syncs.length ? Math.max(...syncs) : null,
		watch, lagging: lag / Math.max(1, playing),
		lag: lags.length ? Math.max(...lags) : 0, least: least.length ? Math.min(...least) : null, leastMedian: median(least),
		isolated: viewers.reduce((n, x) => n + (x.isolated?.length ?? 0), 0), drop: 100 * (j.proxy?.queued ?? 0) / Math.max(1, (j.proxy?.forwarded ?? 0) + (j.proxy?.queued ?? 0))
	};
}
const load = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Run;
/** The peers in the room at the end of a run, and each one's control over room links. */
const present = (j: Run) => j.summary.filter((x) => x.left === null).map((x) => x.peer);
const latencyOf = (j: Run): Record<string, ControlStats> =>
	Object.fromEntries(j.summary.flatMap((x) => (x.control ? [[x.peer, { ...x.control, delivered: x.control.delivered ?? x.control.n - x.control.missed }]] : [])));

function card(file: string): string {
	const d = digest(load(file)), w = d.watch;
	// to a hundredth of a percent: a second in a run of eight viewers over two minutes is a tenth
	const percent = (share: number) => `${(Math.floor(share * 10000) / 100).toFixed(2)} %`;
	return [file.replace(/^.*\//, '').replace(/\.json$/, '').padEnd(24), `start ${String(d.start ?? 'none').padEnd(5)}${d.valid ? ' ' : '*'}`,
		`sync ${[...d.syncs].sort((a, b) => a - b).map((s) => s.toFixed(1)).join(',') || '-'}`, `interrupted ${w.interrupted.toFixed(1)} s (stalled ${w.stalled.toFixed(1)}, catching up ${w.catching.toFixed(1)}${w.worst ? `; worst ${w.worst.peer} ${w.worst.interrupted.toFixed(1)}` : ''})`,
		`in step ${w.inStep === null ? '-' : `${percent(w.inStep)}${w.worstInStep ? `, worst ${w.worstInStep.peer} ${percent(w.worstInStep.share)}` : ''}`}`,
		`skipped ${w.skipped.toFixed(1)} s of film`, `${w.stalls} stalls, ${w.catchUps} catch-ups, ${w.restarts} restarts`, `lag ${d.lagging.toFixed(1)} on average, ${d.lag.toFixed(1)} at most`,
		`least buffer ${d.least === null ? '-' : `${d.least.toFixed(0)}, median ${d.leastMedian!.toFixed(0)}`}`, `isolated ${d.isolated}`, `drop ${d.drop.toFixed(2)} %`,
		`control p95 ${d.control.worst ? `${d.control.worst.p95 === null ? 'missed' : `${d.control.worst.p95} ms`} (${d.control.worst.peer}, n ${d.control.worst.n})` : '-'}${d.control.pass ? '' : '!'}`,
		...(d.chatSync ? [`chat sync ${d.chatSync.messages} in ${d.chatSync.ms === null ? 'never' : `${(d.chatSync.ms / 1000).toFixed(2)} s, ${((d.chatSync.bytes ?? 0) / 1024).toFixed(0)} KiB of frames`}`] : [])].join(' | ');
}

function compare(dir: string, labels: string[]) {
	const runs = new Map<string, Map<string, { seed: number; d: ReturnType<typeof digest> }[]>>();
	for (const f of readdirSync(dir).sort()) {
		const m = /^(.+)\.(\w+)\.(\d+)\.json$/.exec(f);
		if (!m || !labels.includes(m[1])) continue;
		let d;
		try { d = digest(load(`${dir}/${f}`)); } catch { continue; } // another kind of file, or one still being written
		const of = runs.get(m[2]) ?? runs.set(m[2], new Map()).get(m[2])!;
		(of.get(m[1]) ?? of.set(m[1], []).get(m[1])!).push({ seed: +m[3], d });
	}
	const list = (a: { seed: number; d: ReturnType<typeof digest> }[], f: (d: ReturnType<typeof digest>) => number | null, k = 1, mark = false) =>
		[...a].sort((x, y) => x.seed - y.seed).map(({ d }) => (f(d)?.toFixed(k) ?? '-') + (mark && !d.valid ? '*' : '')).join(' ').padEnd(18);
	for (const [name, of] of [...runs].sort()) for (const label of labels) {
		const a = of.get(label);
		if (a) console.log(name.padEnd(11), label.padEnd(10), 'start', list(a, (d) => d.start, 1, true), '| interrupted', list(a, (d) => d.watch.interrupted), '| in step %', list(a, (d) => (d.watch.inStep === null ? null : d.watch.inStep * 100), 2), '| skipped', list(a, (d) => d.watch.skipped), '| sync median', list(a, (d) => d.syncMedian), 'most', list(a, (d) => d.syncMost), '| least buffer', list(a, (d) => d.least, 0), '| lag', list(a, (d) => d.lag), '| control p95', list(a, (d) => d.control.worst?.p95 ?? null, 0));
	}
}

/** Each block a viewer got whole in the window, from its first ask there: until the holder that brought it had it (lacks),
 * until that holder's first frame of it (queued), until whole (transfer). */
function waits(runFile: string, framesFile: string, at: number, windowS: number) {
	type Ask = [number, string, string, number, number, number, number, string];
	type Frame = [number, string, string, number, number, number, number];
	const j = load(runFile), f = JSON.parse(readFileSync(framesFile, 'utf8')) as { goAt: number; logs: Record<string, { ask: Ask[]; in: Frame[] }> };
	const BLOCK = 262144, from = f.goAt - j.groupStart! * 1000 + at * 1000, to = from + windowS * 1000;
	const viewers = Object.keys(f.logs).filter((k) => k !== 'src'), key = (i: number, off: number) => `${i}:${Math.floor(off / BLOCK)}`;
	const whole = new Map<string, Map<string, number>>();
	for (const p of viewers) {
		const got = new Map<string, number>(), w = new Map<string, number>();
		for (const [t, , , r, i, off, len] of f.logs[p].in) {
			if (r !== 1) continue;
			const k = key(i, off), n = (got.get(k) ?? 0) + len - 12;
			got.set(k, n);
			if (n >= BLOCK - 97 && !w.has(k)) w.set(k, t);
		}
		whole.set(p, w);
	}
	const tiers = new Map<number, { lacks: number[]; queued: number[]; transfer: number[]; all: number[]; source: number; again: number }>();
	for (const p of viewers) {
		const asks = new Map<string, { t: number; holder: string; p: number }[]>(), first = new Map<string, number>(), sender = new Map<string, string>();
		for (const [t, holder, , r, i, b, q] of f.logs[p].ask) {
			if (r !== 1 || t < from || t > to) continue;
			const k = `${i}:${b}`;
			(asks.get(k) ?? asks.set(k, []).get(k)!).push({ t, holder, p: q });
		}
		for (const [t, by, , r, i, off] of f.logs[p].in) {
			if (r !== 1) continue;
			const k = key(i, off);
			if (!first.has(`${k}|${by}`)) first.set(`${k}|${by}`, t);
			sender.set(k, by);
		}
		for (const [k, list] of asks) {
			const done = whole.get(p)!.get(k);
			if (!done || done < from || done > to) continue;
			const by = sender.get(k)!, mine = list.filter((a) => a.holder === by).at(-1) ?? list.at(-1)!, start = list[0].t, began = first.get(`${k}|${by}`) ?? done;
			const had = by === 'src' ? -Infinity : whole.get(by)?.get(k) ?? Infinity, has = Math.max(mine.t, Math.min(had, began));
			const tier = Math.max(...list.map((a) => a.p)), x = tiers.get(tier) ?? tiers.set(tier, { lacks: [], queued: [], transfer: [], all: [], source: 0, again: 0 }).get(tier)!;
			x.lacks.push(Math.max(0, has - start)); x.queued.push(Math.max(0, began - has)); x.transfer.push(Math.max(0, done - began)); x.all.push(done - start);
			if (by === 'src') x.source++;
			if (list.length > 1) x.again++;
		}
	}
	const mean = (a: number[]) => (a.reduce((p, q) => p + q, 0) / Math.max(1, a.length) / 1000).toFixed(2);
	for (const [tier, x] of [...tiers].sort((a, b) => b[0] - a[0]))
		console.log(`priority ${tier}: ${x.all.length} blocks, ${x.source} from the source, ${x.again} asked more than once; mean s: lacks ${mean(x.lacks)}, queued ${mean(x.queued)}, transfer ${mean(x.transfer)}; all ${mean(x.all)}`);
}

/** Per scenario of `label`'s runs, every seed's control samples pooled per peer, and the verdict on them. */
function pool(dir: string, label: string) {
	const runs = new Map<string, { seed: number; j: Run }[]>();
	for (const f of readdirSync(dir).sort()) {
		const m = /^(.+)\.(\w+)\.(\d+)\.json$/.exec(f);
		if (!m || m[1] !== label) continue;
		let j;
		try { j = load(`${dir}/${f}`); } catch { continue; }
		(runs.get(m[2]) ?? runs.set(m[2], []).get(m[2])!).push({ seed: +m[3], j });
	}
	for (const [name, list] of [...runs].sort()) {
		const waits: Record<string, number[]> = {}, here = new Set<string>(), missing: string[] = [];
		for (const { seed, j } of list.sort((a, b) => a.seed - b.seed)) {
			for (const [peer, w] of Object.entries(controlWaits(j.published ?? [], j.applied ?? {}))) (waits[peer] ??= []).push(...w);
			for (const peer of present(j)) here.add(peer);
			missing.push(...controlVerdict(latencyOf(j), present(j), CONTROL_LIMIT).missing.map((r) => `seed ${seed} ${r}`));
		}
		const stats = Object.fromEntries(Object.entries(waits).map(([peer, w]) => [peer, controlStats(w)]));
		const v = controlVerdict(stats, [...here], CONTROL_LIMIT), reasons = [...missing, ...v.reasons];
		console.log(`${name.padEnd(11)} seeds ${list.map((x) => x.seed).join(',')}: p95 ms ${Object.entries(stats).map(([p, x]) => `${p} ${x.p95 ?? 'missed'} (n ${x.n})`).join(', ')}` +
			`${v.worst ? `; worst ${v.worst.peer} ${v.worst.p95 ?? 'missed'} (n ${v.worst.n})` : ''} against ${CONTROL_LIMIT}: ${reasons.length ? `FAIL (${reasons.join('; ')})` : 'pass'}`);
	}
}

function run(dir: string, label: string, seed: number, scenarios: string[], frames: boolean, more: string[]) {
	for (const name of scenarios) {
		const a = args(name, seed), base = `${dir}/${label}.${name}.${seed}`; // bad names stop here, before any wait
		while (loadavg()[0] >= 5) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); // a loaded machine makes a run invalid
		const log = openSync(`${base}.log`, 'w');
		const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/cowatch-bench.ts', ...a, '--state', '--no-tap', '--json', `${base}.json`, ...(frames ? ['--frames', `${base}.frames.json`] : []), ...more], { stdio: ['ignore', log, log] });
		closeSync(log);
		console.log(`${base}: exit ${r.status}`);
	}
}

const [what, ...rest] = process.argv.slice(2);
if (what === 'args') console.log(args(rest[0], Number(rest[1]) || 1).join('\n'));
else if (what === 'card') for (const f of rest) console.log(card(f));
else if (what === 'compare') compare(rest[0], rest.slice(1));
else if (what === 'pool') pool(rest[0], rest[1]);
else if (what === 'waits') waits(rest[0], rest[1], Number(rest[2]), Number(rest[3]) || 25);
else if (what === 'run') {
	const cut = rest.includes('--') ? rest.indexOf('--') : rest.length, own = rest.slice(3, cut);
	run(rest[0], rest[1], Number(rest[2]), own.filter((x) => x !== '--frames'), own.includes('--frames'), rest.slice(cut + 1));
}
else throw new Error('usage: args <scenario> [seed] | run <dir> <label> <seed> <scenario>... [--frames] [-- <bench options>] | card <run.json>... | pool <dir> <label> | compare <dir> <label>... | waits <run.json> <frames.json> <at s> [window s]');
