import { describe, expect, it } from 'vitest';
import { format, placeholders } from './format';

describe('messages (an ICU MessageFormat subset)', () => {
	it('fills in arguments', () => {
		expect(format('Added to entry {no}.', { no: '0042' }, 'en')).toBe('Added to entry 0042.');
		expect(format('No arguments', undefined, 'en')).toBe('No arguments');
		expect(format('Track {n} does not exist.', { n: 9999 }, 'en')).toBe('Track 9999 does not exist.');
		expect(format('{n, number} words', { n: 9999 }, 'en')).toBe('9,999 words');
	});

	it('chooses plural forms by the locale\'s rules, with # as the number in the locale\'s digits', () => {
		const files = '{n, plural, =0 {no files} one {# file} other {# files}}';
		expect(format(files, { n: 0 }, 'en')).toBe('no files');
		expect(format(files, { n: 1 }, 'en')).toBe('1 file');
		expect(format(files, { n: 1234 }, 'en')).toBe('1,234 files');
		const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
		expect([1, 3, 5, 21].map((n) => format(ru, { n }, 'ru'))).toEqual(['1 файл', '3 файла', '5 файлов', '21 файл']);
		expect(format('{n, plural, other {# ファイル}}', { n: 2 }, 'ja')).toBe('2 ファイル');
	});

	it('takes a list of locales, the first it has data for deciding, as a single one does', () => {
		const files = '{n, plural, one {# file} other {# files}}';
		expect([1, 1234].map((n) => format(files, { n }, ['yue-Hant', 'zh-Hant-HK']))).toEqual([1, 1234].map((n) => format(files, { n }, 'yue-Hant')));
		expect(format(files, { n: 1 }, ['yue-Hant', 'zh-Hant-HK'])).toBe('1 files');
		const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
		expect([1, 3, 5, 21].map((n) => format(ru, { n }, ['ru']))).toEqual([1, 3, 5, 21].map((n) => format(ru, { n }, 'ru')));
	});

	it('selects by value, with nesting', () => {
		const m = '{kind, select, gloss {{lang} gloss} other {{lang}}}';
		expect(format(m, { kind: 'gloss', lang: 'German' }, 'en')).toBe('German gloss');
		expect(format(m, { kind: 'subtitles', lang: 'German' }, 'en')).toBe('German');
	});

	it('rejects a malformed message', () => {
		expect(() => format('{unclosed', {}, 'en')).toThrow();
		expect(() => format('{n, plural, one {x}}', { n: 1 }, 'en')).toThrow(/other/);
	});

	it('lists the arguments a message takes, for checking translations', () => {
		expect(placeholders('{a} and {n, plural, one {# {b}} other {# {c}}}')).toEqual(new Set(['a', 'n', 'b', 'c']));
	});
});
