import { describe, expect, it } from 'vitest';
import { analyseSubtitles } from './analyse';
import { MIN_SOURCE_OVERLAP, offerableLanguage, shiftSubtitles, subtitleOverlap, translationTrackOptions } from './own-subtitles';

const SOURCE = [{ start: 2000, end: 5000 }, { start: 7000, end: 10_000 }];
const srt = (...spans: [number, number][]) => spans.map(([a, b], i) => `${i + 1}\n${stamp(a)} --> ${stamp(b)}\nLine ${i}\n`).join('\n');
const stamp = (t: number) => new Date(t).toISOString().slice(11, 23).replace('.', ',');
const FULL = srt([2000, 5000], [7000, 10_000]);
const ASS_HEAD = '[Script Info]\nPlayResY: 360\n\n[V4+ Styles]\nStyle: Default\nStyle: Signs\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';

describe('subtitleOverlap', () => {
	it('is 1 for a track covering all the source\'s dialogue', () => {
		expect(subtitleOverlap(SOURCE, SOURCE)).toBe(1);
		expect(subtitleOverlap([{ start: 0, end: 20_000 }], SOURCE)).toBe(1);
	});
	it('is the fraction of the source\'s dialogue time a partial track covers', () => {
		expect(subtitleOverlap([{ start: 2000, end: 5000 }], SOURCE)).toBe(0.5);
		expect(subtitleOverlap([{ start: 3000, end: 4000 }, { start: 3500, end: 4500 }], SOURCE)).toBeCloseTo(1.5 / 6);
	});
	it('is 0 for a track that doesn\'t meet it, or no source', () => {
		expect(subtitleOverlap([{ start: 5000, end: 7000 }, { start: 11_000, end: 12_000 }], SOURCE)).toBe(0);
		expect(subtitleOverlap([], SOURCE)).toBe(0);
		expect(subtitleOverlap(SOURCE, [])).toBe(0);
	});
	it('counts overlapping source cues\' time once, in any order', () => {
		expect(subtitleOverlap([{ start: 0, end: 3000 }], [{ start: 2000, end: 4000 }, { start: 0, end: 3000 }])).toBe(0.75);
	});
	it('meets a track only once the viewer\'s offset is applied: a copy\'s track is on its own timeline', () => {
		// A member with subtitleOffsetSeconds 4 shows the source's second 6 at its own second 2 (e2e: offset 1, cue at 2 s, at 1 s).
		const member = srt([0, 1000], [3000, 6000]);
		const on = (text: string) => analyseSubtitles(text).times;
		expect(subtitleOverlap(on(member), SOURCE)).toBeLessThan(MIN_SOURCE_OVERLAP);
		expect(subtitleOverlap(on(shiftSubtitles(member, 4)), SOURCE)).toBeCloseTo(4 / 6);
	});
});

describe('shiftSubtitles', () => {
	it('moves SRT and ASS times and nothing else', () => {
		expect(shiftSubtitles('1\n00:00:01,000 --> 00:00:02,500\nAt 00:00:09,000\n', 1.5)).toBe('1\n00:00:02,500 --> 00:00:04,000\nAt 00:00:09,000\n');
		const ass = `${ASS_HEAD}Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,a, b 0:00:09.00\nComment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,c\n`;
		expect(shiftSubtitles(ass, -0.5)).toBe(`${ASS_HEAD}Dialogue: 0,0:00:00.50,0:00:02.00,Default,,0,0,0,,a, b 0:00:09.00\nComment: 0,0:00:02.50,0:00:03.50,Default,,0,0,0,,c\n`);
	});
	it('leaves the text alone at no offset', () => {
		expect(shiftSubtitles(FULL, 0)).toBe(FULL);
	});
	it('starts a line that would begin before the film at 0, and drops one that would end there', () => {
		const out = shiftSubtitles(srt([500, 1500], [1500, 3000], [4000, 5000]), -2);
		expect(analyseSubtitles(out).times).toEqual([{ start: 0, end: 1000 }, { start: 2000, end: 3000 }]);
		expect(analyseSubtitles(out).chars).toBe('Line 1Line 2'.length);
		const ass = shiftSubtitles(`${ASS_HEAD}Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,gone\nDialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,kept\n`, -2);
		expect(ass).not.toContain('gone');
		expect(analyseSubtitles(ass).times).toEqual([{ start: 1000, end: 2000 }]);
	});
});

describe('translationTrackOptions', () => {
	const track = (number: number, language: string, text = FULL, name = '') => ({ number, language, name, text });
	const options = (tracks: ReturnType<typeof track>[], o: { viewer?: string; has?: string[]; offset?: number } = {}) =>
		translationTrackOptions(tracks, { spoken: 'fr', viewer: o.viewer ?? 'de', has: o.has ?? [], sourceCues: SOURCE, offsetSeconds: o.offset ?? 0 });

	it('takes a track\'s language from its tag, its name, or the viewer', () => {
		expect(options([track(1, 'spa'), track(2, 'und', FULL, 'English'), track(3, 'und')]).map((o) => [o.track.number, o.language, o.untagged]))
			.toEqual([[1, 'es', false], [2, 'en', false], [3, 'de', true]]);
	});
	it('offers no track in a language that isn\'t a translation language, the film\'s, or one the source has subtitles in', () => {
		expect(options([track(1, 'tlh'), track(2, 'fra'), track(3, 'eng'), track(4, 'spa')], { has: ['en'] }).map((o) => o.track.number)).toEqual([4]);
		expect(options([track(1, 'und')], { viewer: 'fr' })).toEqual([]); // read as the film's language
		expect(options([track(1, 'und')], { viewer: 'en', has: ['en'] })).toEqual([]);
	});
	it('counts the track shifted onto the source, which is what is uploaded', () => {
		const member = srt([1000, 4000], [6000, 9000]), [shifted] = options([track(1, 'spa', member)], { offset: 1 });
		expect(shifted.usable).toBe(true);
		expect(shifted.text).toBe(FULL);
		expect(shifted.analysis.chars).toBe('Line 0Line 1'.length);
		
	});
	it('can\'t use a track with no dialogue, or under half the source: signs, partial, another cut', () => {
		const signs = `${ASS_HEAD}${[2, 3, 4, 7, 8].map((s) => `Dialogue: 0,0:00:0${s}.00,0:00:0${s + 1}.00,Signs,,0,0,0,,{\\pos(1,${s * 50})}Sign`).join('\n')}\n`;
		expect(options([track(1, 'spa', signs)])[0]).toMatchObject({ usable: false, analysis: { dialogue: 0 } });
		expect(options([track(1, 'spa', srt([2000, 4000]))])[0].usable).toBe(false);
		expect(options([track(1, 'spa', srt([100_000, 200_000]))])[0].usable).toBe(false);
		expect(options([track(1, 'spa', srt([2000, 5000]))])[0].usable).toBe(true); // exactly half
	});
	it('offers no commentary, however well it covers the film', () => {
		expect(options([track(1, 'spa', FULL, 'Director\'s commentary')])).toEqual([]);
	});
	it('decides what\'s offerable from what a track says of itself, as the list does', () => {
		const say = (language: string, name = '') => offerableLanguage({ language, name }, { spoken: 'fr', viewer: 'de', has: ['en'] });
		expect(say('spa')).toEqual({ language: 'es', untagged: false });
		expect(say('und')).toEqual({ language: 'de', untagged: true });
		for (const refused of [say('fra'), say('eng'), say('tlh'), say('spa', 'Commentary')]) expect(refused).toBeNull();
	});
});
