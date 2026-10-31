// Pure cost estimator: per-kind rates (µUSD per unit) times what the job is, plus a fit from finished jobs. No Convex imports.
export type Kind = 'transcribe' | 'gloss' | 'align' | 'readings' | 'influence';
export const KINDS: readonly Kind[] = ['transcribe', 'gloss', 'align', 'readings', 'influence'];
// What a job is estimated on. srcChars, trChars: code points of the subtitles' dialogue (analyse.ts), or for srcChars,
// when srcGuessed, minutes × cpm (transcription, additions). noGloss: subtitles added from a video, with no gloss to pay
// for. Their influences go by their own dialogue, trChars, or the source's if that's more: a long cue merges every source
// cue it overlaps (pair.build_units), so few characters of track can still be a whole film of questions.
export type Q = { minutes: number; transcriber?: string; srcChars: number; srcGuessed: boolean; trChars: number;
                  mms: boolean; aids: boolean; translations: number; noGloss?: boolean };
export type Estimator = { rates: Record<string, number>; low: number; high: number; cpm: number; n: number;
                          r2: Partial<Record<Kind, number>>; fittedAt: number };
// Gloss, influence and cpm as measured on a 23-minute Japanese episode transcribed and translated twice (2026-10-30:
// 4,956 characters of dialogue, $0.0022 of gloss, $0.38 of influence); transcription kept above its $0.0017 a minute.
export const DEFAULT_ESTIMATOR: Estimator = {
	rates: { 'transcribe:microsoft/mai-transcribe-2': 2000, 'transcribe:elevenlabs/scribe-v2': 2000, align: 1000, gloss: 0.5, readings: 1, influence: 40 },
	low: 0.7, high: 1.3, cpm: 220, n: 0, r2: {}, fittedAt: 0
};
const MIN_ROWS = 20;

/** The x each kind's cost is proportional to. */
export function variable(q: Q, kind: Kind): number {
	switch (kind) {
		case 'transcribe': return q.transcriber ? q.minutes : 0;
		case 'gloss': return q.noGloss ? 0 : q.srcChars;
		case 'align': return q.mms ? q.minutes : 0;
		case 'readings': return q.aids ? q.srcChars : 0;
		case 'influence': return (q.noGloss ? Math.max(q.trChars, q.srcChars) : q.srcChars) * q.translations;
	}
}
/** Which rate a kind uses: one per transcriber, otherwise the kind's name. */
export function rateKey(q: Q, kind: Kind): string { return kind === 'transcribe' ? `transcribe:${q.transcriber}` : kind; }

function rateOf(q: Q, kind: Kind, e: Estimator): number {
	const r = e.rates[rateKey(q, kind)];
	if (r !== undefined || kind !== 'transcribe') return r ?? 0;
	// A transcriber with no rate costs as the dearest known one.
	return Math.max(0, ...Object.entries(e.rates).filter(([k]) => k.startsWith('transcribe:')).map(([, v]) => v));
}
/** µUSD per kind, fractional. */
export function predict(q: Q, e: Estimator): Record<Kind, number> {
	const out = {} as Record<Kind, number>;
	for (const k of KINDS) { const x = variable(q, k); out[k] = x > 0 ? rateOf(q, k, e) * x : 0; }
	return out;
}
const total = (p: Record<Kind, number>) => KINDS.reduce((s, k) => s + p[k], 0);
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

/** Least squares through the origin per rate key, then the spread of actual ÷ predicted. Null below 20 rows. */
export function fit(rows: Row[], now: number, base: Estimator = DEFAULT_ESTIMATOR): Estimator | null {
	if (rows.length < MIN_ROWS) return null;
	const sums: Record<string, { xy: number; xx: number }> = {};
	for (const { q, costs } of rows) for (const k of KINDS) {
		const x = variable(q, k), y = costs[k];
		if (!(x > 0) || y === undefined) continue;
		const s = (sums[rateKey(q, k)] ??= { xy: 0, xx: 0 });
		s.xy += x * y; s.xx += x * x;
	}
	const rates = { ...base.rates };
	for (const [key, s] of Object.entries(sums)) if (s.xx > 0) rates[key] = s.xy / s.xx;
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
		const pts = rows.filter(({ q, costs }) => variable(q, k) > 0 && costs[k] !== undefined)
			.map(({ q, costs }) => ({ y: costs[k]!, p: predict(q, e)[k] }));
		if (!pts.length) continue;
		const mean = pts.reduce((s, t) => s + t.y, 0) / pts.length;
		const ssRes = pts.reduce((s, t) => s + (t.y - t.p) ** 2, 0), ssTot = pts.reduce((s, t) => s + (t.y - mean) ** 2, 0);
		e.r2[k] = ssTot > 0 ? 1 - ssRes / ssTot : ssRes < 1e-9 ? 1 : 0;
	}
	return e;
}
