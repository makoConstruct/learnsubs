import { describe, expect, it } from 'vitest';
import { inScript, parseLearnsub } from './learnsub';
import { keptUnits, rebuild } from './rebuild';
import type { Cue, Timings } from '../learnsub/v3';
import { Fault } from '../fault';

const unit = { id: 0, start: 1, end: 2, src_words: [], tr_words: [], influence: null };

describe('learnsub audio selection metadata', () => {
	it.each([-4.95, 0, 0.124])('preserves a playback offset of %s seconds without retiming words', subtitleOffsetSeconds => {
		expect(parseLearnsub({ units: [unit], audioTrack: 7, subtitleOffsetSeconds })).toMatchObject({ units: [unit], audioTrack: 7, subtitleOffsetSeconds });
	});
	it.each([NaN, Infinity, '1'])('ignores an invalid playback offset (%s)', subtitleOffsetSeconds => {
		expect(parseLearnsub({ units: [unit], subtitleOffsetSeconds })).not.toHaveProperty('subtitleOffsetSeconds');
	});
	it.each([0, 7])('preserves original audio track %i when parsing a learnsub', (audioTrack) => {
		expect(parseLearnsub({ units: [unit], audioTrack })).toMatchObject({ units: [unit], audioTrack });
	});

	it('keeps older learnsubs without audio metadata usable, including ja_words', () => {
		const word = { surface: '音', core: '音' };
		const { src_words, ...legacy } = unit;
		expect(parseLearnsub({ units: [{ ...legacy, ja_words: [word] }] })).toMatchObject({
			units: [{ ...unit, src_words: [word] }]
		});
	});
});

describe('translation words', () => {
	const word = { surface: 'Hello', core: 'Hello' };
	it('reads tr_words', () => {
		expect(parseLearnsub({ units: [{ ...unit, tr_words: [word] }] }).units[0].tr_words).toEqual([word]);
	});
	it('reads tr_words from older files and from cowatch peers on the previous client', () => {
		const { tr_words, ...old } = unit;
		expect(parseLearnsub({ version: 3, translations: [{ kind: 'gloss', language: 'de', units: [{ ...old, tr_words: [word] }] }] })
			.units[0]).toEqual({ ...unit, tr_words: [word] });
	});
});

describe('current player translations', () => {
	it('normalizes legacy cached units into English', () => {
		expect(parseLearnsub({ units: [unit] })).toMatchObject({ version: 3, translations: [{ kind: 'subtitles', language: 'en', units: [unit] }] });
	});
	it('reads v2 translations from older players as English', () => {
		const gloss = { ...unit, id: 1 };
		expect(parseLearnsub({ version: 2, units: [gloss], translations: { english: [unit], gloss: [gloss] } })).toMatchObject({
			version: 3, units: [unit], translations: [{ kind: 'subtitles', language: 'en', units: [unit] }, { kind: 'gloss', language: 'en', units: [gloss] }]
		});
	});
	it('keeps v3 translations in their languages', () => {
		expect(parseLearnsub({ version: 3, units: [unit], translations: [{ kind: 'gloss', language: 'de', units: [unit] }] })).toMatchObject({
			translations: [{ kind: 'gloss', language: 'de', units: [unit] }]
		});
	});
	it('defaults to gloss when no English is present', () => {
		expect(parseLearnsub({ version: 2, translations: { gloss: [unit] } }).units).toEqual([unit]);
	});
	it('rejects unknown versions and invalid current metadata', () => {
		// By a stable code, in no language: these reach a viewer only as a failed transfer when watching together.
		const code = (raw: unknown) => { try { parseLearnsub(raw); } catch (e) { return e instanceof Fault ? e.code : e; } };
		expect(code({ version: 4, units: [unit] })).toBe('learnsub.newer');
		expect(code({ version: 3, translations: [{ kind: 'english', language: 'en', units: [unit] }] })).toBe('learnsub.translation');
		expect(code({ version: 2, units: [unit] })).toBe('learnsub.noTranslation');
		expect(code({ version: 3, translations: [{ kind: 'gloss', language: 'de', units: [{ ...unit, end: -1 }] }] })).toBe('learnsub.unitTiming');
	});
});

describe('a translation\'s region (a gloss in the words of one of its language\'s regions)', () => {
	const code = (raw: unknown) => { try { parseLearnsub(raw); } catch (e) { return e instanceof Fault ? e.code : e; } };
	const sent = (...translations: object[]) => JSON.parse(JSON.stringify({ version: 3, units: [unit],
		translations: translations.map((t) => ({ ...t, units: [unit] })) }));
	it('is kept through a JSON round trip, and left out of a translation without one', () => {
		const { translations } = parseLearnsub(sent({ kind: 'gloss', language: 'zh' }, { kind: 'gloss', language: 'zh', region: 'TW' }));
		expect(translations).toStrictEqual([{ kind: 'gloss', language: 'zh', units: [unit] }, { kind: 'gloss', language: 'zh', region: 'TW', units: [unit] }]);
	});
	it('is judged against the language as normalized', () => {
		expect(parseLearnsub(sent({ kind: 'gloss', language: 'ZH', region: 'TW' })).translations[0]).toMatchObject({ language: 'zh', region: 'TW' });
	});
	it.each([
		['on subtitles', { kind: 'subtitles', language: 'zh', region: 'TW' }],
		['of another language', { kind: 'gloss', language: 'de', region: 'TW' }],
		['that is not one of its language\'s', { kind: 'gloss', language: 'zh', region: 'HK' }],
		['that is empty', { kind: 'gloss', language: 'zh', region: '' }],
		['that is null', { kind: 'gloss', language: 'zh', region: null }],
		['that is not text', { kind: 'gloss', language: 'zh', region: ['TW'] }],
	])('is refused %s', (_, translation) => {
		expect(code(sent(translation))).toBe('learnsub.region');
	});
	it('absent, parses as before', () => {
		expect(parseLearnsub(sent({ kind: 'gloss', language: 'de' })).translations).toStrictEqual([{ kind: 'gloss', language: 'de', units: [unit] }]);
	});
});

describe('reading aids named as they were before they were called above and below', () => {
	// A cowatch film put on before the rename: its details are kept in the source's browser and held by its peers.
	const word = (extra: object) => ({ surface: '猫', core: '猫', start: 1, end: 2, ...extra });
	const parsed = (...words: object[]) => parseLearnsub({ units: [{ id: 0, start: 1, end: 2, src_words: words, tr_words: [], influence: [] }] }).units[0].src_words;

	it('are read as the aids they are', () => {
		expect(parsed(word({ kana: 'ねこ', romaji: 'neko' }), word({ kana: '', romaji: '' }))).toEqual([word({ above: 'ねこ', below: 'neko' }), word({ above: '', below: '' })]);
	});
	it('give way to the new names, and words with neither are left as they are', () => {
		const plain = word({});
		const words = parsed(word({ above: 'ネコ', kana: 'ねこ', below: 'neko' }), plain);
		expect(words[0]).toEqual(word({ above: 'ネコ', below: 'neko' }));
		expect(words[1]).toBe(plain);
	});
});

describe('signs (text in the picture)', () => {
	const signs: Record<string, Cue[]> = { en: [[1000, 2500, 'EXIT 🚪'], [1000, 1000, 'B2']], fr: [[3000, 4000, 'SORTIE']] };
	const v3 = (more: object) => ({ version: 3, translations: [{ kind: 'gloss', language: 'de', units: [unit] }], ...more });
	it('come with the learnsub rebuilt for the player, and only when it has them', () => {
		const t: Timings = { format: 'learnsub-timings', version: 3, lang: 'ja', source: { cues: [[1000, 2000, 'a']], texts: ['猫'] },
			translations: [{ kind: 'subtitles', language: 'en', cues: [[1000, 2000, 'b']], texts: ['Cat'],
				units: [{ start: 1, end: 2, src: [[0, [0, 1], 1, 2]], tr: [[0, [0, 3]]], influence: [[1]] }] }] };
		expect(rebuild({ ...t, signs }).learnsub.signs).toStrictEqual(signs);
		expect(rebuild(t).learnsub).not.toHaveProperty('signs');
	});
	it('are kept when sound', () => {
		expect(parseLearnsub(JSON.parse(JSON.stringify(v3({ signs })))).signs).toStrictEqual(signs);
		expect(parseLearnsub(v3({}))).not.toHaveProperty('signs');
	});
	it('are dropped when not, keeping the rest', () => {
		for (const bad of [null, 'EXIT', [], { EN: [[0, 1, 'a']] }, { en: [[2, 1, 'a']] }, { en: [[0, 1, '']] }, { en: [[2, 3, 'a'], [1, 4, 'b']] },
			{ en: [[0, 1, '\ud800']] }, { en: [[0, 1, 'a\udc00b']] }]) {
			const parsed = parseLearnsub(v3({ signs: bad }));
			expect('signs' in parsed, JSON.stringify(bad)).toBe(false);
			expect(parsed.translations).toMatchObject([{ kind: 'gloss', language: 'de', units: [unit] }]);
		}
	});
});

describe('groups (words that go together)', () => {
	/** A learnsub of one unit of four spoken and three translated words, with these groups; a word dropped on either
	 * side has no text. */
	const learnsub = (groups?: [number[], number[]][], dropped: { src?: number; tr?: number } = {}): Timings => ({
		format: 'learnsub-timings', version: 3, lang: 'fr', source: { cues: [[1000, 2000, 'a']], texts: ['a b c d'] },
		translations: [{ kind: 'subtitles', language: 'en', cues: [[1000, 2000, 'b']], texts: ['e f g'],
			units: [{ start: 1, end: 2, src: [0, 2, 4, 6].map((i, j) => [0, j === dropped.src ? [] : [i, i + 1], 1, 2]),
				tr: [0, 2, 4].map((i, k) => [0, k === dropped.tr ? [] : [i, i + 1]]), influence: [0, 1, 2].map(() => [0.5, 0.5, 0.5, 0.5]),
				...(groups && { groups }) }] }] });
	const kept = (t: Timings) => keptUnits(t, 0)[0].unit;
	const code = (raw: unknown) => { try { parseLearnsub(raw); } catch (e) { return e instanceof Fault ? e.code : e; } };
	const parsed = (groups: unknown, influence: number[][] | null = [[0.5, 0.5], [0.5, 0.5]]) => ({ version: 3, translations: [{ kind: 'gloss', language: 'de',
		units: [{ ...unit, src_words: [{ surface: 'a', core: 'a' }, { surface: 'b', core: 'b' }], tr_words: [{ surface: 'e', core: 'e' }, { surface: 'f', core: 'f' }], influence, groups }] }] });

	it('come with the units built for the player, and through cowatch', () => {
		const t = learnsub([[[0, 1], [0]], [[3], [1, 2]]]);
		expect(kept(t).groups).toEqual([[[0, 1], [0]], [[3], [1, 2]]]);
		const { learnsub: built } = rebuild(t), shared = parseLearnsub(JSON.parse(JSON.stringify(built)));
		expect(shared.units[0].groups).toEqual([[[0, 1], [0]], [[3], [1, 2]]]);
		expect(shared.translations).toEqual(built.translations);
	});
	it('keep their words at their places among the words kept, without a dropped one', () => {
		expect(kept(learnsub([[[0, 1, 3], [0, 1]]], { src: 1 })).groups).toEqual([[[0, 2], [0, 1]]]);
	});
	it('lose a group that loses its only translated word', () => {
		expect(kept(learnsub([[[0, 1], [1]], [[2, 3], [0, 2]]], { tr: 1 })).groups).toEqual([[[2, 3], [0, 1]]]);
	});
	it('lose a group that falls to two words, and are not there when none is left', () => {
		expect(kept(learnsub([[[0, 1], [0]]], { src: 1 }))).not.toHaveProperty('groups');
	});
	it('are not on the units of a learnsub without them', () => {
		expect(kept(learnsub())).not.toHaveProperty('groups');
		expect(kept(learnsub(undefined, { src: 1 }))).not.toHaveProperty('groups');
		expect(parseLearnsub({ units: [unit] }).units[0]).not.toHaveProperty('groups');
	});
	it('are refused by a code when malformed for the unit\'s words', () => {
		expect(parseLearnsub(parsed([[[0, 1], [1]]])).units[0].groups).toEqual([[[0, 1], [1]]]);
		expect(code(parsed([[[0, 2], [1]]]))).toBe('learnsub.groups');
		expect(code(parsed([[[0], [0]]]))).toBe('learnsub.groups');
		expect(code(parsed([]))).toBe('learnsub.groups');
		expect(code(parsed(null))).toBe('learnsub.groups');
		expect(code(parsed([[[0, 1], [1]]], null))).toBe('learnsub.groups');
	});
});

describe('glosses (what each spoken word means in its line)', () => {
	/** A learnsub of one unit of four spoken and three translated words, in Serbian, with these glosses; stored in Latin
	 * letters too when `script` is given, with those as its glosses; a word dropped on either side has no text. */
	const learnsub = (glosses?: string[], { dropped = {}, script }: { dropped?: { src?: number; tr?: number }; script?: (string[] | null)[] } = {}): Timings => {
		const tr = [0, 2, 4].map((i, k): [number, number[]] => [0, k === dropped.tr ? [] : [i, i + 1]]);
		return {
			format: 'learnsub-timings', version: 3, lang: 'fr', source: { cues: [[1000, 2000, 'a']], texts: ['a b c d'] },
			translations: [{ kind: 'subtitles', language: 'sr', cues: [[1000, 2000, 'b']], texts: ['д ђ е'],
				units: [{ start: 1, end: 2, src: [0, 2, 4, 6].map((i, j) => [0, j === dropped.src ? [] : [i, i + 1], 1, 2]), tr,
					influence: [0, 1, 2].map(() => [0.5, 0.5, 0.5, 0.5]), ...(glosses && { glosses }) }],
				scripts: { Latn: { texts: ['d đ e'], tr: [tr], ...(script && { glosses: script }) } } }] };
	};
	const kept = (t: Timings) => keptUnits(t, 0)[0].unit;
	const glossesOf = (u: { src_words: { gloss?: string }[] }) => u.src_words.map(w => w.gloss);
	const code = (raw: unknown) => { try { parseLearnsub(raw); } catch (e) { return e instanceof Fault ? e.code : e; } };
	const sent = (word: Record<string, unknown>) => ({ version: 3, translations: [{ kind: 'gloss', language: 'sr', units: [{ ...unit, src_words: [{ surface: 'a', core: 'a', ...word }] }] }] });

	it('come on the spoken words built for the player, but for an empty one', () => {
		const u = kept(learnsub(['мачка', '', 'пас', 'кућа']));
		expect(glossesOf(u)).toEqual(['мачка', undefined, 'пас', 'кућа']);
		expect(u.src_words[1]).not.toHaveProperty('gloss');
		expect(u.tr_words.some(w => 'gloss' in w)).toBe(false);
	});
	it('leave with a dropped word, the others staying on their words', () => {
		expect(glossesOf(kept(learnsub(['мачка', 'и', 'пас', 'кућа'], { dropped: { src: 1 } })))).toEqual(['мачка', 'пас', 'кућа']);
		expect(glossesOf(kept(learnsub(['мачка', 'и', 'пас', 'кућа'], { dropped: { tr: 1 } })))).toEqual(['мачка', 'и', 'пас', 'кућа']);
	});
	it('are not on the words of a learnsub without them', () => {
		for (const t of [learnsub(), learnsub(undefined, { dropped: { src: 1 } }), learnsub(undefined, { script: [null] })]) {
			expect(kept(t).src_words.some(w => 'gloss' in w || 'glosses' in w)).toBe(false);
		}
		expect(parseLearnsub({ units: [{ ...unit, src_words: [{ surface: 'a', core: 'a' }] }] }).units[0].src_words[0]).not.toHaveProperty('gloss');
	});
	it('are read in the script selected for the translation, the stored script\'s kept for the others', () => {
		const t = learnsub(['мачка', '', 'пас', 'кућа'], { dropped: { src: 2 }, script: [['mačka', '', 'pas', 'kuća']] });
		const stored = [kept(t)];
		expect(glossesOf(inScript(stored, ['Latn'])[0])).toEqual(['mačka', undefined, 'kuća']);
		expect(glossesOf(stored[0])).toEqual(['мачка', undefined, 'кућа']);
		expect(glossesOf(inScript(stored, [])[0])).toEqual(['мачка', undefined, 'кућа']);
		expect(inScript(stored, ['Latn'])[0].src_words[1]).not.toHaveProperty('gloss');
	});
	it('come through cowatch whole, in each script', () => {
		const { learnsub: built } = rebuild(learnsub(['мачка', '', 'пас', 'кућа'], { script: [['mačka', '', 'pas', 'kuća']] }));
		const shared = parseLearnsub(JSON.parse(JSON.stringify(built)));
		expect(shared.translations).toEqual(built.translations);
		expect(glossesOf(shared.units[0])).toEqual(['мачка', undefined, 'пас', 'кућа']);
		expect(glossesOf(inScript(shared.units, ['Latn'])[0])).toEqual(['mačka', undefined, 'pas', 'kuća']);
	});
	it.each([
		['a gloss that is not text', { gloss: 1 }], ['a gloss that is nothing', { gloss: null }],
		['glosses by script that are a list', { glosses: ['mačka'] }], ['glosses by script that are text', { glosses: 'mačka' }],
		['a script\'s gloss that is not text', { glosses: { Latn: 1 } }], ['glosses by script that are nothing', { glosses: null }],
	])('are refused by a code when %s', (_, word) => {
		expect(parseLearnsub(sent({ gloss: 'мачка', glosses: { Latn: 'mačka' } })).units[0].src_words[0]).toEqual({ surface: 'a', core: 'a', gloss: 'мачка', glosses: { Latn: 'mačka' } });
		expect(code(sent(word))).toBe('learnsub.words');
	});
});
