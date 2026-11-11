// Pure helpers for the watch-together bench (cowatch-bench.ts) and its matrix (cowatch-matrix.ts): the start-speed
// bounds of the design note, the validity checks, and small parsers.
import { TEXT } from '../src/lib/cowatch/room/wire';

/** Validity limits (design note §5): a run past any of them is INVALID. */
export const LIMITS = { proxyP99Ms: 5, lagP99Ms: 50, loadPerCore: 0.8 };
/** Calibration: the proxy is safe up to the aggregate rate whose delivery lateness p99 stays under this. */
export const SAFE_P99_MS = 2;
/** Headers a UDP datagram carries on the wire: Ethernet 14 + IPv4 20 + UDP 8 bytes. */
export const WIRE_OVERHEAD = 42;
/** A datagram's size against a link cap: links are wire rates on both backends, as the kernel backend's tbf counts them. */
export const wireBytes = (payload: number) => payload + WIRE_OVERHEAD;

/** A peer's link: round trip (ms), loss (%), up and down (Mbit/s, wire rates; 0: no cap), queue (ms at the rate). */
export type Net = { rtt: number; loss: number; up: number; down: number; queue: number };
/** A peer of a run: the first is the source. */
export type Spec = { name: string; machine: 'local' | 'remote'; source: boolean; nat: string | null; net: Net };
/** The link a peer has unless --net or its own entries say otherwise. */
export const NET: Net = { rtt: 0, loss: 0, up: 0, down: 0, queue: 100 };
/** "rtt=40,up=20,nat=symmetric" over `base`. */
export function net(text: string | undefined, base: Net): { net: Net; nat: string | null } {
	const n = { ...base };
	let nat: string | null = null;
	for (const kv of (text ?? '').split(',').filter(Boolean)) {
		const [k, v] = kv.split('=');
		if (k === 'nat' && ['open', 'cone', 'symmetric', 'unknown'].includes(v)) { nat = v; continue; }
		if (!(k in n) || !Number.isFinite(Number(v))) throw new Error(`bad --net entry ${kv}`);
		n[k as keyof Net] = Number(v);
	}
	return { net: n, nat };
}
/** The bench's --peers ("src@local[up=30] a@local b@remote[nat=symmetric]"), each over --net's link. */
export function parsePeers(peers: string, netText?: string): Spec[] {
	const defaults = net(netText, NET);
	if (defaults.nat) throw new Error('nat= is per peer');
	const specs: Spec[] = peers.trim().split(/\s+/).map((p, k) => {
		const m = /^(\w+)@(local|remote)(?:\[(.*)\])?$/.exec(p);
		if (!m) throw new Error(`bad peer ${p}`);
		return { name: m[1], machine: m[2] as Spec['machine'], source: k === 0, ...net(m[3], defaults.net) };
	});
	if (specs.length < 2) throw new Error('a source and at least one viewer');
	if (new Set(specs.map((s) => s.name)).size !== specs.length) throw new Error('peer names repeat');
	return specs;
}

/** The links of cowatch-chaos.ts's scenarios (and cowatch-live.ts's --link), as --net gives them. The usual one. */
export const BASE = 'up=50,down=50,rtt=40';
/** Access links of kinds people have. */
export const PROFILES = {
	fibre: 'up=100,down=100,rtt=20',
	cable: 'up=20,down=100,rtt=40',
	dsl: 'up=8,down=40,rtt=50',
	wifi: 'up=30,down=30,rtt=60,loss=0.5',
	lte: 'up=10,down=30,rtt=90,loss=1',
	far: 'up=50,down=50,rtt=250'
};
/** The conventional cases, for regression: no disturbance. */
export const PLAIN: Record<string, { peers: number; link: string }> = {
	e50: { peers: 8, link: BASE },
	f100: { peers: 4, link: 'up=100,down=100,rtt=40' },
	c20: { peers: 8, link: 'up=20,down=20,rtt=40' },
	tight: { peers: 8, link: 'up=10,down=20,rtt=40' },
	asym: { peers: 8, link: 'up=8,down=50,rtt=40' },
	loss: { peers: 8, link: 'up=20,down=20,rtt=40,loss=1' }
};
/** --raw: the seconds of the run each association's rate is averaged over (design note §7), clipped to the run. */
export const RAW_WINDOW = [10, 30] as const;
/** --raw: the associations (by id) whose rate is under `share` of the fastest other's. A lone association never starves. */
export function starving(mbit: Record<string, number>, share = 0.2): string[] {
	const ids = Object.keys(mbit);
	return ids.filter((id) => mbit[id] < share * Math.max(0, ...ids.filter((x) => x !== id).map((x) => mbit[x])));
}

export type Quantiles = { n: number; p50: number; p99: number; max: number };

/** Nearest-rank quantiles of a list of values (ms). Empty: zeros, n 0. */
export function quantiles(values: number[]): Quantiles {
	if (!values.length) return { n: 0, p50: 0, p99: 0, max: 0 };
	const s = [...values].sort((a, b) => a - b), at = (q: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
	return { n: s.length, p50: at(0.5), p99: at(0.99), max: s[s.length - 1] };
}

/** Fixed-bin histogram for millions of samples (the proxy's packets): `step` ms bins up to `top` ms, above that one bin;
 * the max is exact. Quantiles are the upper edge of their bin (the max, if lower). */
export class Histogram {
	private bins: Uint32Array;
	n = 0;
	max = 0;
	constructor(readonly step = 0.05, readonly top = 1000) { this.bins = new Uint32Array(Math.ceil(top / step) + 1); }
	add(v: number) {
		const x = Math.max(0, v);
		this.bins[Math.min(this.bins.length - 1, Math.floor(x / this.step))]++;
		this.n++;
		if (x > this.max) this.max = x;
	}
	quantile(q: number): number {
		if (!this.n) return 0;
		const rank = Math.max(1, Math.ceil(q * this.n));
		for (let i = 0, seen = 0; i < this.bins.length; i++) {
			seen += this.bins[i];
			if (seen >= rank) return i === this.bins.length - 1 ? this.max : Math.min(this.max, (i + 1) * this.step);
		}
		return this.max;
	}
	summary(): Quantiles { return { n: this.n, p50: this.quantile(0.5), p99: this.quantile(0.99), max: this.max }; }
	reset() { this.bins.fill(0); this.n = 0; this.max = 0; }
}

/** A link rate as the bounds take it: 0 (no cap) is unlimited. */
const cap = (mbit: number) => (mbit > 0 ? mbit : Infinity);

export type Scenario = {
	/** Source upload, Mbit/s (0: uncapped). */
	U: number;
	/** Each viewer's upload and download, Mbit/s (0: uncapped). */
	viewers: { up: number; down: number }[];
	/** Stream bitrate, Mbit/s. */
	bitrate: number;
	/** Seconds of stream a viewer needs before it plays (JOIN_BUFFER). */
	buffer: number;
	/** Mbit of meta every viewer fetches before its player reads the video (0 if omitted): part of the start prefix. */
	meta?: number;
};
export type Bounds = {
	/** Start prefix every viewer needs, Mbit: the meta and bitrate × buffer. */
	B: number;
	/** Per viewer, the star's start time B / min(dᵢ, U/N), s. */
	star: number[];
	/** The fluid optimum max(B/U, B/d_min, N·B/(U + Σuᵢ)), s, and its three terms. */
	opt: number;
	terms: { source: number; download: number; network: number };
};
/** The design note's §1 bounds. Uncapped links count as unlimited: a term they make 0 drops out. */
export function bounds(s: Scenario): Bounds {
	const B = s.bitrate * s.buffer + (s.meta ?? 0), N = s.viewers.length, U = cap(s.U);
	const downs = s.viewers.map((v) => cap(v.down)), ups = s.viewers.map((v) => cap(v.up));
	const star = downs.map((d) => B / Math.min(d, U / N));
	const terms = { source: B / U, download: B / Math.min(...downs), network: N * B / (U + ups.reduce((a, b) => a + b, 0)) };
	return { B, star, opt: Math.max(terms.source, terms.download, terms.network), terms };
}
/** T / bound, or null where the bound is 0 (no link limits the start). */
export const ratio = (t: number | null | undefined, bound: number) => (t == null || !(bound > 0) || !Number.isFinite(bound) ? null : t / bound);

/** The highest aggregate rate the network of a scenario could carry through the proxy, Mbit/s: every useful byte crosses
 * one upload and one download. A viewer's upload helps only with another viewer to send to. Infinity: no cap limits it. */
export function usefulRate(s: Pick<Scenario, 'U' | 'viewers'>): number {
	const up = cap(s.U) + (s.viewers.length > 1 ? s.viewers.reduce((a, v) => a + cap(v.up), 0) : 0);
	return Math.min(up, s.viewers.reduce((a, v) => a + cap(v.down), 0));
}
/** Common factor (≤ 1) to scale a scenario's rates by so its aggregate stays within `share` of the proxy's safe rate. */
export function scaleFactor(aggregate: number, safe: number, share = 0.5): number {
	if (!(safe > 0) || !Number.isFinite(aggregate) || aggregate <= share * safe) return 1;
	return (share * safe) / aggregate;
}

export type LoadSample = { t: number; load1: number };
export type MachineLoad = { cores: number; samples: LoadSample[] };
/** Why a run is INVALID (none: valid). */
export function invalid(v: { proxy: Quantiles | null; pages: Record<string, Quantiles>; load: Record<string, MachineLoad> }): string[] {
	const out: string[] = [];
	if (v.proxy && v.proxy.n && v.proxy.p99 > LIMITS.proxyP99Ms) out.push(`proxy lateness p99 ${v.proxy.p99.toFixed(1)} ms > ${LIMITS.proxyP99Ms} ms`);
	for (const [name, q] of Object.entries(v.pages))
		if (q.p99 > LIMITS.lagP99Ms) out.push(`${name} event-loop lag p99 ${q.p99.toFixed(0)} ms > ${LIMITS.lagP99Ms} ms`);
	for (const [machine, l] of Object.entries(v.load)) {
		const worst = Math.max(0, ...l.samples.map((s) => s.load1));
		if (worst > LIMITS.loadPerCore * l.cores) out.push(`${machine} 1-min load ${worst.toFixed(1)} > ${LIMITS.loadPerCore} × ${l.cores} cores`);
	}
	return out;
}

/** `sysctl -n vm.loadavg` ("{ 3.39 3.14 3.12 }") to [1, 5, 15]-minute loads, or null. */
export function parseLoadavg(text: string): [number, number, number] | null {
	const m = /\{?\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(text);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** ps's cumulative CPU time ("1:02.50", "1:02:03", "2-01:02:03") in seconds. */
export function cpuTime(text: string): number {
	const [days, rest] = text.includes('-') ? text.split('-') : ['0', text];
	return rest.split(':').reduce((acc, part) => acc * 60 + Number(part), 0) + Number(days) * 86_400;
}
/** CPU seconds used by `root` and all its descendants, from `ps -A -o pid=,ppid=,time=`. */
export function treeCpu(ps: string, root: number): number {
	const rows = ps.trim().split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r.length >= 3)
		.map(([pid, ppid, time]) => ({ pid: Number(pid), ppid: Number(ppid), cpu: cpuTime(time) }));
	const kids = new Map<number, number[]>();
	for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]);
	const cpu = new Map(rows.map((r) => [r.pid, r.cpu]));
	let total = 0;
	for (const stack = [root], seen = new Set<number>(); stack.length;) {
		const pid = stack.pop()!;
		if (seen.has(pid)) continue;
		seen.add(pid);
		total += cpu.get(pid) ?? 0;
		stack.push(...(kids.get(pid) ?? []));
	}
	return total;
}

/** A small seeded generator (mulberry32), for scenarios with a reproducible random mix of links. */
export function seeded(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** A VBR film's bytes over time (--vbr): `pattern` is "seconds:multiplier,..." of the average bitrate, repeated over the
 * film's `duration`, scaled so the film is `size` bytes. Its points [seconds, byte], from [0, 0] to [duration, size],
 * with the bytes linear between them. */
export function vbrMap(pattern: string, duration: number, size: number): [number, number][] {
	const parts = pattern.split(',').map((p) => p.split(':').map(Number));
	if (!parts.length || parts.some((p) => p.length !== 2 || !(p[0] > 0) || !(p[1] > 0))) throw new Error(`bad --vbr ${pattern}`);
	const raw: [number, number][] = [[0, 0]];
	for (let t = 0, b = 0, k = 0; t < duration; k++) {
		const [s, m] = parts[k % parts.length], end = Math.min(duration, t + s);
		b += (end - t) * m;
		raw.push([end, b]);
		t = end;
	}
	const scale = size / raw[raw.length - 1][1];
	return raw.map(([t, b]) => [t, Math.round(b * scale)]);
}
/** The byte a `vbrMap` puts `seconds` at. */
export function vbrByte(map: readonly (readonly [number, number])[], seconds: number): number {
	let k = 0;
	while (k + 2 < map.length && map[k + 1][0] <= seconds) k++;
	const [t, b] = map[k], [t1, b1] = map[k + 1];
	return Math.min(map[map.length - 1][1], Math.max(0, b + ((seconds - t) / (t1 - t)) * (b1 - b)));
}
/** The film's index for a `vbrMap` (--index): an entry every `every` seconds, as a container's keyframes give one. */
export function vbrIndex(map: readonly (readonly [number, number])[], every = 2): [number, number][] {
	const [duration, size] = map[map.length - 1], out: [number, number][] = [];
	for (let t = 0; t < duration; t += every) {
		const b = Math.floor(vbrByte(map, t));
		if (b < size && (!out.length || b > out[out.length - 1][1])) out.push([t, b]);
	}
	return out;
}

/** Control over room links passes if every peer's p95 is at most START_DELAY + this, ms (the room mesh's design, Testing). */
export const CONTROL_MARGIN_MS = 250;
/** A `playback` a peer published over its room links (the bench, every 2 s while playing): who, its `at` (ms, the clock the
 * pages share), and the peers in the room then, that should apply it (one whose room links never opened among them).
 * `dark`: the peers whose path the bench had cut just then (--swing out): no room link carries anything to or from one,
 * so nothing is expected of it, or of the others when it is the one publishing. One whose path is back is expected to
 * apply what comes from then on: a room that is slow to mend still shows. */
export type ControlPublish = { by: string; at: number; to: string[]; dark?: string[] };
/** Of the others' publishes a peer should have applied: how many (n), how many it did (delivered) and didn't (missed: a
 * later one overtook it, or it never came), and the nearest-rank p95 of applied − at, ms (null: a missed one is at it). */
export type ControlStats = { n: number; delivered: number; missed: number; p95: number | null };
/** Per peer, applied − at of each of the others' publishes it should have applied, ms (Infinity: it never did).
 * `applied`: per peer, when (ms) it first applied the playback stamped `at`, by `at`. */
export function controlWaits(published: ControlPublish[], applied: Record<string, Record<string, number>>): Record<string, number[]> {
	const waits: Record<string, number[]> = {};
	for (const { by, at, to, dark } of published) for (const peer of to) {
		if (peer === by || dark?.includes(by) || dark?.includes(peer)) continue;
		const t = applied[peer]?.[String(at)];
		(waits[peer] ??= []).push(t === undefined ? Infinity : t - at);
	}
	return waits;
}
export function controlStats(waits: number[]): ControlStats {
	const s = [...waits].sort((a, b) => a - b), p95 = s[Math.max(0, Math.ceil(0.95 * s.length) - 1)], missed = s.filter((x) => x === Infinity).length;
	return { n: s.length, delivered: s.length - missed, missed, p95: Number.isFinite(p95) ? p95 : null };
}
/** controlStats per peer of controlWaits. */
export function controlLatency(published: ControlPublish[], applied: Record<string, Record<string, number>>): Record<string, ControlStats> {
	return Object.fromEntries(Object.entries(controlWaits(published, applied)).map(([peer, w]) => [peer, controlStats(w)]));
}
/** Whether control over room links passed: never on missing data. It fails if any peer present has no sample delivered
 * (nothing published counts), or a p95 over `limit` ms or missed. `missing`: the reasons that are missing data. `worst`:
 * the present peer with the highest p95 (missed highest of all). */
export function controlVerdict(latency: Record<string, ControlStats>, present: string[], limit: number) {
	const missing: string[] = [], over: string[] = [];
	if (!present.some((p) => latency[p]?.n)) missing.push('nothing published');
	let worst: { peer: string; p95: number | null; n: number } | null = null;
	for (const peer of present) {
		const x = latency[peer];
		if (!x?.delivered) { missing.push(`${peer}: no sample delivered`); continue; }
		if (x.p95 === null || x.p95 > limit) over.push(`${peer}: p95 ${x.p95 ?? 'missed'} (n ${x.n}) over ${limit} ms`);
		if (!worst || x.p95 === null || (worst.p95 !== null && x.p95 > worst.p95)) worst = { peer, p95: x.p95, n: x.n };
	}
	const reasons = [...missing, ...over];
	return { pass: !reasons.length, worst, reasons, missing };
}

const KANA_KANJI = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん日本語字幕映画学習友達一緒見';
/** The chat a room holds for --chat: `n` messages, every fifth TEXT (500) CJK characters (1500 bytes of UTF-8, the most a
 * message holds), the rest 1–200 characters of words, from `seed`. */
export function chatTexts(n: number, seed: number): string[] {
	const random = seeded(seed), pick = (s: string) => s[Math.floor(random() * s.length)];
	const words = ['the', 'film', 'wait', 'pause', 'here', 'again', 'what', 'did', 'she', 'say', 'subtitles', 'ok', 'lol', 'back', 'in', 'a', 'minute'];
	return Array.from({ length: n }, (_, i) => {
		if (i % 5 === 0) return Array.from({ length: TEXT }, () => pick(KANA_KANJI)).join('');
		const length = 1 + Math.floor(random() * 200);
		let text = '';
		while (text.length < length) text += `${words[Math.floor(random() * words.length)]} `;
		return text.slice(0, length).trim() || 'ok';
	});
}

/** A viewer's seconds while the room played, from when it first came in, each in one place: `watching` (its video
 * moved), `stalled` (it should have played and didn't move: it had no data, or was stuck with it), `catching` (paused while it came in again, having fallen
 * behind or stuck) and `seeking` (paused while it came in after the room's seek or its own arrival, which is nobody's
 * interruption). `skipped`: seconds of film it never showed, jumped over when it caught up. And how often: `stalls`,
 * `catchUps` (it fell behind by the catch-up distance) and `restarts` (its video was stuck with its data there). */
export type Watch = { watching: number; stalled: number; catching: number; seeking: number; skipped: number; stalls: number; catchUps: number; restarts: number };

/** What interrupted a run's viewers. `interrupted`: the seconds the film played for the room and not for a viewer,
 * through nobody's choice: stalled and catching up, all viewers together, and the `worst` one's. `skipped` is beside
 * it, not on top: mostly the same seconds, the ones never shown at all and not shown late. `inStep`: the share of that
 * time a viewer's video moved, over all viewers and for the worst (null for a run from before the ledger, which has
 * its stalled seconds and no catching up: its viewers stayed behind). */
export function interruptions(viewers: Record<string, Partial<Watch>>) {
	const rows = Object.entries(viewers).map(([peer, w]) => {
		const stalled = w.stalled ?? 0, catching = w.catching ?? 0, interrupted = stalled + catching;
		const played = w.watching === undefined ? null : w.watching + interrupted;
		return { peer, stalled, catching, interrupted, watching: w.watching, share: played ? w.watching! / played : null,
			skipped: w.skipped ?? 0, stalls: w.stalls ?? 0, catchUps: w.catchUps ?? 0, restarts: w.restarts ?? 0 };
	});
	const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
	const interrupted = sum((r) => r.interrupted), shared = rows.filter((r) => r.share !== null);
	const watching = sum((r) => r.watching ?? 0);
	const worst = rows.reduce<(typeof rows)[number] | null>((a, r) => (r.interrupted > (a?.interrupted ?? 0) ? r : a), null);
	const least = shared.reduce<(typeof rows)[number] | null>((a, r) => (r.share! < (a?.share ?? 1) ? r : a), null);
	return {
		interrupted, stalled: sum((r) => r.stalled), catching: sum((r) => r.catching), skipped: sum((r) => r.skipped),
		stalls: sum((r) => r.stalls), catchUps: sum((r) => r.catchUps), restarts: sum((r) => r.restarts),
		worst: worst && { peer: worst.peer, interrupted: worst.interrupted },
		inStep: shared.length && watching + interrupted > 0 ? watching / (watching + sum((r) => (r.share === null ? 0 : r.interrupted))) : null,
		worstInStep: least && { peer: least.peer, share: least.share! }
	};
}
