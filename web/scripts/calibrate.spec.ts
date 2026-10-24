import { describe, expect, it } from 'vitest';
import { calibrate, inferQ, literal, otherSpend, type CalRow } from './calibrate';
import { DEFAULT_ESTIMATOR, fit, predict, type Q } from '../convex/estimator';

const base = { jobId: 'j', minutes: 10, lang: 'ru', words: 1000, srcCues: 100, costs: {} } satisfies CalRow;

describe('inferQ', () => {
	it('a transcribed job: transcriber, no mms, guessed chars, gloss from format 2', () => {
		const q = inferQ({ ...base, generated: ['src'], formatVersion: 2 })!;
		expect(q).toMatchObject({ minutes: 10, transcriber: 'microsoft/mai-transcribe-2', srcChars: 1000 * 6 + 100 * 40, srcGuessed: true, mms: false, aids: true, translations: 1 });
	});
	it('a job with supplied subtitles and a translation: mms, no transcriber, two translations with gloss', () => {
		const q = inferQ({ ...base, lang: 'es', trLanguage: 'en', generateGloss: true })!;
		expect(q).toMatchObject({ transcriber: undefined, mms: true, aids: false, translations: 2 });
		expect(inferQ({ ...base, trLanguage: 'en' })!.translations).toBe(1);
	});
	it('an addition runs gloss and influence only', () => {
		const q = inferQ({ ...base, baseEntry: 'e', generated: ['gloss'], trLanguage: 'en' })!;
		expect(q).toMatchObject({ transcriber: undefined, mms: false, aids: false, translations: 1 });
	});
	it('uses the row\'s own q, and gives up without counts', () => {
		const own: Q = { minutes: 3, srcChars: 5, srcGuessed: false, trChars: 0, mms: true, aids: false, translations: 1 };
		expect(inferQ({ ...base, q: own, words: undefined })).toBe(own);
		expect(inferQ({ ...base, words: undefined })).toBeNull();
		expect(inferQ({ ...base, srcCues: undefined })).toBeNull();
	});
});

describe('calibrate', () => {
	const rates = { 'transcribe:microsoft/mai-transcribe-2': 1500, align: 800, gloss: 4, readings: 2, influence: 3 };
	const rows: CalRow[] = Array.from({ length: 30 }, (_, i) => {
		const q: Q = { minutes: 5 + i, transcriber: i % 2 ? 'microsoft/mai-transcribe-2' : undefined, srcChars: 2000 + 300 * i * (i % 3 + 1), srcGuessed: false, trChars: 0, mms: i % 2 === 0, aids: i % 4 === 0, translations: 1 + (i % 2) };
		const p = predict(q, { ...DEFAULT_ESTIMATOR, rates });
		return { ...base, jobId: String(i), minutes: q.minutes, q, costs: { transcribe: p.transcribe, gloss: p.gloss, align: p.align, readings: p.readings, influence: p.influence } };
	});
	it('recovers known rates from rows with their own q', () => {
		const r = calibrate(rows);
		expect(r.n).toBe(30);
		expect(r.mixedAlign).toBe(false);
		for (const [k, v] of Object.entries(rates)) expect(r.estimator!.rates[k]).toBeCloseTo(v, 3);
	});
	it('maps old translate spend onto gloss and counts unknown kinds as other', () => {
		const old = rows.map((r) => ({ ...r, costs: { ...r.costs, gloss: undefined, translate: r.costs.gloss, mystery: 100 } })) as unknown as CalRow[];
		expect(calibrate(old).estimator!.rates.gloss).toBeCloseTo(4, 3);
		expect(otherSpend(old)).toBe(3000);
	});
	it('flags inferred old rows with reading aids but no readings spend as mixed', () => {
		const old: CalRow[] = rows.map((r) => ({ ...base, jobId: r.jobId, lang: 'ru', generated: ['src'], costs: { align: 10, transcribe: 5 } }));
		expect(calibrate(old).mixedAlign).toBe(true);
	});
	it('is null below 20 usable rows', () => {
		expect(calibrate(rows.slice(0, 19)).estimator).toBeNull();
		expect(fit([], 0)).toBeNull();
	});
});

describe('literal', () => {
	it('prints a valid TS object that round-trips', () => {
		const e = calibrate(Array.from({ length: 30 }, (_, i) => ({ ...base, jobId: String(i), q: { minutes: 5 + i, srcChars: 1000 + i * 50, srcGuessed: false, trChars: 0, mms: true, aids: false, translations: 1 }, costs: { align: (5 + i) * 900, gloss: (1000 + i * 50) * 3 } }))).estimator!;
		const text = literal(e);
		expect(text).toMatch(/^export const DEFAULT_ESTIMATOR: Estimator = \{/);
		const back = new Function(`return ${text.replace(/^export const DEFAULT_ESTIMATOR: Estimator = /, '').replace(/;\s*$/, '')}`)();
		expect(back.n).toBe(30);
		expect(back.rates.align).toBeCloseTo(900, 1);
		expect(back.low).toBeCloseTo(e.low, 2);
	});
});
