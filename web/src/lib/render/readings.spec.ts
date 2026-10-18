import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME } from './learnsub';
import { plan, romajiText } from './plan';
import { rubySegments } from './furigana';
import { toAss } from './ass';
import { rebuild as rebuildCurrent } from './timings';
import { upgradeTimings, type LegacyTimings as Timings } from '../learnsub/versions';
const rebuild = (t: Timings, subs: Parameters<typeof rebuildCurrent>[1] = []) => rebuildCurrent(upgradeTimings(t), subs);
import { parseSubtitles } from '../subs/parse';
import timings from './fixtures/B_kaworu.timings.json';

const read = (f: string) => parseSubtitles(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'), f);

// The archive's copy carries readings for Japanese (learnsubs/timings.py "read"); the fixture's first unit gets some.
const READ: [string, string][] = [
	['さいご', 'saigo'], ['の', 'no'], ['しっこうしゃ', 'shikkousha'], ['が', 'ga'],
	['ついに', 'tsuini'], ['かんせい', 'kansei'], ['した', 'shita'], ['か', 'ka']
];
const withReadings = (): Timings => {
	const t = structuredClone(timings) as Timings;
	t.units[0].read = READ;
	return t;
};

describe('learner readings', () => {
	const subs = ['B_kaworu.src.srt', 'B_kaworu.en.srt'].map(read);

	it('come back with the src words', () => {
		const { learnsub } = rebuild(withReadings(), subs);
		const u = learnsub.units[0];
		expect(u.src_words.map((w) => w.kana)).toEqual(READ.map((r) => r[0]));
		expect(romajiText(u.src_words[7])).toMatch(/^ka[?!.]?$/);
		expect(learnsub.units[1].src_words[0].kana).toBeUndefined();
	});

	it('go over the kanji only', () => {
		const segs = (surface: string, core: string, kana: string) =>
			rubySegments({ surface, core, kana }).map((s) => (s.ruby ? `${s.text}[${s.ruby}]` : s.text)).join('');
		expect(segs('「行ってしまった。」', '行ってしまった', 'いってしまった')).toBe('「行[い]ってしまった。」');
		expect(segs('取り扱い', '取り扱い', 'とりあつかい')).toBe('取[と]り扱[あつか]い');
		expect(segs('今日', '今日', 'きょう')).toBe('今日[きょう]');
		expect(segs('コーヒー', 'コーヒー', 'こーひー')).toBe('コーヒー');
		expect(segs('の', 'の', 'の')).toBe('の');
		expect(segs('ＤＳＳ ', 'ＤＳＳ', 'でぃーえすえす')).toBe('ＤＳＳ[でぃーえすえす]');
		expect(segs('お母さん', 'お母さん', 'おかあさん')).toBe('お母[かあ]さん');
		expect(segs('変な', '変な', 'ちがう')).toBe('変な[ちがう]'); // a reading that doesn't fit goes over the whole word
	});

	it('are drawn only when asked for, placed over their kanji and animated with them', () => {
		const { learnsub } = rebuild(withReadings(), subs);
		const th = { ...DEFAULT_THEME, show_furigana: true, show_romaji: true };
		const dialogue = (s: string) => s.split('\n').filter((l) => l.startsWith('Dialogue:'));
		const off = plan(learnsub.units, DEFAULT_THEME), on = plan(learnsub.units, th);
		expect(dialogue(toAss(off, DEFAULT_THEME, 'ja')).some((l) => l.includes('kansei'))).toBe(false);
		expect(on[0].furigana).toBe(true);
		expect(on[1].furigana).toBe(false); // no readings: nothing extra
		expect(on[0].height).toBeGreaterThan(off[0].height);
		const lines = dialogue(toAss(on, th, 'ja'));
		const margin = (l: string) => +l.split(',')[7];
		const romaji = lines.find((l) => l.includes('kansei'))!, src = lines.find((l) => l.includes('完成'))!;
		expect(margin(romaji)).toBeLessThan(margin(src));
		const ruby = lines.filter((l) => l.includes('\\pos('));
		// さいご, しっこうしゃ, かんせい: two layers each, over 最後, 執行者, 完成 from left to right
		expect(ruby.map((l) => l.split('}').at(-1))).toEqual(['さいご', 'さいご', 'しっこうしゃ', 'しっこうしゃ', 'かんせい', 'かんせい']);
		const xs = ruby.map((l) => +l.match(/pos\(([\d.]+)/)![1]);
		expect(xs[0]).toBeLessThan(xs[2]);
		expect(xs[2]).toBeLessThan(xs[4]);
		expect(ruby[0].split(',').slice(1, 3)).toEqual(src.split(',').slice(1, 3)); // same start and end
	});
});
