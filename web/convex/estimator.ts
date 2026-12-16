// Pure cost estimator: per-kind rates (µUSD per unit) times what the job is, plus a fit from finished jobs. No Convex imports.
export type Kind = 'transcribe' | 'gloss' | 'align' | 'readings' | 'influence';
export const KINDS: readonly Kind[] = ['transcribe', 'gloss', 'align', 'readings', 'influence'];
// What a job is estimated on. srcChars, trChars: code points of the subtitles' dialogue (analyse.ts), or for srcChars,
// when srcGuessed, minutes × cpm (transcription, additions whose source text wasn't counted). noGloss: subtitles added
// from a video, or a new job made without a gloss (`translations`: the subtitles it was given, if any), with no gloss to pay for. Their influences go by their own dialogue, trChars, or the source's if that's more: a long cue merges every source
// cue it overlaps (pair.build_units), so few characters of track can still be a whole film of questions.
export type Q = { minutes: number; transcriber?: string; srcChars: number; srcGuessed: boolean; trChars: number;
                  align: boolean; aids: boolean; translations: number; noGloss?: boolean };
export type Estimator = { rates: Record<string, number>; low: number; high: number; cpm: number; n: number;
                          r2: Partial<Record<Kind, number>>; fittedAt: number };
// Gloss, influence and cpm as measured on a 23-minute Japanese episode transcribed and translated twice (2026-10-30:
// 4,956 characters of dialogue, $0.0022 of gloss, $0.38 of influence); transcription kept above its $0.0017 a minute.
// Alignment from two cold prod jobs' wall times on a T4 at $0.59/h (1 min in 17.0 s, 5.3 min in 27.6 s): about 2.5 s a
// minute, and a container's 14.5 s startup and 10 s idle wait. Qwen (Cantonese) at $0.027 an audio hour
// (EXP/e1-transcription/results.md §9), 450 a minute, kept 20% above its price as MAI's 2000 is above its $0.10 an hour.
export const DEFAULT_ESTIMATOR: Estimator = {
	rates: { 'transcribe:microsoft/mai-transcribe-2': 2000, 'transcribe:elevenlabs/scribe-v2': 2000, 'transcribe:qwen/qwen3-asr-1.7b': 540,
		align: 410, 'align:container': 4000, gloss: 0.5, readings: 1, influence: 40 },
	low: 0.7, high: 1.3, cpm: 220, n: 0, r2: {}, fittedAt: 0
};
const MIN_ROWS = 20;

// The CTC app's batches and containers (learnsubs/ctc: engine.per_call pieces of spec.chunk_s, spec.max_containers, checked
// by tests/test_ctc_models.py): an aligned job starts a container for each 10 minutes of audio, up to 4.
export const ALIGN_BATCH_MINUTES = 10, ALIGN_CONTAINERS = 4;
export const alignContainers = (minutes: number) => Math.min(ALIGN_CONTAINERS, Math.ceil(minutes / ALIGN_BATCH_MINUTES));

/** What a kind's cost is made of: units by rate key (one rate per transcriber; alignment's minutes, and the containers it
 * starts, each billed for its startup and idle wait). Empty when the job has none of the kind. */
export function terms(q: Q, kind: Kind): Record<string, number> {
	const one = (key: string, x: number): Record<string, number> => (x > 0 ? { [key]: x } : {});
	switch (kind) {
		case 'transcribe': return q.transcriber ? one(`transcribe:${q.transcriber}`, q.minutes) : {};
		case 'gloss': return one('gloss', q.noGloss ? 0 : q.srcChars);
		case 'align': return q.align && q.minutes > 0 ? { align: q.minutes, 'align:container': alignContainers(q.minutes) } : {};
		case 'readings': return one('readings', q.aids ? q.srcChars : 0);
		case 'influence': return one('influence', (q.noGloss ? Math.max(q.trChars, q.srcChars) : q.srcChars) * q.translations);
	}
}
const has = (q: Q, kind: Kind) => Object.keys(terms(q, kind)).length > 0;

/** A key's rate: the fitted one, else the default's (a key added since the fit), else for a transcriber, the dearest known. */
function rateOf(key: string, rates: Record<string, number>): number {
	const r = rates[key] ?? DEFAULT_ESTIMATOR.rates[key];
	if (r !== undefined || !key.startsWith('transcribe:')) return r ?? 0;
	return Math.max(0, ...Object.entries(rates).filter(([k]) => k.startsWith('transcribe:')).map(([, v]) => v));
}
/** µUSD per kind, fractional. */
export function predict(q: Q, e: Estimator): Record<Kind, number> {
	const out = {} as Record<Kind, number>;
	for (const k of KINDS) out[k] = Object.entries(terms(q, k)).reduce((s, [key, x]) => s + rateOf(key, e.rates) * x, 0);
	return out;
}
const total = (p: Record<Kind, number>) => KINDS.reduce((s, k) => s + p[k], 0);
/** What a job is predicted to cost, µUSD: the estimate itself, with no margin and no range around it. */
export const predicted = (q: Q, e: Estimator) => total(predict(q, e));
/** The range shown and capped at, margin included, in whole µUSD. */
export function range(q: Q, e: Estimator, margin: number): { low: number; high: number } {
	const pred = total(predict(q, e));
	return { low: Math.floor(pred * e.low * (1 + margin)), high: Math.ceil(pred * e.high * 1.2 * (1 + margin)) };
}

export type Row = { q: Q; costs: Partial<Record<Kind, number>> };
/** Nearest-rank p-quantile of values (sorted ascending here). */
function quantile(values: number[], p: number): number {
	const v = [...values].sort((a, b) => a - b);
	return v[Math.max(0, Math.ceil(p * v.length) - 1)];
}

/** Solves a x = b (n × n) by Gaussian elimination with partial pivoting; null when a is singular. */
function solve(a: number[][], b: number[]): number[] | null {
	const n = b.length, m = a.map((row, i) => [...row, b[i]]);
	for (let c = 0; c < n; c++) {
		const p = m.slice(c).reduce((best, row, i) => (Math.abs(row[c]) > Math.abs(m[best][c]) ? c + i : best), c);
		if (Math.abs(m[p][c]) < 1e-12 * Math.max(1, ...m.map((row) => Math.abs(row[c])))) return null;
		[m[c], m[p]] = [m[p], m[c]];
		for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c] / m[c][c]; for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k]; }
	}
	return m.map((row, i) => row[n] / row[i]);
}

/** One kind's rates by least squares through the origin over its keys, from rows with its cost. A key the data can't
 * place (no units, a singular system, or a rate at or below zero) keeps `rates`' value and the others are fitted to
 * what it leaves. */
function fitKind(rows: Row[], kind: Kind, rates: Record<string, number>) {
	const pts = rows.flatMap(({ q, costs }) => (costs[kind] === undefined || !has(q, kind) ? [] : [{ x: terms(q, kind), y: costs[kind]! }]));
	let free = [...new Set(pts.flatMap((p) => Object.keys(p.x)))];
	while (free.length) {
		const fixed = (x: Record<string, number>) => Object.entries(x).reduce((s, [k, v]) => s + (free.includes(k) ? 0 : rateOf(k, rates) * v), 0);
		const xtx = free.map((a) => free.map((b) => pts.reduce((s, p) => s + (p.x[a] ?? 0) * (p.x[b] ?? 0), 0)));
		const xty = free.map((a) => pts.reduce((s, p) => s + (p.x[a] ?? 0) * (p.y - fixed(p.x)), 0));
		const r = solve(xtx, xty);
		if (r && r.every((v) => v > 0)) return void free.forEach((k, i) => (rates[k] = r[i]));
		const drop = r ? r.indexOf(Math.min(...r)) : free.length - 1; // the most negative, or with no solution the last
		free = free.filter((_, i) => i !== drop);
	}
}

/** Least squares through the origin per kind over its rate keys, then the spread of actual ÷ predicted. Null below 20 rows. */
export function fit(rows: Row[], now: number, base: Estimator = DEFAULT_ESTIMATOR): Estimator | null {
	if (rows.length < MIN_ROWS) return null;
	const rates = { ...base.rates };
	for (const k of KINDS) fitKind(rows, k, rates);
	const e: Estimator = { ...base, rates, n: rows.length, fittedAt: now, r2: {} };

	const ratios: number[] = [];
	for (const { q, costs } of rows) {
		const pred = total(predict(q, e));
		if (pred > 0) ratios.push(KINDS.reduce((s, k) => s + (costs[k] ?? 0), 0) / pred);
	}
	if (ratios.length) { e.low = quantile(ratios, 0.1); e.high = quantile(ratios, 0.95); }

	const cpms = rows.filter(({ q }) => !q.srcGuessed && q.srcChars > 0 && q.minutes > 0).map(({ q }) => q.srcChars / q.minutes);
	if (cpms.length) { const v = cpms.sort((a, b) => a - b), m = v.length >> 1; e.cpm = v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; }

	for (const k of KINDS) {
		const pts = rows.filter(({ q, costs }) => has(q, k) && costs[k] !== undefined)
			.map(({ q, costs }) => ({ y: costs[k]!, p: predict(q, e)[k] }));
		if (!pts.length) continue;
		const mean = pts.reduce((s, t) => s + t.y, 0) / pts.length;
		const ssRes = pts.reduce((s, t) => s + (t.y - t.p) ** 2, 0), ssTot = pts.reduce((s, t) => s + (t.y - mean) ** 2, 0);
		e.r2[k] = ssTot > 0 ? 1 - ssRes / ssTot : ssRes < 1e-9 ? 1 : 0;
	}
	return e;
}
