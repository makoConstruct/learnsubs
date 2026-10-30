import { expect, it } from 'vitest';
import { DEFAULT_ESTIMATOR, KINDS, predict, range, fit, type Q, type Row } from './estimator';

const supplied: Q = { minutes: 90, srcChars: 54000, srcGuessed: false, trChars: 0, mms: true, aids: false, translations: 2 };

it('predicts each kind from its own variable', () => {
	expect(predict(supplied, DEFAULT_ESTIMATOR)).toEqual({ transcribe: 0, align: 90000, gloss: 27000, readings: 0, influence: 4320000 });
});

it('an unknown transcriber costs as the dearest known one', () => {
	const e = { ...DEFAULT_ESTIMATOR, rates: { ...DEFAULT_ESTIMATOR.rates, 'transcribe:a/cheap': 1000, 'transcribe:b/dear': 5000 } };
	expect(predict({ ...supplied, transcriber: 'x/unknown' }, e).transcribe).toBe(90 * 5000);
	expect(predict({ ...supplied, transcriber: 'a/cheap' }, e).transcribe).toBe(90 * 1000);
});

it('the range is p10 to p95 × 1.2, margin included, in whole µUSD', () => {
	const r = range(supplied, DEFAULT_ESTIMATOR, 0.5);
	expect(r.low).toBe(Math.floor(4437000 * 0.7 * 1.5));
	expect(r.high).toBe(Math.ceil(4437000 * 1.3 * 1.2 * 1.5));
});

const known = { ...DEFAULT_ESTIMATOR, rates: { 'transcribe:m/a': 1700.5, 'transcribe:m/b': 2300.25, align: 1234.5, gloss: 2.75, readings: 0.9, influence: 1.6 } };
function rows(n: number): Row[] {
	return Array.from({ length: n }, (_, i) => {
		const q: Q = { minutes: 20 + i * 7, transcriber: i % 3 === 0 ? undefined : i % 3 === 1 ? 'm/a' : 'm/b', srcChars: 5000 + i * 913, srcGuessed: i % 3 !== 0,
			trChars: 4000 + i * 500, mms: i % 2 === 0, aids: i % 4 < 2, translations: 1 + (i % 3) };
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
