import { describe, expect, it } from 'vitest';
import { calibrate, charsPerWord, inferQ, literal, otherSpend, WHISPER_UNTIL, type CalRow } from './calibrate';
import { DEFAULT_ESTIMATOR, alignContainers, fit, predict, type Q } from '../convex/estimator';

const base = { jobId: 'j', minutes: 10, lang: 'ru', words: 1000, srcCues: 100, costs: {} } satisfies CalRow;

describe('inferQ', () => {
	it('a transcribed job: transcriber, no alignment, guessed chars, gloss from format 2', () => {
		const q = inferQ({ ...base, generated: ['src'], formatVersion: 2 })!;
		expect(q).toMatchObject({ minutes: 10, transcriber: 'microsoft/mai-transcribe-2', srcChars: 1000 * 6 + 100 * 40, srcGuessed: true, align: false, aids: true, translations: 1 });
	});
	it('jobs transcribed before the Whisper cutoff get the whisper transcriber, later ones the language\'s', () => {
		const t = { ...base, generated: ['src'], formatVersion: 2 };
		expect(inferQ({ ...t, createdAt: WHISPER_UNTIL - 1 })!.transcriber).toBe('whisper');
		expect(inferQ({ ...t, createdAt: WHISPER_UNTIL - 1, startedAt: WHISPER_UNTIL + 1 })!.transcriber).toBe('microsoft/mai-transcribe-2');
		expect(inferQ({ ...t, createdAt: WHISPER_UNTIL })!.transcriber).toBe('microsoft/mai-transcribe-2');
		expect(inferQ({ ...t, createdAt: WHISPER_UNTIL - 1, addition: true })!.transcriber).toBeUndefined();
	});
	it('chars per word: fitted per language from counted rows, else 6; v1 jobs without translation subtitles have a gloss', () => {
		const own: Q = { minutes: 3, srcChars: 2000 + 100 * 40, srcGuessed: false, trChars: 0, align: true, aids: false, translations: 1 };
		const cpw = charsPerWord([{ ...base, lang: 'ja', q: own, words: 1000, srcCues: 100 }, { ...base, lang: 'ja', q: { ...own, srcGuessed: true }, words: 1, srcCues: 0 }]);
		expect(cpw).toEqual({ ja: 2 });
		expect(inferQ({ ...base, lang: 'ja', formatVersion: 1 }, cpw)!.srcChars).toBe(1000 * 2 + 100 * 40);
		expect(inferQ({ ...base, lang: 'ru' }, cpw)!.srcChars).toBe(1000 * 6 + 100 * 40);
		expect(inferQ({ ...base, formatVersion: 1 })!.translations).toBe(1);
		expect(inferQ({ ...base, formatVersion: 1, hasTrSubs: true })!.translations).toBe(0);
	});
	it('a job with supplied subtitles and a translation: aligned, no transcriber, two translations with gloss', () => {
		const q = inferQ({ ...base, lang: 'es', trLanguage: 'en', generateGloss: true })!;
		expect(q).toMatchObject({ transcriber: undefined, align: true, aids: false, translations: 2 });
		expect(inferQ({ ...base, trLanguage: 'en' })!.translations).toBe(1);
	});
	it('an addition runs gloss and influence only', () => {
		const q = inferQ({ ...base, addition: true, generated: ['gloss'], trLanguage: 'en' })!;
		expect(q).toMatchObject({ transcriber: undefined, align: false, aids: false, translations: 1 });
	});
	it('uses the row\'s own q, and gives up without counts', () => {
		const own: Q = { minutes: 3, srcChars: 5, srcGuessed: false, trChars: 0, align: true, aids: false, translations: 1 };
		expect(inferQ({ ...base, q: own, words: undefined })).toBe(own);
		expect(inferQ({ ...base, words: undefined })).toBeNull();
		expect(inferQ({ ...base, srcCues: undefined })).toBeNull();
	});
});

describe('calibrate', () => {
	const rates = { 'transcribe:microsoft/mai-transcribe-2': 1500, align: 800, gloss: 4, readings: 2, influence: 3 };
	const rows: CalRow[] = Array.from({ length: 30 }, (_, i) => {
		const q: Q = { minutes: 5 + i, transcriber: i % 2 ? 'microsoft/mai-transcribe-2' : undefined, srcChars: 2000 + 300 * i * (i % 3 + 1), srcGuessed: false, trChars: 0, align: i % 2 === 0, aids: i % 4 === 0, translations: 1 + (i % 2) };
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
		const e = calibrate(Array.from({ length: 30 }, (_, i) => ({ ...base, jobId: String(i), q: { minutes: 5 + i, srcChars: 1000 + i * 50, srcGuessed: false, trChars: 0, align: true, aids: false, translations: 1 }, costs: { align: (5 + i) * 900 + alignContainers(5 + i) * 3000, gloss: (1000 + i * 50) * 3 } }))).estimator!;
		const text = literal(e);
		expect(text).toMatch(/^export const DEFAULT_ESTIMATOR: Estimator = \{/);
		const back = new Function(`return ${text.replace(/^export const DEFAULT_ESTIMATOR: Estimator = /, '').replace(/;\s*$/, '')}`)();
		expect(back.n).toBe(0);
		expect(back.fittedAt).toBe(0);
		expect(back.rates.align).toBeCloseTo(900, 1);
		expect(back.rates['align:container']).toBeCloseTo(3000, 1);
		expect(back.low).toBeCloseTo(e.low, 2);
	});
});

describe('literal and whisper', () => {
	it('fits a separate whisper rate but leaves it out of the pasteable literal', () => {
		const rows: CalRow[] = Array.from({ length: 30 }, (_, i) => ({ ...base, jobId: String(i), createdAt: i < 15 ? WHISPER_UNTIL - 1e6 : WHISPER_UNTIL + 1e6, words: 1000 + 10 * i, srcCues: 100,
			minutes: 5 + i, generated: ['src'], formatVersion: 2, costs: { transcribe: (5 + i) * (i < 15 ? 100 : 1500) } }));
		const r = calibrate(rows);
		expect(r.estimator!.rates['transcribe:whisper']).toBeCloseTo(100, 3);
		expect(r.estimator!.rates['transcribe:microsoft/mai-transcribe-2']).toBeCloseTo(1500, 3);
		expect(literal(r.estimator!)).not.toContain('whisper');
		expect(literal(r.estimator!)).toContain('mai-transcribe-2');
	});
});
