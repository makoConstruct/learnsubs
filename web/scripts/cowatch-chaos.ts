// Seeded chaos for the watch-together bench (scripts/cowatch-bench.ts), and a scorecard of its runs.
//
//   node --import tsx scripts/cowatch-chaos.ts args <scenario> [seed]    the bench's arguments, one per line
//   node --import tsx scripts/cowatch-chaos.ts card <run.json>...        one line per run: start, sync times, stalled
//                                                                        seconds, lag, least buffer, isolations, drops
//
// Every scenario stays solvable: the room's upload is above the film's demand and someone reachable holds each piece.
// Start and end buffers only compare between runs of one length, and "least buffer" only over the same playing time.
import { readFileSync } from 'node:fs';

const NAMES = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const BASE = 'up=50,down=50,rtt=40';
const PROFILES = {
	fibre: 'up=100,down=100,rtt=20',
	cable: 'up=20,down=100,rtt=40',
	dsl: 'up=8,down=40,rtt=50',
	wifi: 'up=30,down=30,rtt=60,loss=0.5',
	lte: 'up=10,down=30,rtt=90,loss=1',
	far: 'up=50,down=50,rtt=250'
};
type Plan = { peers: Record<string, string>; arrive: string[]; swing: string[]; leave: string[]; rejoin: string[]; seek: string[]; seconds: number };

function plan(name: string, seed: number): Plan {
	let x = (seed * 2654435761) >>> 0;
	const random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32; };
	const pick = <T>(a: T[]) => a[Math.floor(random() * a.length)];
	const between = (a: number, b: number) => a + random() * (b - a);
	const p: Plan = { peers: {}, arrive: [], swing: [], leave: [], rejoin: [], seek: [], seconds: 150 };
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
	if (!scenarios[name]) throw new Error(`scenarios: ${Object.keys(scenarios).join(' ')}`);
	scenarios[name]();
	return p;
}

function args(name: string, seed: number): string[] {
	const p = plan(name, seed);
	const out = ['--peers', Object.entries(p.peers).map(([n, l]) => `${n}@local[${l}]`).join(' '), '--mb', '640', '--bitrate', '6', '--meta', '2', '--seconds', String(p.seconds)];
	for (const k of ['arrive', 'swing', 'leave', 'rejoin', 'seek'] as const) for (const v of p[k]) out.push(`--${k}`, v);
	return out;
}

type Run = {
	groupStart: number | null;
	validity?: { valid: boolean };
	proxy?: { queued: number; forwarded: number };
	summary: { peer: string; source: boolean; syncs?: number[]; stalled?: number; stalls?: number; lag?: number; left: number | null; isolated?: unknown[] }[];
	samples: { t: number; peers: Record<string, { player?: { started: boolean; joining: boolean; gone: boolean }; state?: { buf?: number } }> }[];
};

function card(file: string): string {
	const j = JSON.parse(readFileSync(file, 'utf8')) as Run, viewers = j.summary.filter((x) => !x.source);
	const syncs = viewers.flatMap((x) => x.syncs ?? []).sort((a, b) => a - b);
	const sum = (k: 'stalled' | 'stalls') => viewers.reduce((n, x) => n + (x[k] ?? 0), 0);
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
	least.sort((a, b) => a - b);
	const drop = 100 * (j.proxy?.queued ?? 0) / Math.max(1, (j.proxy?.forwarded ?? 0) + (j.proxy?.queued ?? 0));
	return [file.replace(/^.*\//, '').replace(/\.json$/, '').padEnd(24), `start ${String(j.groupStart ?? 'none').padEnd(5)}${j.validity?.valid ? ' ' : '*'}`,
		`sync ${syncs.map((s) => s.toFixed(1)).join(',') || '-'}`, `stalled ${sum('stalled').toFixed(1)} s, ${sum('stalls')} stalls`, `lag max ${(lags.length ? Math.max(...lags) : 0).toFixed(1)}`,
		`least buffer ${least.length ? `${least[0].toFixed(0)}, median ${least[least.length >> 1].toFixed(0)}` : '-'}`, `isolated ${viewers.reduce((n, x) => n + (x.isolated?.length ?? 0), 0)}`, `drop ${drop.toFixed(2)} %`].join(' | ');
}

const [what, ...rest] = process.argv.slice(2);
if (what === 'args') console.log(args(rest[0], Number(rest[1]) || 1).join('\n'));
else if (what === 'card') for (const f of rest) console.log(card(f));
else throw new Error('usage: args <scenario> [seed] | card <run.json>...');
