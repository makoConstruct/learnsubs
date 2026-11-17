import { describe, expect, it } from 'vitest';
import { parseLearnsub } from './learnsub';
import { rebuild } from './rebuild';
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
