import { expect, it } from 'vitest';
import { DEFAULT_ESTIMATOR, KINDS, alignContainers, predict, range, fit, type Q, type Row } from './estimator';

const supplied: Q = { minutes: 90, srcChars: 54000, srcGuessed: false, trChars: 0, align: true, aids: false, translations: 2 };

it('predicts each kind from its own variable', () => {
	expect(predict(supplied, DEFAULT_ESTIMATOR)).toEqual({ transcribe: 0, align: 90 * 410 + 4 * 4000, gloss: 27000, readings: 0, influence: 4320000 });
});

it('alignment pays for its minutes and for a container per 10 minutes, up to 4, each with its startup and idle wait', () => {
	expect([1, 10, 10.5, 25, 40, 41, 180].map(alignContainers)).toEqual([1, 1, 2, 3, 4, 4, 4]);
	expect(predict({ ...supplied, minutes: 1 }, DEFAULT_ESTIMATOR).align).toBe(410 + 4000);
	expect(predict({ ...supplied, align: false }, DEFAULT_ESTIMATOR).align).toBe(0);
});

it('a rate key the stored fit lacks takes the default', () => {
	const old = { ...DEFAULT_ESTIMATOR, rates: { align: 900, gloss: 0.5 } };
	expect(predict(supplied, old).align).toBe(90 * 900 + 4 * 4000);
});

it('an unknown transcriber costs as the dearest known one', () => {
	const e = { ...DEFAULT_ESTIMATOR, rates: { ...DEFAULT_ESTIMATOR.rates, 'transcribe:a/cheap': 1000, 'transcribe:b/dear': 5000 } };
	expect(predict({ ...supplied, transcriber: 'x/unknown' }, e).transcribe).toBe(90 * 5000);
	expect(predict({ ...supplied, transcriber: 'a/cheap' }, e).transcribe).toBe(90 * 1000);
});

it('Qwen has its own rate, which a stored fit made before it still finds', () => {
	const qwen = { ...supplied, transcriber: 'qwen/qwen3-asr-1.7b' };
	expect(predict(qwen, DEFAULT_ESTIMATOR).transcribe).toBe(90 * 540);
	const old = { ...DEFAULT_ESTIMATOR, rates: { 'transcribe:microsoft/mai-transcribe-2': 2600, align: 900 } };
	expect(predict(qwen, old).transcribe).toBe(90 * 540);
});

it('the range is p10 to p95 × 1.2, margin included, in whole µUSD', () => {
	const r = range(supplied, DEFAULT_ESTIMATOR, 0.5);
	const pred = 90 * 410 + 4 * 4000 + 27000 + 4320000;
	expect(r.low).toBe(Math.floor(pred * 0.7 * 1.5));
	expect(r.high).toBe(Math.ceil(pred * 1.3 * 1.2 * 1.5));
});

const known = { ...DEFAULT_ESTIMATOR, rates: { 'transcribe:m/a': 1700.5, 'transcribe:m/b': 2300.25, align: 234.5, 'align:container': 3456.75, gloss: 2.75, readings: 0.9, influence: 1.6 } };
function rows(n: number): Row[] {
	return Array.from({ length: n }, (_, i) => {
		const q: Q = { minutes: 20 + i * 7, transcriber: i % 3 === 0 ? undefined : i % 3 === 1 ? 'm/a' : 'm/b', srcChars: 5000 + i * 913, srcGuessed: i % 3 !== 0,
			trChars: 4000 + i * 500, align: i % 2 === 0, aids: i % 4 < 2, translations: 1 + (i % 3) };
		return { q, costs: predict(q, known) };
	});
}

it('fit recovers the rates that made the costs', () => {
	const e = fit(rows(30), 123, DEFAULT_ESTIMATOR)!;
	for (const [k, v] of Object.entries(known.rates)) expect(Math.abs(e.rates[k] - v) / v).toBeLessThan(1e-9);
	expect(e.low).toBeCloseTo(1, 9); expect(e.high).toBeCloseTo(1, 9);
	for (const k of KINDS) expect(e.r2[k]).toBeCloseTo(1, 6);
	expect(e.n).toBe(30); expect(e.fittedAt).toBe(123);
});

it('fit returns null below 20 jobs', () => { expect(fit(rows(19), 1)).toBeNull(); });

it('a rate with no data keeps the base rate', () => {
	const none = rows(30).map((r) => ({ q: { ...r.q, transcriber: undefined }, costs: { ...r.costs, transcribe: undefined } }));
	const e = fit(none, 1, DEFAULT_ESTIMATOR)!;
	expect(e.rates['transcribe:microsoft/mai-transcribe-2']).toBe(DEFAULT_ESTIMATOR.rates['transcribe:microsoft/mai-transcribe-2']);
	expect(e.r2.transcribe).toBeUndefined();
});

it('cpm is the median over counted source subtitles only', () => {
	const rs = rows(30).map((r, i) => ({ ...r, q: { ...r.q, minutes: 10, srcGuessed: i >= 5, srcChars: i < 5 ? 1000 * (i + 1) : 999999 } }));
	// counted rows: 100, 200, 300, 400, 500 chars/min → median 300
	expect(fit(rs, 1)!.cpm).toBe(300);
});

it('an alignment rate the data puts at or below zero keeps the base rate, and the other is fitted to what it leaves', () => {
	// every container costs nothing: the per-container rate comes out 0, so it keeps the default and minutes take the rest
	const rs = rows(30).map((r) => ({ ...r, q: { ...r.q, align: true }, costs: { ...r.costs, align: r.q.minutes * 300 } }));
	const e = fit(rs, 1, DEFAULT_ESTIMATOR)!;
	expect(e.rates['align:container']).toBe(DEFAULT_ESTIMATOR.rates['align:container']);
	const m = rs.map((r) => r.q.minutes), c = m.map(alignContainers);
	const want = m.reduce((s, x, i) => s + x * (x * 300 - 4000 * c[i]), 0) / m.reduce((s, x) => s + x * x, 0);
	expect(e.rates.align).toBeCloseTo(want, 6);
});
